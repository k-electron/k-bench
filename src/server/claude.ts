/**
 * What Claude Code reports (ADR-0005): k-bench learns which conversation a Claude Session is
 * on through a silent hook, and its Model, Context used and the owner's Usage limits through
 * its status line. Here are that hook, the tmux pane options and channels it uses, and the
 * reading of a status line input. `session-program.ts` places the hook and the status line
 * wrapper in each launch.
 */

import type { ClaudeReport } from "../shared/state-protocol.ts";
import type { Hooks } from "./session-program.ts";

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

/** The hook k-bench passes to follow the conversation. */
export function conversationHooks(): Hooks {
  return {
    SessionStart: [{ hooks: [{ type: "command", command: CONVERSATION_HOOK }] }],
  };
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
