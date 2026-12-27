import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import * as pty from "node-pty";
import type { PaneScreen } from "./claude-screen.ts";
import { SESSION_PREFIX } from "./config.ts";

const execFileAsync = promisify(execFile);

/** The Session-scoped tmux user option that holds a Session's Bell; set means rung. */
const BELL_OPTION = "@kb-bell";
/** The tmux `wait-for` channel signalled whenever a Bell may have been raised or cleared. */
const BELL_CHANNEL = "kb-bell-changed";
/** The most a command may print: a folder can hold a great many subfolders. */
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
/** How long a Session or a folder waits for the Helper's tmux server, as at login. */
const SERVER_WAIT_MS = 10_000;
/** How often it looks for one meanwhile. */
const SERVER_RETRY_MS = 200;
/** How long a channel watch waits before trying again after tmux failed it unexpectedly. */
const WATCH_RETRY_MS = 1_000;
/**
 * How often a channel watch calls back without a signal. Longer than any test waits, so a
 * test of a push can't pass by it.
 */
const WATCH_UNSIGNALLED_MS = 60_000;

/** A Session whose program is alive, with what tmux holds about it. */
export interface LiveSession {
  id: string;
  bell: boolean;
  /** When, in epoch seconds, the Session last printed anything (tmux's one-second clock). */
  lastOutput: number;
  /** The pane options the caller named (`listSessions`), by name: empty when unset. */
  options: Record<string, string>;
}

/**
 * Between the fields of a listed Session. More than a tab, which a pane option's value, such
 * as a path, can hold.
 */
const FIELD = "\t|kb|\t";

/**
 * A change to a pane option that is made only while the option has a given value
 * (`setPaneOptionIf`). Values go into a tmux format, so each is a plain word or number.
 */
export interface PaneOptionChange {
  option: string;
  /** The value `option` must have for the change to be made. */
  from: string;
  to: string;
  /**
   * Makes the change only if, besides, the Session has printed nothing since `time` (epoch
   * seconds) and the time in the option `stampedBy` is no later.
   */
  quietSince?: { time: number; stampedBy: string };
  /** Makes the change only if, besides, this other option has this value. */
  whileOther?: { option: string; value: string };
  /** Another option set with the change, and before it, such as the time it was made. */
  also?: { option: string; value: string };
  /** The `wait-for` channel signalled when the change is made. */
  signal?: string;
}

/**
 * The tmux target for the Session's one pane. The trailing colon names the Session's current
 * window: without it tmux 3.8 finds no window for a format and prints an empty value, without
 * failing.
 */
function paneOf(id: string): string {
  return `=${SESSION_PREFIX}${id}:`;
}

/**
 * The `set-option` arguments that make the pane option `option` on `pane` `value` while the
 * tmux format `test` is true, and leave it alone otherwise.
 */
function setPaneOptionWhile(
  pane: string,
  test: string,
  option: string,
  value: string,
): string[] {
  const format = `#{?${test},${value},#{${option}}}`;
  return ["set-option", "-p", "-F", "-t", pane, option, format];
}

/** The owner's login shell. */
export function ownerShell(): string {
  return userInfo().shell || "/bin/zsh";
}

/** Binds a wheel key in a copy-mode table to scroll one line, as tmux's default does five. */
function scrollOneLine(table: string, key: string, command: string): string[] {
  return ["bind-key", "-T", table, key, "select-pane", "\\;", "send-keys", "-X", command];
}

