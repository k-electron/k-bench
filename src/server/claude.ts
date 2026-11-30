/**
 * Launching Claude Code for a Claude Session (ADR-0005). k-bench starts it through its
 * documented command-line flags and learns which conversation it is on, and whether it is
 * Working, Waiting or Idle, through silent hooks, and its Model, Context used and the owner's
 * Usage limits through its status line, so everything k-bench knows about Claude Code is in this file: the flags it
 * passes, the hooks, the status line wrapper, and the launcher script that runs it.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_LAUNCH_OPTIONS,
  LAUNCH_CHOICES,
  type LaunchOptions,
} from "../shared/launch-options.ts";
import type { ClaudeReport, SessionActivity } from "../shared/state-protocol.ts";

/**
 * Reads Launch options from a request. A field left out is Default; a value that is not one
 * of the choices is refused, naming the field (`claude.model`).
 */
export function parseLaunchOptions(
  value: unknown,
): { options: LaunchOptions } | { error: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { error: "claude must be an object" };
  }
  const given = value as Record<string, unknown>;
  const options: LaunchOptions = { ...DEFAULT_LAUNCH_OPTIONS };
  for (const field of ["model", "effort", "advisor"] as const) {
    const choice = given[field];
    if (choice === undefined) continue;
    const choices: readonly unknown[] = LAUNCH_CHOICES[field];
    if (!choices.includes(choice)) {
      return {
        error: `claude.${field} must be one of ${LAUNCH_CHOICES[field].join(", ")}`,
      };
    }
    (options as unknown as Record<string, unknown>)[field] = choice;
  }
  if (given.focusView !== undefined) {
    if (typeof given.focusView !== "boolean") {
      return { error: "claude.focusView must be true or false" };
    }
    options.focusView = given.focusView;
  }
  return { options };
}

/** What a Claude Session is started with. */
export interface ClaudeLaunch {
  /** The Claude conversation the Session runs: a UUID k-bench generated at creation. */
  conversationId: string;
  options: LaunchOptions;
  /**
   * `start` is the first launch, which names the conversation (`--session-id`). `resume` is a
   * restart, which resumes it (`--resume`) and, when there is nothing to resume, starts it
   * with that same ID.
   */
  mode: "start" | "resume";
}

/**
 * The tmux pane user option the conversation hook writes the conversation ID to, on the pane
 * Claude Code runs in, and the tmux `wait-for` channel it signals after (see `TmuxDriver`).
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
 * signal after, so the state feed re-reads at once (see `TmuxDriver`). It is empty until a
 * hook has run, which reads as Idle.
 */
