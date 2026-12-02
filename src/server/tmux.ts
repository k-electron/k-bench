import { execFile, spawn } from "node:child_process";
import { userInfo } from "node:os";
import { promisify } from "node:util";
import * as pty from "node-pty";
import type { SessionActivity } from "../shared/state-protocol.ts";
import {
  ACTIVITY_AT_OPTION,
  ACTIVITY_CHANNEL,
  ACTIVITY_OPTION,
  type ClaudeLaunch,
  CONVERSATION_CHANNEL,
  CONVERSATION_OPTION,
  claudeCommand,
  READINGS_CHANNEL,
  type StatusLineSetup,
  TRANSCRIPT_OPTION,
} from "./claude.ts";

/** How Claude Code is launched on this Host: its program, and its status line's folders. */
export interface ClaudeHost extends StatusLineSetup {
  /** The program a Claude Session runs (`InstanceConfig.claudeProgram`). */
  program: string;
}

const execFileAsync = promisify(execFile);

/** Every Session is a tmux session named `kb-<session id>` on the instance's socket. */
const PREFIX = "kb-";

/** The Session-scoped tmux user option that holds a Session's Bell; set means rung. */
const BELL_OPTION = "@kb-bell";
/** The tmux `wait-for` channel signalled whenever a Bell may have been raised or cleared. */
const BELL_CHANNEL = "kb-bell-changed";
/** How long a channel watch waits before trying again after tmux failed it unexpectedly. */
const WATCH_RETRY_MS = 1_000;

/** A Session whose shell is alive, with what tmux holds about it. */
export interface LiveSession {
  id: string;
  /**
   * The tmux id of the Session's one pane, such as `%3`, which an earlier k-bench's status
   * line wrapper named its readings after.
   */
  pane: string;
  bell: boolean;
  /**
   * For a Claude Session, the state Claude Code last reported, as the activity hooks wrote it
   * (`ACTIVITY_OPTION`): Idle until a hook has run (`activityOf`). Meaningless for a shell.
   */
  activity: SessionActivity;
  /**
   * When, in epoch seconds, the Session last printed anything or had its state written,
   * whichever is later (to tmux's one-second clock).
   */
  lastChange: number;
  /**
   * For a Claude Session, the conversation Claude Code last reported starting, as its hook
   * wrote it (`CONVERSATION_OPTION`): unchecked, and empty until the hook has run.
   */
  conversation: string;
  /**
   * For a Claude Session, the transcript file Claude Code reported with that conversation
   * (`TRANSCRIPT_OPTION`): unchecked, and empty when it reported none.
   */
  transcriptPath: string;
}

const ACTIVITIES: readonly SessionActivity[] = ["working", "waiting", "idle"];

/**
 * A Session's state from what the activity hooks wrote: Idle while it is empty, before any
 * hook has run, or when it isn't a state at all.
 */
function activityOf(written: string): SessionActivity {
  return ACTIVITIES.find((activity) => activity === written) ?? "idle";
}

/** The tmux format for a Session's state, as the activity hooks wrote it. */
const ACTIVITY_NOW = `#{${ACTIVITY_OPTION}}`;

/** A tmux format that is true while a Session's state is `activity`. */
function activityIs(activity: SessionActivity): string {
  return `#{==:${ACTIVITY_NOW},${activity}}`;
}

/**
 * The tmux target for the Session's one pane. The trailing colon names the Session's current
 * window: without it tmux 3.8 finds no window for a format and prints an empty value, without
 * failing.
 */
function paneOf(id: string): string {
  return `=${PREFIX}${id}:`;
}

/**
 * The `set-option` arguments that set the pane option `option` on `pane` to the tmux format
 * `format`, expanded as it is set.
 */
function setPaneOption(pane: string, option: string, format: string): string[] {
  return ["set-option", "-p", "-F", "-t", pane, option, format];
}

