/**
 * The Claude Session states module: Working, Waiting and Idle (see the glossary), from Claude
 * Code's hooks writing them on the tmux pane to the owner's answer, the settling to Idle and
 * the read (`docs/internals/session-states.md`).
 */

import type { SessionActivity, SessionKind } from "../shared/state-protocol.ts";
import { type Hooks, mergeHooks, silentHook } from "./claude-commands.ts";
import {
  type ChannelWatch,
  type LiveSession,
  nowInSeconds,
  type TmuxDriver,
} from "./tmux.ts";

/**
 * The tmux pane user option the activity hooks write a Claude Session's state to (a
 * `SessionActivity`), on the pane Claude Code runs in, and the tmux `wait-for` channel they
 * signal after, so the state feed re-reads at once. It is empty until a
 * hook has run, which reads as Idle.
 */
export const ACTIVITY_OPTION = "@kb-activity";
export const ACTIVITY_CHANNEL = "kb-activity-changed";
/**
 * The pane option every write of `ACTIVITY_OPTION` stamps with the time, in epoch seconds, so
 * a state written moments ago is never taken for a quiet one (see `settled`).
 */
export const ACTIVITY_AT_OPTION = "@kb-activity-at";

/**
 * Matches the stdin of an event fired inside a subagent (or a teammate), which carries an
 * `agent_id` key. It can't match inside a value, such as a prompt, since JSON escapes a `"`
 * there. A subagent's turn, its tools and its finish say nothing about the Session's own
 * turn, so most activity hooks ignore such events (see `ACTIVITY_EVENTS`). The hooks
 * reference documents `agent_id` as the subagent's or teammate's ID; the main agent started
 * with `--agent` carries only `agent_type`, so that is never tested.
 */
const FROM_AN_AGENT = '"agent_id"[[:space:]]*:';

/**
 * The hook that records `activity`, and the time, on its own tmux pane in one tmux call, and
 * signals the channel, unless its stdin matches one of `ignore` (extended regexes). It is
 * silent and never fails (`silentHook`), and is plain `sh` with no `jq`. The state it writes
 * is k-bench's own word, never taken from stdin.
 */
function activityHook(activity: SessionActivity, ignore: string[]): string {
  // With nothing to ignore there is no test at all: an empty pattern would match anything.
  const skip = ignore.length
    ? `printf '%s' "$input" | grep -Eq '${ignore.join("|")}'`
    : "false";
  return silentHook(
    // Read whole either way, so Claude Code never writes to a hook that has gone.
    "input=$(tr -d '\\n');",
    `if ${skip}; then :;`,
    'elif [ -n "$TMUX_PANE" ]; then',
    // Stamped first, so a settling never sees the new state with the old time.
    `tmux set-option -p -t "$TMUX_PANE" ${ACTIVITY_AT_OPTION} "$(date +%s)"`,
    `\\; set-option -p -t "$TMUX_PANE" ${ACTIVITY_OPTION} ${activity} &&`,
    `tmux wait-for -S ${ACTIVITY_CHANNEL};`,
    "fi;",
  );
}

/**
 * Which Claude Code hook events set which state (see Working, Waiting and Idle in the
 * glossary):
 * - `SessionStart`: a new or restarted Claude Session, or a new conversation in one, starts
 *   Idle. Not on compaction, which can happen mid-turn and keeps the turn going.
 * - `UserPromptSubmit`: a turn starts, so Working.
 * - `PermissionRequest` (a permission prompt), `PreToolUse` for `AskUserQuestion` (a
 *   question) and `ExitPlanMode` (a plan to approve), and `Elicitation` (an MCP server's
 *   question): Claude Code stops mid-turn for the owner, so Waiting. `PermissionRequest` fires
 *   as the prompt shows; the `Notification` for it waits about six seconds, so it isn't used.
 *   The hooks reference doesn't say whether approving a plan is a permission prompt, so
 *   `ExitPlanMode` is matched as well; if it is, the two agree.
 * - `PostToolUse`, `PostToolUseFailure` and `ElicitationResult`: the owner answered, or a
 *   tool finished, so Working. No hook fires when the owner denies a tool, so the owner's
 *   own key ends Waiting too (see `ownerSent`).
 * - `Stop`, and `StopFailure` (fired instead when an API error ends the turn): the turn is
 *   over, so Idle. Neither fires for a subagent.
 * `matcher` is the hook group's tool name matcher, for a tool event. Each hook ignores an
 * event from a subagent (`FROM_AN_AGENT`), except a `PermissionRequest` or `Elicitation`
 * (`anyAgent`): a prompt needs the owner whoever asked. A subagent's Waiting then ends as any
 * other does, by the owner's key or the main agent's next event.
 */
