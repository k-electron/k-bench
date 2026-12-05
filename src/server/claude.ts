/**
 * What Claude Code reports (ADR-0005): k-bench learns which conversation a Claude Session is
 * on, and whether it is Working, Waiting or Idle, through silent hooks, and its Model,
 * Context used and the owner's Usage limits through its status line. Here are those hooks,
 * the tmux pane options and channels they use, and the reading of a status line input.
 * `session-program.ts` places the hooks and the status line wrapper in each launch.
 */

import type { ClaudeReport, SessionActivity } from "../shared/state-protocol.ts";
import type { Hooks } from "./session-program.ts";
import { type LiveSession, nowInSeconds, type TmuxDriver } from "./tmux.ts";

/**
 * The tmux pane user option the conversation hook writes the conversation ID to, on the pane
 * Claude Code runs in, and the tmux `wait-for` channel it signals after.
 */
export const CONVERSATION_OPTION = "@kb-conversation";
export const CONVERSATION_CHANNEL = "kb-conversation-changed";
/**
 * The tmux pane user option the conversation hook writes the conversation's transcript file
 * to, from the same report as `CONVERSATION_OPTION`: empty when the report named none.
 */
export const TRANSCRIPT_OPTION = "@kb-transcript";

/** A `sed` script printing the string value of the JSON key `key` on its one line. */
function sedJsonString(key: string): string {
  return `'s/.*"${key}"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p'`;
}

/**
 * Claude Code runs this `SessionStart` hook whenever a conversation starts in the Session,
 * whatever started it: the launch, `/clear`, `/resume`, `/branch`, compaction (which keeps
 * the ID) or a `/restart`. It takes `session_id` and `transcript_path` from the JSON on stdin
 * and records both on its own tmux pane in one tmux call, the path empty when there is none,
 * so a path never outlives its conversation, then signals the channel, as the Bell does.
 *
 * Claude Code adds a `SessionStart` hook's output to the conversation, so it prints nothing,
 * and it exits 0 whatever happens, so a missing tool never shows in Claude Code (ADR-0005).
 * It is one line of plain POSIX `sh` with tools every Mac has (no `jq`), because it runs
 * under the owner's own environment. Bare `tmux` reaches k-bench's socket through `$TMUX`,
 * which tmux sets in the pane. The values are passed as arguments, so they cannot inject
 * into a tmux command; k-bench ignores an ID that isn't UUID-shaped, and a path not named
 * for the conversation (see `Reconciler`).
 */
const CONVERSATION_HOOK = [
  "{",
  "input=$(tr -d '\\n');",
  `id=$(printf '%s' "$input" | sed -n ${sedJsonString("session_id")});`,
  `transcript=$(printf '%s' "$input" | sed -n ${sedJsonString("transcript_path")});`,
  '[ -n "$id" ] && [ -n "$TMUX_PANE" ] &&',
  `tmux set-option -p -t "$TMUX_PANE" ${CONVERSATION_OPTION} "$id"`,
  `\\; set-option -p -t "$TMUX_PANE" ${TRANSCRIPT_OPTION} "$transcript" &&`,
  `tmux wait-for -S ${CONVERSATION_CHANNEL};`,
  "} >/dev/null 2>&1; exit 0",
].join(" ");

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
 * built like the conversation hook, for the same reasons: it prints nothing, exits 0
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

/** The hook k-bench passes to follow the conversation. */
export function conversationHooks(): Hooks {
  return {
    SessionStart: [{ hooks: [{ type: "command", command: CONVERSATION_HOOK }] }],
  };
}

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

/**
 * The tmux `wait-for` channel the status line wrapper signals once it has left a reading in
 * the readings folder (see `StatusLineReadings`). Named for the Usage limits, which
 * its readings carried first: the wrappers of Claude Sessions launched before that changed
 * still signal this name, and keep doing so until they restart.
 */
export const READINGS_CHANNEL = "kb-usage-changed";