/**
 * The `set-option` arguments that make the state on `pane` `activity` while the tmux format
 * `test` is true, and leave it alone otherwise.
 */
function setActivityIf(pane: string, test: string, activity: SessionActivity): string[] {
  return setPaneOption(pane, ACTIVITY_OPTION, `#{?${test},${activity},${ACTIVITY_NOW}}`);
}

/** The owner's login shell. */
function ownerShell(): string {
  return userInfo().shell || "/bin/zsh";
}

/**
 * What a Session's pane runs: the owner's shell as a login shell, so their PATH and aliases
 * are present even though launchd provides a bare environment, started in `folder`.
 *
 * The `cd` is needed as well as `new-session -c`: tmux ignores `-c` once the tmux server's own
 * working directory has been deleted, and the shell then starts in that deleted folder. That
 * happens to every server an earlier install started, because upgrading deletes the old app
 * folder, which is the launchd working directory. The folder and shell are passed as
 * arguments, never spliced into the script, so no folder name can break or inject into it.
 * The `cd` runs in zsh with no startup files, not /bin/sh: macOS's /bin/sh is bash, which
 * prints a `getcwd` error when it starts in a deleted folder. A failed `cd` (the folder
 * vanished just now) still starts the shell, as tmux alone would have.
 */
function sessionCommand(folder: string): string[] {
  return [
    "/bin/zsh",
    "-f",
    "-c",
    'cd -- "$1"; exec "$2" -l',
    "zsh",
    folder,
    ownerShell(),
  ];
}

/** Binds a wheel key in a copy-mode table to scroll one line, as tmux's default does five. */
function scrollOneLine(table: string, key: string, command: string): string[] {
  return ["bind-key", "-T", table, key, "select-pane", "\\;", "send-keys", "-X", command];
}

/** Applied to the instance's tmux server whenever a Session is created (idempotent). */
function serverConfiguration(): string[][] {
  return [
    // The shell for any pane tmux starts without a command of its own (`sessionCommand`).
    ["set", "-g", "default-shell", ownerShell()],
    ["set", "-g", "default-terminal", "tmux-256color"],
    ["set", "-g", "status", "off"],
    ["set", "-g", "mouse", "on"],
    ["set", "-g", "set-clipboard", "on"],
    // Passes OSC 52 copies out to the browser terminal, and terminal hyperlinks (OSC 8), which
    // tmux otherwise strips, so the browser can open them as Links. `sync` wraps each full
    // redraw in synchronized output (DEC mode 2026), so the browser terminal draws it in one
    // frame and says when it has ended (`web/src/components/TerminalView.tsx`).
    ["set", "-g", "terminal-features[100]", "xterm*:clipboard:hyperlinks:sync"],
    ["set", "-g", "history-limit", "50000"],
    // One line of History per wheel report, so a phone's swipe can follow the finger line
    // by line. The web app sends several reports per desktop wheel step to keep that feel
    // (`web/src/wheelReports.ts`).
    ...["copy-mode", "copy-mode-vi"].flatMap((table) => [
      scrollOneLine(table, "WheelUpPane", "scroll-up"),
      scrollOneLine(table, "WheelDownPane", "scroll-down"),
    ]),
    // k-bench sizes each window itself (`TmuxDriver.resizeWindow`, ADR-0011).
    ["set", "-g", "window-size", "manual"],
    ["setw", "-g", "monitor-bell", "on"],
    ["set", "-g", "bell-action", "any"],
    // The Bell, and the one place that decides what viewing a Session means for it: a tmux
    // client attached to it, which is what a browser terminal is. It lives in tmux (ADR-0002),
    // so it survives a k-bench restart and is raised with no browser attached. tmux runs
    // these hooks in its own single thread, so no bell can slip between deciding and acting:
    // - a bell is recorded only while no client is attached to the Session that rang;
    // - a client attaching clears the Session's Bell, whenever it rang before.
    // Both signal the Bell channel, so the server can announce the change (`watchBells`).
    [
      "set-hook",
      "-g",
      "alert-bell",
      `if-shell -F "#{==:#{session_attached},0}" { set-option ${BELL_OPTION} 1 ; wait-for -S ${BELL_CHANNEL} }`,
    ],
    [
      "set-hook",
      "-g",
      "client-attached",
      `set-option -u ${BELL_OPTION} ; wait-for -S ${BELL_CHANNEL}`,
    ],
  ];
}

