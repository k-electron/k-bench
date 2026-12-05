/**
 * A Claude Session's state (ADR-0005): k-bench learns whether it is Working, Waiting or Idle
 * through silent hooks. Here are those hooks and the tmux pane options and channel they use.
 * `session-program.ts` places the hooks in each launch. What else Claude Code reports is
 * `claude-report-intake.ts`'s.
 */

import type { SessionActivity } from "../shared/state-protocol.ts";
import type { Hooks } from "./session-program.ts";
import { type LiveSession, nowInSeconds, type TmuxDriver } from "./tmux.ts";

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
 * a state written moments ago is never taken for a quiet one (see `decayWorking`).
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
 * built like the conversation hook (`claude-report-intake.ts`), for the same reasons: it
 * prints nothing, exits 0
 * whatever happens, and is one line of plain `sh` with no `jq`. The state it writes is
 * k-bench's own word, never taken from stdin.
 */
function activityHook(activity: SessionActivity, ignore: string[]): string {
  // With nothing to ignore there is no test at all: an empty pattern would match anything.
  const skip = ignore.length
    ? `printf '%s' "$input" | grep -Eq '${ignore.join("|")}'`
    : "false";
  return [
    "{",
    // Read whole either way, so Claude Code never writes to a hook that has gone.
    "input=$(tr -d '\\n');",
    `if ${skip}; then :;`,
    'elif [ -n "$TMUX_PANE" ]; then',
    // Stamped first, so a decay never sees the new state with the old time.
    `tmux set-option -p -t "$TMUX_PANE" ${ACTIVITY_AT_OPTION} "$(date +%s)"`,
    `\\; set-option -p -t "$TMUX_PANE" ${ACTIVITY_OPTION} ${activity} &&`,
    `tmux wait-for -S ${ACTIVITY_CHANNEL};`,
    "fi;",
    "} >/dev/null 2>&1; exit 0",
  ].join(" ");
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
 *   own key ends Waiting too (see `endWaiting`).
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
  const hooks: Hooks = {};
  for (const { event, activity, matcher, ignore, anyAgent } of ACTIVITY_EVENTS) {
    const ignored = [...(anyAgent ? [] : [FROM_AN_AGENT]), ...(ignore ? [ignore] : [])];
    hooks[event] = [
      ...(hooks[event] ?? []),
      {
        ...(matcher ? { matcher } : {}),
        hooks: [{ type: "command", command: activityHook(activity, ignored) }],
      },
    ];
  }
  return hooks;
}

const ACTIVITIES: readonly SessionActivity[] = ["working", "waiting", "idle"];

/**
 * A Session's state from what the activity hooks wrote: Idle while it is empty, before any
 * hook has run, or when it isn't a state at all.
 */
export function activityOf(written: string | undefined): SessionActivity {
  return ACTIVITIES.find((activity) => activity === written) ?? "idle";
}

/**
 * When, in epoch seconds, the Session last printed anything or had its state written,
 * whichever is later (to tmux's one-second clock).
 */
export function lastChangeOf(live: LiveSession): number {
  return Math.max(Number(live.options[ACTIVITY_AT_OPTION]) || 0, live.lastOutput);
}

/**
 * Makes a Waiting Claude Session Working, for a key the owner sent it, which is how they
 * answer or deny what it asked (see Waiting in the glossary). Any other state is left
 * alone. It is sent as the key arrives, so it reads the state the key answered: a Waiting
 * that a hook writes after it, for the next prompt, stays. It signals the activity channel
 * only when the Session was Waiting.
 */
export async function endWaiting(tmux: TmuxDriver, id: string): Promise<void> {
  await tmux.setPaneOptionIf(id, {
    option: ACTIVITY_OPTION,
    from: "waiting",
    to: "working",
    also: { option: ACTIVITY_AT_OPTION, value: String(nowInSeconds()) },
    signal: ACTIVITY_CHANNEL,
  });
}

/**
 * Makes a Working Claude Session Idle if it has printed nothing, and had no state written,
 * since `quietSince` (epoch seconds), and returns the state it is in after. Any other state
 * is left alone, as is one a hook or the owner's key wrote after it was last read. Returns
 * undefined when the Session has gone.
 */
export async function decayWorking(
  tmux: TmuxDriver,
  id: string,
  quietSince: number,
): Promise<SessionActivity | undefined> {
  const after = await tmux.setPaneOptionIf(id, {
    option: ACTIVITY_OPTION,
    from: "working",
    to: "idle",
    quietSince: { time: quietSince, stampedBy: ACTIVITY_AT_OPTION },
  });
  return after === undefined ? undefined : activityOf(after);
}