const ACTIVITY_EVENTS: {
  event: string;
  activity: SessionActivity;
  matcher?: string;
  /** An extended regex for this event's stdin when the hook should leave the state alone. */
  ignore?: string;
  /** Counts the event from a subagent too. */
  anyAgent?: true;
}[] = [
  {
    event: "SessionStart",
    activity: "idle",
    ignore: '"source"[[:space:]]*:[[:space:]]*"compact"',
  },
  { event: "UserPromptSubmit", activity: "working" },
  { event: "PermissionRequest", activity: "waiting", anyAgent: true },
  { event: "PreToolUse", activity: "waiting", matcher: "AskUserQuestion|ExitPlanMode" },
  { event: "Elicitation", activity: "waiting", anyAgent: true },
  { event: "PostToolUse", activity: "working" },
  { event: "PostToolUseFailure", activity: "working" },
  { event: "ElicitationResult", activity: "working" },
  { event: "Stop", activity: "idle" },
  { event: "StopFailure", activity: "idle" },
];

/** The hooks k-bench passes for a Claude Session's state, by Claude Code hook event. */
export function activityHooks(): Hooks {
  const each = ACTIVITY_EVENTS.map(
    ({ event, activity, matcher, ignore, anyAgent }): Hooks => {
      const ignored = [...(anyAgent ? [] : [FROM_AN_AGENT]), ...(ignore ? [ignore] : [])];
      const command = activityHook(activity, ignored);
      return {
        [event]: [
          { ...(matcher ? { matcher } : {}), hooks: [{ type: "command", command }] },
        ],
      };
    },
  );
  return mergeHooks(...each);
}

/**
 * The pane options a state is read from. Whoever lists the live Sessions for
 * `ClaudeSessionStates.read` names these to the tmux driver, and leaves their values to it.
 */
export const ACTIVITY_PANE_OPTIONS: readonly string[] = [
  ACTIVITY_OPTION,
  ACTIVITY_AT_OPTION,
];

const ACTIVITIES: readonly SessionActivity[] = ["working", "waiting", "idle"];

/** The state written on a Session's pane: Idle when empty, or when it isn't a state at all. */
function writtenActivity(written: string | undefined): SessionActivity {
  return ACTIVITIES.find((activity) => activity === written) ?? "idle";
}

/** Whether a Session is Waiting, by its pane's `ACTIVITY_PANE_OPTIONS`. */
export function isWaiting(options: Record<string, string>): boolean {
  return writtenActivity(options[ACTIVITY_OPTION]) === "waiting";
}

/** Whether a Session is Working, by its pane's `ACTIVITY_PANE_OPTIONS`. */
export function isWorking(options: Record<string, string>): boolean {
  return writtenActivity(options[ACTIVITY_OPTION]) === "working";
}

/**
 * A Session's state: none for a shell or a Stopped Session. A running Claude Session is in the
 * state last written, and Idle until a hook has run.
 */
export type ActivityOf = (session: {
  id: string;
  kind: SessionKind;
}) => SessionActivity | null;

/**
 * Whether `data` is nothing but mouse reports: what xterm.js sends for a click, a drag or the
 * wheel once tmux asks for the mouse, as SGR (`ESC[<b;x;yM`) or legacy (`ESC[M` and three
 * bytes, none of them ESC). Scrolling or clicking is not the owner answering a Session, so
 * it doesn't end Waiting.
 */