/** A terminal's size in character cells. */
export interface Size {
  cols: number;
  rows: number;
}

/** A tmux client attached to one Session under a pty: a bare handle with no state. */
export interface TmuxClient {
  /** Output bytes from the Session. */
  onData(listener: (data: Buffer) => void): void;
  /** The client exited: it detached, or the Session's shell ended. */
  onExit(listener: () => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  /** Signals the client (SIGHUP by default, which detaches it). The Session keeps running. */
  kill(signal?: NodeJS.Signals): void;
}

/** A running watch on the Bells or the conversations (`TmuxDriver.watchBells`). */
export interface ChannelWatch {
  /** Stops watching; resolves once nothing is left waiting on tmux. Idempotent. */
  stop(): Promise<void>;
}

/**
 * Hides every tmux command line behind Session-shaped operations. It holds no state about
 * Sessions: everything it knows about one it asks tmux (ADR-0002).
 */
export class TmuxDriver {
  private readonly socket: string;
  /** Channel watches, which a new tmux server must wake (see `watchBells`). */
  private readonly watches = new Set<ChannelWatcher>();

  /** How a Claude Session is launched on this Host; without it, only shells can start. */
  private readonly claude: ClaudeHost | undefined;

  constructor(socket: string, claude?: ClaudeHost) {
    this.socket = socket;
    this.claude = claude;
  }

  private env(): NodeJS.ProcessEnv {
    // A k-bench server started from inside a tmux pane must not think it is nested, and
    // one started by Claude Code (a Dev instance an agent runs) must not hand Claude Code's
    // own session variables, such as CLAUDE_CODE_DISABLE_ADVISOR_TOOL, to every Session.
    // The owner's own settings come back from their login shell, which each Session runs.
    const { TMUX: _tmux, TMUX_PANE: _pane, ...env } = process.env;
    for (const name of Object.keys(env)) {
      if (name === "CLAUDECODE" || name.startsWith("CLAUDE_")) delete env[name];
    }
    return env;
  }

  private baseArgs(): string[] {
    return ["-u", "-L", this.socket];
  }

  private async run(...commands: string[][]): Promise<string> {
    const args = [...this.baseArgs()];
    commands.forEach((command, index) => {
      if (index > 0) args.push(";");
      args.push(...command);
    });
    const { stdout } = await execFileAsync("tmux", args, { env: this.env() });
    return stdout;
  }

  /**
   * Starts the Session in `folder`, configuring the tmux server as needed: the owner's shell,
   * or, given `claude`, Claude Code.
   */
  async createSession(id: string, folder: string, claude?: ClaudeLaunch): Promise<void> {
    let command: string[];
    if (claude) {
      if (!this.claude) throw new Error("this TmuxDriver can't launch Claude Code");
      const { program, ...statusLine } = this.claude;
      command = claudeCommand({
        folder,
        shell: ownerShell(),
        program,
        sessionId: id,
        statusLine,
        launch: claude,
      });
    } else {
      command = sessionCommand(folder);
    }
    await this.run(...serverConfiguration(), [
      "new-session",
      "-d",
      "-s",
      PREFIX + id,
      "-c",
      folder,
      // Why, and why per Session: `tmux.ts` in `docs/internals/layout.md`.
      "-e",
      "FORCE_HYPERLINK=1",
      "--",
      ...command,
    ]);
    // This may have started the tmux server, which a channel watch idles without.
    for (const watch of this.watches) watch.serverStarted();
  }

