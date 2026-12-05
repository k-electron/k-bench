/**
 * What Claude Code reports to k-bench to be kept (ADR-0005): the conversation each Claude
 * Session is on, with its Transcript's file, through a silent `SessionStart` hook, and each
 * Session's Model and Context used and the owner's Usage limits through its status line.
 * It owns the shell that leaves each report; `session-program.ts` places it in each launch.
 */

import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import type { ClaudeReport } from "../shared/state-protocol.ts";
import { type Hooks, shellWord, silentHook } from "./claude-commands.ts";
import type { Store } from "./store.ts";
import type { ChannelWatch, TmuxDriver } from "./tmux.ts";

/**
 * The tmux pane user option the conversation hook writes the conversation ID to, on the pane
 * Claude Code runs in, and the tmux `wait-for` channel it signals after.
 */
const CONVERSATION_OPTION = "@kb-conversation";
const CONVERSATION_CHANNEL = "kb-conversation-changed";
/**
 * The tmux pane user option the conversation hook writes the conversation's transcript file
 * to, from the same report as `CONVERSATION_OPTION`: empty when the report named none.
 */
const TRANSCRIPT_OPTION = "@kb-transcript";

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
 * Claude Code adds a `SessionStart` hook's output to the conversation, so it is silent and
 * never fails (`silentHook`). It is plain POSIX `sh` with tools every Mac has (no `jq`),
 * because it runs under the owner's own environment. Bare `tmux` reaches k-bench's socket
 * through `$TMUX`, which tmux sets in the pane. The values are passed as arguments, so they
 * cannot inject into a tmux command; k-bench ignores an ID that isn't UUID-shaped, and a path not named
 * for the conversation (see `storeConversations`).
 */
const CONVERSATION_HOOK = silentHook(
  "input=$(tr -d '\\n');",
  `id=$(printf '%s' "$input" | sed -n ${sedJsonString("session_id")});`,
  `transcript=$(printf '%s' "$input" | sed -n ${sedJsonString("transcript_path")});`,
  '[ -n "$id" ] && [ -n "$TMUX_PANE" ] &&',
  `tmux set-option -p -t "$TMUX_PANE" ${CONVERSATION_OPTION} "$id"`,
  `\\; set-option -p -t "$TMUX_PANE" ${TRANSCRIPT_OPTION} "$transcript" &&`,
  `tmux wait-for -S ${CONVERSATION_CHANNEL};`,
);

/** The hook k-bench passes to follow the conversation. */
export function conversationHooks(): Hooks {
  return {
    SessionStart: [{ hooks: [{ type: "command", command: CONVERSATION_HOOK }] }],
  };
}

/** A conversation ID as Claude Code makes them. Anything else a hook reports is ignored. */
const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The transcript file a hook reported for `conversation`, or null unless it is an absolute
 * path to a file named for the conversation, `<conversation>.jsonl` (ADR-0005: anything else
 * is ignored, never guessed at). k-bench never builds the path itself.
 */
function transcriptFileOf(conversation: string, reported: string): string | null {
  return isAbsolute(reported) && basename(reported) === `${conversation}.jsonl`
    ? reported
    : null;
}

/**
 * The tmux `wait-for` channel the status line wrapper signals once it has left a reading in
 * the readings folder. Named for the Usage limits, which its readings carried first: the
 * wrappers of Claude Sessions launched before that changed still signal this name, and keep
 * doing so until they restart.
 */
const READINGS_CHANNEL = "kb-usage-changed";

/**
 * The folder of an instance's data folder that Claude Sessions leave status line readings in.
 * Named for the Usage limits, which it held first; renaming it would lose a reading left
 * while k-bench was down across an upgrade.
 */
export function statusLineReadingsDir(dataDir: string): string {
  return join(dataDir, "usage-readings");
}

/**
 * The `sh` the status line wrapper runs to leave its input, held in `$input`, as a Claude
 * Session's reading: one file per Session, named after its id, written beside, then moved in,
 * so k-bench never reads half of one, and then the channel is signalled. The name says whose
 * a reading is even once the Session has stopped. The folder and the file name are
 * single-quoted words, never spliced in as script.
 */
export function leaveReading(readingsDir: string, sessionId: string): string {
  return [
    `dir=${shellWord(readingsDir)}; tmp="$dir/.$$.tmp";`,
    `printf '%s' "$input" >"$tmp" && mv -f "$tmp" "$dir"/${shellWord(`${sessionId}.json`)} &&`,
    `tmux wait-for -S ${READINGS_CHANNEL} || rm -f "$tmp";`,
  ].join(" ");
}

/** A reading k-bench has claimed, renamed so a newer one from the same Session can land. */
const CLAIMED = ".claimed-";

/**
 * How old a reading still being written must be before it counts as abandoned: the wrapper
 * writes one in a moment, so one this old was left by a status line stopped before its `mv`.
 */
const ABANDONED_MS = 60_000;

/** One Usage limit as a status line input reports it, in milliseconds since the epoch. */
interface UsageReading {
  usedPercentage: number;
  resetsAt: number;
}

/** The Usage limits one status line input reports; a window it leaves out is missing. */
interface UsageLimitsReading {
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
 * Takes what Claude Code reports into the store. It is the only thing that stores a Claude
 * Session's conversation after the one it was made with.
 *
 * A conversation arrives on the Session's tmux pane (see `CONVERSATION_HOOK`). A status line
 * reading arrives as a file in the readings folder (see `leaveReading`) holding a whole
 * status line input, named after its Session, so a Session's newer reading replaces one not
 * taken yet, and a reading left by a Session that has stopped since is still
 * its own; its time is when it was written, so readings left while k-bench was down still
 * count from when Claude Code sent them. Files starting with "." other than claimed ones are
 * still being written, and are left alone until they are a minute old, when they are removed
 * as abandoned.
 */
export class ClaudeReportIntake {
  private readonly store: Store;
  private readonly tmux: TmuxDriver;
  private readonly readingsDir: string;