/** Applied to the instance's tmux server whenever a Session is created (idempotent). */
function serverConfiguration(): string[][] {
  return [
    // The shell for any pane tmux starts without a command of its own.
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

/** Only the Helper may start the tmux server, and none is running. */
export class NoTmuxServerError extends Error {
  constructor() {
    super(
      "The Helper that runs your Sessions isn't running. Run `k-bench status` on the Host.",
    );
  }
}

/** A running watch on a channel (`TmuxDriver.watchChannel`). */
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
  private readonly helperStartsTmux: boolean;
  /** Channel watches, which a new tmux server must wake (see `watchChannel`). */
  private readonly watches = new Set<ChannelWatcher>();

  /** With `helperStartsTmux`, no command starts a tmux server: the Helper does (ADR-0012). */
  constructor(socket: string, { helperStartsTmux }: { helperStartsTmux: boolean }) {
    this.socket = socket;
    this.helperStartsTmux = helperStartsTmux;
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
    // `-N`: never start a server.
    return ["-u", ...(this.helperStartsTmux ? ["-N"] : []), "-L", this.socket];
  }

  private run(...commands: string[][]): Promise<string> {
    return this.runWithInput("", commands);
  }

  /** Runs `commands` as one tmux call, whose standard input holds `input`. */
  private async runWithInput(input: string, commands: string[][]): Promise<string> {
    const args = [...this.baseArgs()];
    commands.forEach((command, index) => {
      if (index > 0) args.push(";");
      args.push(...command);
    });
    const running = execFileAsync("tmux", args, {
      env: this.env(),
      maxBuffer: MAX_OUTPUT_BYTES,
    });
    // tmux may have failed, and gone, before reading it, which its exit reports.
    running.child.stdin?.on("error", () => undefined);
    running.child.stdin?.end(input);
    return (await running).stdout;
  }

  /** Runs `commands`, waiting a while for the Helper's tmux server when there is none yet. */
  private async runOnceServerIsUp(...commands: string[][]): Promise<string> {
    const deadline = Date.now() + SERVER_WAIT_MS;
    for (;;) {
      try {
        return await this.run(...commands);
      } catch (error) {
        if (!this.helperStartsTmux || !isNoServer(error)) throw error;
        if (Date.now() >= deadline) throw new NoTmuxServerError();
        await sleep(SERVER_RETRY_MS);
      }
    }
  }

  /**
   * Runs `script` with `/bin/sh` as a child of the tmux server, and returns what it printed.
   * macOS gives it the folder access Sessions have, which this server lacks (ADR-0012).
   */
  async runShell(script: string): Promise<string> {
    // tmux expands formats in what it is given, with no way to escape every `#`, so the
    // script goes as octal, which holds none.
    const octal = [...Buffer.from(script)]
      .map((byte) => `\\${byte.toString(8).padStart(3, "0")}`)
      .join("");
    return this.runOnceServerIsUp(["run-shell", `eval "$(printf '${octal}')"`]);
  }

  /**
   * Starts the Session in `folder` running `command`, an argument list, configuring the tmux
   * server as needed.
   */
  async createSession(
    id: string,
    folder: string,
    command: readonly string[],
  ): Promise<void> {
    await this.runOnceServerIsUp(...serverConfiguration(), [
      "new-session",
      "-d",
      "-s",
      SESSION_PREFIX + id,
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
   * Calls `onChange` soon after anything signals the `wait-for` channel `channel`, and every
   * minute while a tmux server runs whether or not anything did, until stopped. So a caller
   * that missed a signal, or failed to act on one, catches up. With no tmux server it calls
   * nothing.
   */
  watchChannel(channel: string, onChange: () => void): ChannelWatch {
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
      await this.run(["kill-session", "-t", `=${SESSION_PREFIX}${id}`]);
    } catch (error) {
      if (!isNoSuchSession(error)) throw error;
    }
  }

  /**
   * The Sessions whose program is currently alive on this socket, with their Bells and the
   * pane options `options` names. A session's format reads those, and its last output, from
   * the session's one window and pane.
   */
  async listSessions(options: readonly string[] = []): Promise<LiveSession[]> {
    let stdout: string;
    try {
      stdout = await this.run([
        "list-sessions",
        "-F",
        [
          "#{session_name}",
          `#{${BELL_OPTION}}`,
          "#{window_activity}",
          ...options.map((option) => `#{${option}}`),
        ].join(FIELD),
      ]);
    } catch (error) {
      if (isNoServer(error)) return [];
      throw error;
    }
    return stdout
      .split("\n")
      .filter((line) => line.startsWith(SESSION_PREFIX))
      .map((line) => {
        const [name = "", bell = "", output = "", ...values] = line.split(FIELD);
        return {
          id: name.slice(SESSION_PREFIX.length),
          bell: bell !== "",
          lastOutput: Number(output) || 0,
          options: Object.fromEntries(
            options.map((option, index) => [option, values[index] ?? ""]),
          ),
        };
      });
  }

  /**
   * Makes `change` to a pane option of the Session if the option still has the value it
   * changes from, and returns the value it has after, or undefined when the Session has gone.
   * It is one tmux call, so whatever else writes the option is never overwritten by a change
   * decided on a value read earlier.
   */
  async setPaneOptionIf(
    id: string,
    change: PaneOptionChange,
  ): Promise<string | undefined> {
    const { option, from, to, quietSince, whileOther, also, signal } = change;
    const pane = paneOf(id);
    const now = `#{${option}}`;
    const test = [
      `#{==:${now},${from}}`,
      ...(quietSince
        ? [
            `#{e|<=:#{window_activity},${quietSince.time}}`,
            `#{e|<=:#{${quietSince.stampedBy}},${quietSince.time}}`,
          ]
        : []),
      ...(whileOther ? [`#{==:#{${whileOther.option}},${whileOther.value}}`] : []),
    ].reduce((all, next) => `#{&&:${all},${next}}`);
    // In this order: the signal and the other option are decided while `option` still has the
    // value it changes from.
    const commands = [
      ...(signal ? [["if-shell", "-F", "-t", pane, test, `wait-for -S ${signal}`]] : []),
      ...(also ? [setPaneOptionWhile(pane, test, also.option, also.value)] : []),
      setPaneOptionWhile(pane, test, option, to),
      ["display-message", "-p", "-t", pane, now],
    ];
    try {
      return (await this.run(...commands)).trim();
    } catch (error) {
      if (isNoSuchSession(error)) return undefined;
      throw error;
    }
  }

  /** The value of a pane option of the Session, or undefined when the Session has gone. */
  async paneOption(id: string, option: string): Promise<string | undefined> {
    try {
      const format = `#{${option}}`;
      return (await this.run(["display-message", "-p", "-t", paneOf(id), format])).trim();
    } catch (error) {
      if (isNoSuchSession(error)) return undefined;
      throw error;
    }
  }

  /**
   * What the Session's program shows, whatever History a client is scrolled to, and the
   * values of its pane options `options`; undefined when the Session isn't running.
   */
  async screen(
    id: string,
    options: readonly string[] = [],
  ): Promise<(PaneScreen & { options: Record<string, string> }) | undefined> {
    const pane = paneOf(id);
    const facts = ["cursor_flag", "cursor_y", ...options];
    const format = facts.map((name) => `#{${name}}`).join(FIELD);
    let stdout: string;
    try {
      stdout = await this.run(
        ["display-message", "-p", "-t", pane, format],
        ["capture-pane", "-p", "-e", "-t", pane],
      );
    } catch (error) {
      if (isNoSuchSession(error)) return undefined;
      throw error;
    }
    const [first = "", ...rows] = stdout.split("\n");
    const [shown, row, ...values] = first.split(FIELD);
    return {
      rows,
      cursor: shown === "1" ? { row: Number(row) } : null,
      options: Object.fromEntries(
        options.map((option, index) => [option, values[index] ?? ""]),
      ),
    };
  }

  /**
   * Sends `input` to the Session's program byte for byte, as if typed at its terminal, first
   * leaving any History it is scrolled to, which would take the keys itself.
   */
  async type(id: string, input: string): Promise<void> {
    const pane = paneOf(id);
    const buffer = `kb-${randomUUID()}`;
    await this.runWithInput(input, [
      ["copy-mode", "-q", "-t", pane],
      ["load-buffer", "-b", buffer, "-"],
      // `-r` keeps newlines and `-S` control characters; `-d` deletes the buffer after.
      ["paste-buffer", "-d", "-r", "-S", "-b", buffer, "-t", pane],
    ]);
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
      [...this.baseArgs(), "attach-session", "-t", `=${SESSION_PREFIX}${id}`],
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
 * With no tmux server to wait on, it idles until told one has started. While it waits, it
 * also calls back now and then without a signal.
 */
class ChannelWatcher implements ChannelWatch {
  private readonly args: string[];
  private readonly env: NodeJS.ProcessEnv;
  private readonly onChange: () => void;
  private readonly onStop: () => void;
  private waiting: { exited: Promise<void>; kill(): void } | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private readonly unsignalled: ReturnType<typeof setInterval>;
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
    this.unsignalled = setInterval(() => {
      // Only while a wait is on: with no tmux server there is nothing to catch up on.
      if (this.waiting && !this.stopping) this.onChange();
    }, WATCH_UNSIGNALLED_MS);
    this.unsignalled.unref();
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
      clearInterval(this.unsignalled);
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

/** Whether a tmux command failed because its Session, or the whole tmux server, is gone. */
export function isNoSuchSession(error: unknown): boolean {
  return (
    isNoServer(error) ||
    stderrOf(error).includes("can't find") ||
    stderrOf(error).includes("no such session") ||
    // Said when the last Session of the tmux server ended an instant before: there is
    // nothing left to be the target.
    stderrOf(error).includes("no current target")
  );
}