  /**
   * Applies the configuration to a tmux server that is already running, such as one a
   * previous version of k-bench configured. Does nothing when no tmux server is running.
   */
  async configure(): Promise<void> {
    try {
      await this.run(...serverConfiguration());
    } catch (error) {
      if (!isNoServer(error)) throw error;
    }
  }

  /**
   * Calls `onChange` soon after any Session's Bell is raised or cleared (and now and then
   * when nothing changed), until stopped. Changes are missed only while no tmux server runs,
   * when there are no Bells to change.
   */
  watchBells(onChange: () => void): ChannelWatch {
    return this.watchChannel(BELL_CHANNEL, onChange);
  }

  /**
   * Calls `onChange` soon after Claude Code in any Claude Session reports starting a
   * conversation (and now and then when none did), until stopped; `listSessions` then has
   * it. Like the Bells, reports are missed only while no tmux server runs.
   */
  watchConversations(onChange: () => void): ChannelWatch {
    return this.watchChannel(CONVERSATION_CHANNEL, onChange);
  }

  /**
   * Calls `onChange` soon after Claude Code in any Claude Session reports a new state (and
   * now and then when none did), until stopped; `listSessions` then has it. Like the Bells,
   * reports are missed only while no tmux server runs.
   */
  watchActivity(onChange: () => void): ChannelWatch {
    return this.watchChannel(ACTIVITY_CHANNEL, onChange);
  }

  /**
   * Calls `onChange` soon after Claude Code in any Claude Session leaves a status line
   * reading (and now and then when none did), until stopped; `StatusLineReadings` then has it.
   * Like the Bells, signals are missed only while no tmux server runs; the reading itself
   * waits in its folder.
   */
  watchReadings(onChange: () => void): ChannelWatch {
    return this.watchChannel(READINGS_CHANNEL, onChange);
  }

  private watchChannel(channel: string, onChange: () => void): ChannelWatch {
    const watch = new ChannelWatcher(
      [...this.baseArgs(), "wait-for", channel],
      this.env(),
      {
        onChange,
        onStop: () => this.watches.delete(watch),
      },
    );
    this.watches.add(watch);
    watch.start();
    return watch;
  }

  async killSession(id: string): Promise<void> {
    try {
      await this.run(["kill-session", "-t", `=${PREFIX}${id}`]);
    } catch (error) {
      if (!isNoSuchSession(error)) throw error;
    }
  }

  /**
   * The Sessions whose shell is currently alive on this socket, with their Bells, states and
   * conversations. The state and conversation are pane options; a session's format reads them,
   * and its last output, from the session's one window and pane.
   */
  async listSessions(): Promise<LiveSession[]> {
    let stdout: string;
    try {
      stdout = await this.run([
        "list-sessions",
        "-F",
        // The transcript goes last: it is read as the rest of the line, as a path can hold a
        // tab. A conversation ID worth keeping can't.
        `#{session_name}\t#{pane_id}\t#{${BELL_OPTION}}\t#{${ACTIVITY_OPTION}}\t#{${ACTIVITY_AT_OPTION}}\t#{window_activity}\t#{${CONVERSATION_OPTION}}\t#{${TRANSCRIPT_OPTION}}`,
      ]);
    } catch (error) {
      if (isNoServer(error)) return [];
      throw error;
    }
    return stdout
      .split("\n")
      .filter((line) => line.startsWith(PREFIX))
      .map((line) => {
        const [
          name = "",
          pane = "",
          bell = "",
          activity = "",
          at = "",
          output = "",
          conversation = "",
          ...transcriptPath
        ] = line.split("\t");
        return {
          id: name.slice(PREFIX.length),
          pane,
          bell: bell !== "",
          activity: activityOf(activity),
          lastChange: Math.max(Number(at) || 0, Number(output) || 0),
          conversation,
          transcriptPath: transcriptPath.join("\t"),
        };
      });
  }