  constructor(store: Store, tmux: TmuxDriver, readingsDir: string) {
    this.store = store;
    this.tmux = tmux;
    this.readingsDir = readingsDir;
    mkdirSync(readingsDir, { recursive: true });
  }

  /**
   * Takes in what was reported while k-bench was down. Readings that can't be taken are left
   * for later, rather than keeping k-bench from starting.
   */
  async catchUp(): Promise<void> {
    await this.storeConversations();
    try {
      this.takeReadings();
    } catch (error) {
      console.error("could not take a status line reading", error);
    }
  }

  /**
   * Takes in each report as it arrives, one after another, until stopped, calling
   * `onStateChange` whenever it stores something: a new conversation or Transcript, or any
   * reading. The watches also call back now and then without a signal
   * (`TmuxDriver.watchChannel`), so a report whose signal was missed, or that couldn't be
   * stored then, is picked up later. Stopping waits for the last, after which nothing more is
   * stored.
   */
  watch(onStateChange: () => void): ChannelWatch {
    let following = Promise.resolve();
    const follow = (
      channel: string,
      failure: string,
      take: () => boolean | Promise<boolean>,
    ) =>
      this.tmux.watchChannel(channel, () => {
        following = following
          .then(async () => {
            if (await take()) onStateChange();
          })
          .catch((error) => console.error(failure, error));
      });
    const watches = [
      follow(CONVERSATION_CHANNEL, "could not follow a Claude conversation", () =>
        this.storeConversations(),
      ),
      follow(READINGS_CHANNEL, "could not take a status line reading", () =>
        this.takeReadings(),
      ),
    ];
    return {
      stop: async () => {
        await Promise.all(watches.map((watch) => watch.stop()));
        await following;
      },
    };
  }

  /**
   * Stores the conversation each live Claude Session reports being on, so a restart resumes
   * it (ADR-0005), with its transcript file, so its Transcript reads it. Returns whether
   * either changed for any Session.
   */
  private async storeConversations(): Promise<boolean> {
    const live = await this.tmux.listSessions([CONVERSATION_OPTION, TRANSCRIPT_OPTION]);
    let changed = false;
    for (const { id, options } of live) {
      const conversation = options[CONVERSATION_OPTION] ?? "";
      if (!CONVERSATION_ID.test(conversation)) continue;
      const transcript = transcriptFileOf(conversation, options[TRANSCRIPT_OPTION] ?? "");
      if (this.store.setConversation(id, conversation, transcript)) changed = true;
    }
    return changed;
  }

  /**
   * Records every waiting reading, oldest first, and removes it: each one's Model and Context
   * used for the Claude Session it is named after, and the owner's Usage limits when it
   * carries them, even if that Session is gone. A field or window a reading leaves out, or
   * reports malformed, keeps its last value (but see `Store.setClaudeReport` for a new
   * conversation). Returns whether anything was taken.
   */
  private takeReadings(): boolean {
    const claimed: string[] = [];
    for (const name of readdirSync(this.readingsDir)) {
      if (name.startsWith(CLAIMED)) {
        // Left by a k-bench that stopped while taking it.
        claimed.push(join(this.readingsDir, name));
      } else if (name.startsWith(".") && name.endsWith(".tmp")) {
        removeIfAbandoned(join(this.readingsDir, name));
      } else if (!name.startsWith(".") && name.endsWith(".json")) {
        const path = join(this.readingsDir, `${CLAIMED}${name}`);
        try {
          // Renamed before reading, so a newer reading moved in meanwhile isn't lost.
          renameSync(join(this.readingsDir, name), path);
          claimed.push(path);
        } catch {
          // Gone already.
        }
      }
    }
    const readings = claimed
      .map((path) => {
        try {
          const receivedAt = Math.round(statSync(path).mtimeMs);
          const input = readFileSync(path, "utf8");
          unlinkSync(path);
          const sessionId = basename(path, ".json").slice(CLAIMED.length);
          return { receivedAt, sessionId, ...readStatusLine(input) };
        } catch {
          return undefined;
        }
      })
      .filter((reading) => reading !== undefined)
      .sort((a, b) => a.receivedAt - b.receivedAt);
    this.store.transaction(() => {
      for (const { receivedAt, sessionId, usageLimits: limits, report } of readings) {
        if (limits.fiveHour)
          this.store.setUsageLimit("fiveHour", { ...limits.fiveHour, receivedAt });
        if (limits.weekly)
          this.store.setUsageLimit("weekly", { ...limits.weekly, receivedAt });
        if (report) this.store.setClaudeReport(sessionId, report, receivedAt);
      }
    });
    return readings.length > 0;
  }
}

/** Removes a reading still being written if it has been for too long to be still going. */
function removeIfAbandoned(path: string): void {
  try {
    if (Date.now() - statSync(path).mtimeMs > ABANDONED_MS) unlinkSync(path);
  } catch {
    // Moved into place or removed meanwhile.
  }
}

/**
 * What k-bench reads from one status line input: the owner's Usage limits, and the Claude
 * Session's report, undefined when the input carries nothing of it. An input that isn't JSON
 * reads as neither (ADR-0005).
 */
function readStatusLine(input: string): {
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