export const ACTIVITY_OPTION = "@kb-activity";
export const ACTIVITY_CHANNEL = "kb-activity-changed";
/**
 * The pane option every write of `ACTIVITY_OPTION` stamps with the time, in epoch seconds, so
 * a state written moments ago is never taken for a quiet one (see `TmuxDriver.decayWorking`).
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
 *   own key ends Waiting too (see `TmuxDriver.endWaiting`).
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

type HookGroups = { matcher?: string; hooks: { type: "command"; command: string }[] }[];

/** Every hook k-bench passes, by Claude Code hook event: the conversation's, then the states'. */
function launchHooks(): Record<string, HookGroups> {
  const hooks: Record<string, HookGroups> = {
    SessionStart: [{ hooks: [{ type: "command", command: CONVERSATION_HOOK }] }],
  };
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

/** Where the status line wrapper finds what it needs on the Host. */
export interface StatusLineSetup {
  /** The folder of the owner's user-level Claude Code settings (`claudeUserSettingsDir`). */
  userSettingsDir: string;
  /** The folder the wrapper leaves each reading in, for k-bench to take (`StatusLineReadings`). */
  readingsDir: string;
}

/**
 * The tmux `wait-for` channel the status line wrapper signals once it has left a reading in
 * the readings folder (see `TmuxDriver.watchReadings`). Named for the Usage limits, which
 * its readings carried first: the wrappers of Claude Sessions launched before that changed
 * still signal this name, and keep doing so until they restart.
 */
export const READINGS_CHANNEL = "kb-usage-changed";

/** The owner's own status line, from their Claude Code settings. */
interface OwnerStatusLine {
  command: string;
  padding?: number;
  refreshInterval?: number;
}

/**
 * The status line Claude Code would run in `folder` without k-bench: the one in the first of
 * the local, project and user settings that sets one, as Claude Code ranks them. Null when
 * none does, and "unreadable" when any of those files exists but can't be read or parsed, or
 * its status line isn't a command: k-bench then can't tell which one Claude Code would run.
 */
function ownerStatusLine(
  folder: string,
  userSettingsDir: string,
): OwnerStatusLine | null | "unreadable" {
  const files = [
    join(folder, ".claude", "settings.local.json"),
    join(folder, ".claude", "settings.json"),
    join(userSettingsDir, "settings.json"),
  ];
  let found: OwnerStatusLine | null = null;
  for (const file of files) {
    let settings: unknown;
    try {
      settings = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      return "unreadable";
    }
    if (typeof settings !== "object" || settings === null) return "unreadable";
    const statusLine = (settings as { statusLine?: unknown }).statusLine;
    if (statusLine === undefined || found) continue;
    if (typeof statusLine !== "object" || statusLine === null) return "unreadable";
    const { command, padding, refreshInterval } = statusLine as Record<string, unknown>;
    if (typeof command !== "string") return "unreadable";
    found = {
      command,
      ...(typeof padding === "number" ? { padding } : {}),
      ...(typeof refreshInterval === "number" ? { refreshInterval } : {}),
    };
  }
  return found;
}

/** `text` as a single-quoted `sh` word, so nothing in it is expanded or run. */
function shellWord(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

/**
 * The status line command every launch sets, which Claude Code runs with its status line
 * input (a JSON object) on stdin. It leaves every input for k-bench in the readings folder,
 * one file per Claude Session named after its id (written beside, then moved in, so k-bench
 * never reads half of one), and signals the channel: each carries the Session's Model and
 * Context used, and some the Usage limits too. The name says whose a reading is even once
 * the Session has stopped. Then it runs the owner's own status line on the same input, so it
 * prints exactly what that prints and exits with its status; with no owner status line it
 * prints nothing.
 *
 * It is plain POSIX `sh` with no `jq`, like the hooks: the server, not the shell, reads the
 * JSON. k-bench's own steps are silenced and can't fail the run. The input is read whole and
 * kept byte for byte: a command substitution drops trailing newlines, so a mark is read after
 * it and dropped. The owner's command, the folder and the file name are single-quoted words,
 * never spliced in as script.
 */
function statusLineCommand(
  owner: string | undefined,
  readingsDir: string,
  sessionId: string,
): string {
  return [
    `input=$(cat; printf x); input=\${input%x};`,
    "{",
    `dir=${shellWord(readingsDir)}; tmp="$dir/.$$.tmp";`,
    `printf '%s' "$input" >"$tmp" && mv -f "$tmp" "$dir"/${shellWord(`${sessionId}.json`)} &&`,
    `tmux wait-for -S ${READINGS_CHANNEL} || rm -f "$tmp";`,
    "} >/dev/null 2>&1;",
    owner === undefined ? "exit 0" : `printf '%s' "$input" | sh -c ${shellWord(owner)}`,
  ].join(" ");
}

/**
 * The `statusLine` every launch sets: the wrapper above around the owner's own status line,
 * with its `padding` and `refreshInterval`. Undefined when the owner's settings can't be
 * read, so their status line, whatever it is, stays in charge and only the readings stop.
 */
function launchStatusLine(
  folder: string,
  sessionId: string,
  setup: StatusLineSetup,
): object | undefined {
  const owner = ownerStatusLine(folder, setup.userSettingsDir);
  if (owner === "unreadable") return undefined;
  return {
    type: "command",
    command: statusLineCommand(owner?.command, setup.readingsDir, sessionId),
    ...(owner?.padding === undefined ? {} : { padding: owner.padding }),
    ...(owner?.refreshInterval === undefined
      ? {}
      : { refreshInterval: owner.refreshInterval }),
  };
}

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

/**
 * The `--settings` every launch passes: k-bench's hooks, its status line, Claude Code's
 * `dark` theme and, with Focus view on, its keys. The theme is fixed, not a Launch option:
 * the owner's own theme may be `light`, which colours some text near-black, unreadable on
 * k-bench's dark terminal. Focus view needs both keys: it does nothing without the
 * fullscreen renderer, and fullscreen is not the default on every machine. `--settings`
 * applies to that launch only and adds to the owner's own settings and hooks, or outranks
 * them (the status line replaces theirs, which the wrapper then runs), leaving their files
 * unchanged.
 */
function launchSettings(focusView: boolean, statusLine: object | undefined): string {
  return JSON.stringify({
    hooks: launchHooks(),
    ...(statusLine ? { statusLine } : {}),
    theme: "dark",
    ...(focusView ? { viewMode: "focus", tui: "fullscreen" } : {}),
  });
}

/**
 * The flags that follow the one naming the conversation. This is where Launch options become
 * flags: a Default option adds nothing. Advisor Off is not a flag (there is none): the
 * launcher sets `CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1` for it. `--settings` is always passed,
 * for k-bench's hooks, its status line and the dark theme.
 */
function launchOptionArguments(
  options: LaunchOptions,
  statusLine: object | undefined,
): string[] {
  const { model, effort, advisor, focusView } = options;
  return [
    ...(model === "default" ? [] : ["--model", model]),
    ...(effort === "default" ? [] : ["--effort", effort]),
    ...(advisor === "default" || advisor === "off" ? [] : ["--advisor", advisor]),
    "--settings",
    launchSettings(focusView, statusLine),
  ];
}

/** Printed, and waited on, when Claude Code exits with an error. */
const ERROR_MESSAGE = "Claude Code exited with an error. Press any key to close.";

/**
 * Runs Claude Code in the folder, then ends the pane on status 0. On any other status it holds
 * the screen, so the error above it can be read, until a key is pressed. There is no shell
 * underneath: whichever way it ends, the pane ends with it.
 *
 * A restart (mode "resume") tries `--resume <conversation ID>` first. Claude Code saves a
 * conversation only after its first message, so with nothing to resume that fails with exit 1
 * and the launcher tries once more with `--session-id <conversation ID>`. This is safe
 * without looking at Claude Code's files (ADR-0005): `--session-id` fails with exit 1 on an
 * ID that already has a conversation, so the two attempts can never both run one conversation
 * and neither can fork or overwrite it. Both attempts get every Launch option, because
 * `--resume` does not restore `--settings`. Advisor Off sets
 * `CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1` for both, because leaving out `--advisor` is not
 * enough when the owner's settings turn the advisor on.
 *
 * Arguments, never script text: the folder, the program, whether the advisor is off (1 or 0),
 * the mode, the conversation ID, then the option flags. It is plain POSIX `sh` (the wait for
 * a key uses `stty` and `dd`, not `read -n`, which zsh spells differently), so it runs the
 * same under macOS's bash-as-sh and any `sh`. The `cd` is repeated because the owner's login
 * startup files may change directory.
 */
const LAUNCHER = `
cd -- "$1"
program=$2
advisor_off=$3
mode=$4
conversation=$5
shift 5
[ "$advisor_off" = 1 ] && export CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1
if [ "$mode" = resume ]; then
  "$program" --resume "$conversation" "$@"
  [ "$?" -eq 0 ] && exit 0
fi
"$program" --session-id "$conversation" "$@"
status=$?
[ "$status" -eq 0 ] && exit 0
printf '\\n%s\\n' '${ERROR_MESSAGE}'
saved=$(stty -g)
stty -icanon -echo min 1 time 0
dd bs=1 count=1 >/dev/null 2>&1
stty "$saved"
exit "$status"
`;

/**
 * What a Claude Session's pane runs, as an argument list for `tmux new-session`.
 *
 * Three programs, each there for a reason:
 * 1. zsh with no startup files changes into `folder`. tmux ignores `-c` once its own working
 *    directory has been deleted (see `sessionCommand` in tmux.ts), and bash prints a
 *    `getcwd` error then.
 * 2. The owner's login shell (`shell`) runs `exec "$@"`. It only exists to give the launcher
 *    the owner's PATH, so `claude` resolves as in a terminal on the Host, even though
 *    launchd provides a bare environment. It is interactive too, because the Claude Code
 *    installer adds itself to PATH in `.zshrc`, which a login shell alone does not read.
 * 3. `/bin/sh` runs the launcher.
 *
 * The folder, the program and every flag are positional arguments, never spliced into a
 * script, so nothing in them can break or inject into it.
 */
export function claudeCommand(input: {
  folder: string;
  shell: string;
  program: string;
  /** The Claude Session's id, which its status line readings are named after. */
  sessionId: string;
  statusLine: StatusLineSetup;
  launch: ClaudeLaunch;
}): string[] {
  const { folder, shell, program, sessionId, statusLine, launch } = input;
  return [
    "/bin/zsh",
    "-f",
    "-c",
    'cd -- "$1"; shift; exec "$@"',
    "zsh",
    folder,
    shell,
    "-l",
    "-i",
    "-c",
    'exec "$@"',
    "kb-login",
    "/bin/sh",
    "-c",
    LAUNCHER,
    "kb-launcher",
    folder,
    program,
    launch.options.advisor === "off" ? "1" : "0",
    launch.mode,
    launch.conversationId,
    ...launchOptionArguments(
      launch.options,
      launchStatusLine(folder, sessionId, statusLine),
    ),
  ];
}