  /**
   * Makes a Waiting Claude Session Working, for a key the owner sent it, which is how they
   * answer or deny what it asked (see Waiting in the glossary). Any other state is left
   * alone. It is one tmux call, sent as the key arrives, so it reads the state the key
   * answered: a Waiting that a hook writes after it, for the next prompt, stays. It signals
   * the activity channel only when the Session was Waiting.
   */
  async endWaiting(id: string): Promise<void> {
    const pane = paneOf(id);
    const isWaiting = activityIs("waiting");
    await this.run(
      ["if-shell", "-F", "-t", pane, isWaiting, `wait-for -S ${ACTIVITY_CHANNEL}`],
      // Stamped before the state is written, while it still says Waiting.
      setPaneOption(
        pane,
        ACTIVITY_AT_OPTION,
        `#{?${isWaiting},${nowInSeconds()},#{${ACTIVITY_AT_OPTION}}}`,
      ),
      setActivityIf(pane, isWaiting, "working"),
    );
  }

  /**
   * Makes a Working Claude Session Idle if it has printed nothing, and had no state written,
   * since `quietSince` (epoch seconds), and returns the state it is in after. Any other state
   * is left alone. It is one tmux call, so a hook or the owner's key that writes the state
   * after it was last read is never overwritten. Returns undefined when the Session has gone.
   */
  async decayWorking(
    id: string,
    quietSince: number,
  ): Promise<SessionActivity | undefined> {
    const pane = paneOf(id);
    const quiet = [
      activityIs("working"),
      `#{e|<=:#{window_activity},${quietSince}}`,
      `#{e|<=:#{${ACTIVITY_AT_OPTION}},${quietSince}}`,
    ].reduce((all, test) => `#{&&:${all},${test}}`);
    try {
      const stdout = await this.run(setActivityIf(pane, quiet, "idle"), [
        "display-message",
        "-p",
        "-t",
        pane,
        ACTIVITY_NOW,
      ]);
      return activityOf(stdout.trim());
    } catch (error) {
      if (isNoSuchSession(error)) return undefined;
      throw error;
    }
  }

  /**
   * The size the Session's shell sees: that of its tmux pane's terminal. tmux resizes that
   * terminal some time after the window (at most once every 250ms per tmux pane), so the
   * window's size can be ahead of it. tmux names the terminal; `stty` reads its size.
   */
  async shellSize(id: string): Promise<Size> {
    const tmuxPaneTty = (
      await this.run(["display-message", "-p", "-t", paneOf(id), "#{pane_tty}"])
    ).trim();
    // `-f` is the macOS spelling (the Host is a Mac); it prints "<rows> <cols>".
    const { stdout } = await execFileAsync("stty", ["-f", tmuxPaneTty, "size"]);
    const [rows, cols] = stdout.trim().split(" ").map(Number);
    return { cols: cols ?? 0, rows: rows ?? 0 };
  }

  /**
   * Sets the Session's window to `size`. Windows are sized manually (ADR-0011), so this is the
   * only thing that changes it; a tmux client attaching, resizing or leaving never does.
   */
  async resizeWindow(id: string, size: Size): Promise<void> {
    await this.run([
      "resize-window",
      "-t",
      paneOf(id),
      "-x",
      String(size.cols),
      "-y",
      String(size.rows),
    ]);
  }