function isOnlyMouseReports(data: string): boolean {
  const [before, ...reports] = data.split("\x1b");
  return (
    before === "" &&
    reports.length > 0 &&
    reports.every(
      (report) => /^\[<\d+;\d+;\d+[Mm]$/.test(report) || /^\[M.{3}$/su.test(report),
    )
  );
}

export class ClaudeSessionStates {
  private readonly tmux: TmuxDriver;
  /** How long a Working Session prints nothing before it settles to Idle. */
  private readonly workingQuietMs: number;
  /**
   * Per Session with an `endWaiting` under way, whether another key came meanwhile. A run
   * of keys asks tmux one at a time, and once more after the last, so no key is dropped.
   */
  private readonly endingWaiting = new Map<string, boolean>();

  constructor(tmux: TmuxDriver, options: { workingQuietMs: number }) {
    this.tmux = tmux;
    this.workingQuietMs = options.workingQuietMs;
  }

  /**
   * Calls `onChange`, the "state changed" event, soon after a hook or the owner's answer
   * changes a state (and now and then when nothing did), until stopped. Settling to Idle
   * isn't announced: it happens in a read, which shows it.
   */
  watch(onChange: () => void): ChannelWatch {
    return this.tmux.watchChannel(ACTIVITY_CHANNEL, onChange);
  }

  /**
   * The owner sent these bytes to this Session. A key ends Waiting, since it is how they
   * answer or deny what Claude Code asked. Mouse reports don't, nor does `automatic` input,
   * which their terminal sent by itself.
   */
  ownerSent(
    sessionId: string,
    data: string,
    { automatic = false }: { automatic?: boolean } = {},
  ): void {
    if (automatic || isOnlyMouseReports(data)) return;
    if (this.endingWaiting.has(sessionId)) this.endingWaiting.set(sessionId, true);
    else this.answer(sessionId);
  }

  private answer(sessionId: string): void {
    this.endingWaiting.set(sessionId, false);
    // A Session that went away has no state to end; its tmux client's exit reports it.
    void this.endWaiting(sessionId)
      .catch(() => {})
      .finally(() => {
        const again = this.endingWaiting.get(sessionId);
        this.endingWaiting.delete(sessionId);
        if (again) this.answer(sessionId);
      });
  }

  /**
   * Makes a Waiting Claude Session Working. Any other state is left alone. It is sent as the
   * key arrives, so it reads the state the key answered: a Waiting that a hook writes after
   * it, for the next prompt, stays. It signals the activity channel only when the Session was
   * Waiting.
   */
  private async endWaiting(sessionId: string): Promise<void> {
    await this.tmux.setPaneOptionIf(sessionId, {
      option: ACTIVITY_OPTION,
      from: "waiting",
      to: "working",
      also: { option: ACTIVITY_AT_OPTION, value: String(nowInSeconds()) },
      signal: ACTIVITY_CHANNEL,
    });
  }

  /**
   * The Session's conversation shows Claude Code `started` a turn on a message it had queued,
   * or the owner `interrupted` one, perhaps by turning down what it asked. Neither fires a
   * hook, so an Idle Session is put right to Working, or a Working or Waiting one to Idle.
   */
  async conversationShows(
    sessionId: string,
    turn: "started" | "interrupted",
  ): Promise<void> {
    const [to, wrong]: [SessionActivity, SessionActivity[]] =
      turn === "started" ? ["working", ["idle"]] : ["idle", ["working", "waiting"]];
    for (const from of wrong) {
      await this.tmux.setPaneOptionIf(sessionId, {
        option: ACTIVITY_OPTION,
        from,
        to,
        also: { option: ACTIVITY_AT_OPTION, value: String(nowInSeconds()) },
        signal: ACTIVITY_CHANNEL,
      });
    }
  }

  /**
   * Reads the states of `live`, the Sessions listed with `ACTIVITY_PANE_OPTIONS`. Reading is
   * not free of effects: each Working Session that has been quiet long enough is settled to
   * Idle first. Returns the state of any one Session as of this read.
   */
  async read(live: ReadonlyMap<string, LiveSession>): Promise<ActivityOf> {
    const quietSince = nowInSeconds() - Math.ceil(this.workingQuietMs / 1000);
    const states = new Map(
      await Promise.all(
        [...live.values()].map(
          async (session) =>
            [session.id, await this.settled(session, quietSince)] as const,
        ),
      ),
    );
    return ({ id, kind }) => (kind === "claude" ? (states.get(id) ?? null) : null);
  }

  /**
   * The Session's state, first making it Idle if it is Working and has printed nothing, and
   * had no state written, since `quietSince` (epoch seconds, to tmux's one-second clock):
   * Claude Code fires no hook when a turn is interrupted, and a wrong Idle is better than a
   * wrong Working. The Idle is written back to tmux, so it latches: the redraws an idle
   * Claude Code makes now and then don't bring Working back, and only a hook or the owner's
   * key moves it on. A state a hook or key wrote after the Session was listed is left alone.
   * Waiting never settles, since a permission prompt doesn't redraw.
   */
  private async settled(
    session: LiveSession,
    quietSince: number,
  ): Promise<SessionActivity> {
    const written = writtenActivity(session.options[ACTIVITY_OPTION]);
    const lastChange = Math.max(
      Number(session.options[ACTIVITY_AT_OPTION]) || 0,
      session.lastOutput,
    );
    if (written !== "working" || lastChange > quietSince) return written;
    const after = await this.tmux.setPaneOptionIf(session.id, {
      option: ACTIVITY_OPTION,
      from: "working",
      to: "idle",
      quietSince: { time: quietSince, stampedBy: ACTIVITY_AT_OPTION },
    });
    // Undefined when the Session has gone since it was listed.
    return after === undefined ? written : writtenActivity(after);
  }
}