/** One Usage limit as a status line input reports it, in milliseconds since the epoch. */
export interface UsageReading {
  usedPercentage: number;
  resetsAt: number;
}

/** The Usage limits one status line input reports; a window it leaves out is missing. */
export interface UsageLimitsReading {
  fiveHour?: UsageReading;
  weekly?: UsageReading;
}

/**
 * A Claude Session's report as one status line input gives it, with the Claude conversation
 * it was made on: a field the input leaves out is missing.
 */
export interface ClaudeReading extends Partial<ClaudeReport> {
  /** The Claude conversation's ID, which Claude Code calls `session_id`. */
  conversationId?: string;
}

/**
 * What k-bench reads from one status line input: the owner's Usage limits, and the Claude
 * Session's report, undefined when the input carries nothing of it. An input that isn't JSON
 * reads as neither (ADR-0005).
 */
export function readStatusLine(input: string): {
  usageLimits: UsageLimitsReading;
  report?: ClaudeReading;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    return { usageLimits: {} };
  }
  const report = readClaudeReport(parsed);
  return { usageLimits: readUsageLimits(parsed), ...(report && { report }) };
}

/**
 * The Usage limits a status line input reports: `rate_limits.five_hour` and
 * `rate_limits.seven_day`, each `{ used_percentage, resets_at }` (epoch seconds). Claude Code
 * leaves out `rate_limits` on some plans and before the first reply, and a window once it has
 * reset, so either may be missing. Anything malformed is left out too (ADR-0005): a window
 * counts only with a finite `used_percentage` and `resets_at`.
 */
function readUsageLimits(parsed: unknown): UsageLimitsReading {
  const limits = field(parsed, "rate_limits");
  const window = (name: string): UsageReading | undefined => {
    const value = field(limits, name);
    const used = field(value, "used_percentage");
    const resets = field(value, "resets_at");
    if (!Number.isFinite(used) || !Number.isFinite(resets)) return undefined;
    return { usedPercentage: used as number, resetsAt: (resets as number) * 1000 };
  };
  const fiveHour = window("five_hour");
  const weekly = window("seven_day");
  return { ...(fiveHour && { fiveHour }), ...(weekly && { weekly }) };
}

/**
 * The Model and Context used a status line input reports, and the conversation they belong
 * to: `model.display_name`, from `context_window` its `used_percentage`, `total_input_tokens`
 * (the tokens `used_percentage` counts, so taken only beside it) and `context_window_size`,
 * and `session_id`. Claude Code sends `used_percentage` as null, and 0 tokens, until a
 * conversation's or a new process's first reply. A field missing, null or malformed is left
 * out; undefined when the input carries none of them.
 */
function readClaudeReport(parsed: unknown): ClaudeReading | undefined {
  const conversationId = field(parsed, "session_id");
  const model = field(field(parsed, "model"), "display_name");
  const context = field(parsed, "context_window");
  const number = (name: string, valid: (value: number) => boolean) => {
    const value = field(context, name);
    return typeof value === "number" && Number.isFinite(value) && valid(value)
      ? value
      : undefined;
  };
  const report: ClaudeReading = {
    ...(typeof conversationId === "string" &&
      conversationId !== "" && { conversationId }),
    ...(typeof model === "string" && model.trim() !== "" && { model: model.trim() }),
  };
  const contextUsed = number("used_percentage", (value) => value >= 0);
  const tokensUsed = number("total_input_tokens", (value) => value >= 0);
  const contextWindow = number("context_window_size", (value) => value > 0);
  // The share is worked out from these tokens, so they are one measurement: Claude Code sends
  // no tokens beside a null share, before a new process's first reply.
  if (contextUsed !== undefined) {
    report.contextUsed = contextUsed;
    if (tokensUsed !== undefined) report.tokensUsed = Math.round(tokensUsed);
  }
  if (contextWindow !== undefined) report.contextWindow = Math.round(contextWindow);
  return Object.keys(report).length > 0 ? report : undefined;
}

/** `value[name]` when `value` is a JSON object, else undefined. */
function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)[name]
    : undefined;
}