  /** Starts a tmux client attached to the Session under a pty; tmux redraws the full screen. */
  spawnClient(id: string, size: Size): TmuxClient {
    const client = pty.spawn(
      "tmux",
      [...this.baseArgs(), "attach-session", "-t", `=${PREFIX}${id}`],
      {
        name: "xterm-256color",
        cols: size.cols,
        rows: size.rows,
        env: this.env() as Record<string, string>,
        encoding: null,
      },
    );
    return {
      onData: (listener) => {
        client.onData((data) => listener(Buffer.from(data as unknown as Uint8Array)));
      },
      onExit: (listener) => {
        client.onExit(() => listener());
      },
      write: (data) => client.write(data),
      resize: (cols, rows) => client.resize(cols, rows),
      kill: (signal) => client.kill(signal),
    };
  }
}

/**
 * Waits on a channel with a `tmux wait-for` client, again and again. tmux keeps a
 * signal sent while nobody is waiting for the next wait, so none is lost between two waits.
 * With no tmux server to wait on, it idles until told one has started.
 */
class ChannelWatcher implements ChannelWatch {
  private readonly args: string[];
  private readonly env: NodeJS.ProcessEnv;
  private readonly onChange: () => void;
  private readonly onStop: () => void;
  private waiting: { exited: Promise<void>; kill(): void } | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  /** No tmux server was running at the last wait: nothing is waiting, until one starts. */
  private idle = false;
  /** Bumped whenever a tmux server may have started, so a wait that found none retries. */
  private serverGeneration = 0;
  private stopping: Promise<void> | undefined;

  constructor(
    args: string[],
    env: NodeJS.ProcessEnv,
    handlers: { onChange: () => void; onStop: () => void },
  ) {
    this.args = args;
    this.env = env;
    this.onChange = handlers.onChange;
    this.onStop = handlers.onStop;
  }

  serverStarted(): void {
    this.serverGeneration++;
    if (this.idle || this.retry) this.start();
  }

  start(): void {
    clearTimeout(this.retry);
    this.retry = undefined;
    this.idle = false;
    if (this.stopping || this.waiting) return;
    const generation = this.serverGeneration;
    const child = spawn("tmux", this.args, {
      env: this.env,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
    });
    // A failure to spawn is reported by its own event, then as an exit like any other.
    child.on("error", () => undefined);
    const exited = new Promise<void>((resolve) => {
      child.on("close", (code) => {
        this.waiting = undefined;
        resolve();
        this.waitEnded(code === 0, stderr, generation);
      });
    });
    this.waiting = { exited, kill: () => child.kill() };
  }

  private waitEnded(signalled: boolean, stderr: string, generation: number): void {
    if (this.stopping) return;
    if (signalled) {
      this.start();
      this.onChange();
      return;
    }
    // A tmux server started while this wait was looking for one.
    if (generation !== this.serverGeneration) {
      this.start();
      return;
    }
    if (isNoServerMessage(stderr)) {
      this.idle = true;
    } else {
      // tmux failed the wait some other way, such as its server being killed under it.
      this.retry = setTimeout(() => this.start(), WATCH_RETRY_MS);
      this.retry.unref();
    }
  }

  stop(): Promise<void> {
    this.stopping ??= (async () => {
      clearTimeout(this.retry);
      this.onStop();
      const waiting = this.waiting;
      waiting?.kill();
      await waiting?.exited;
    })();
    return this.stopping;
  }
}

/** The time now in epoch seconds, as tmux keeps it. */
export function nowInSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function stderrOf(error: unknown): string {
  return String((error as { stderr?: unknown }).stderr ?? "");
}

function isNoServer(error: unknown): boolean {
  return isNoServerMessage(stderrOf(error));
}

function isNoServerMessage(stderr: string): boolean {
  return (
    stderr.includes("no server running") ||
    stderr.includes("error connecting to") ||
    // The server was shutting down as the command reached it: its last Session had just
    // ended, which is no server at all a moment later.
    stderr.includes("server exited unexpectedly")
  );
}

function isNoSuchSession(error: unknown): boolean {
  return (
    isNoServer(error) ||
    stderrOf(error).includes("can't find") ||
    stderrOf(error).includes("no such session") ||
    // Said when the last Session of the tmux server ended an instant before: there is
    // nothing left to be the target.
    stderrOf(error).includes("no current target")
  );
}
