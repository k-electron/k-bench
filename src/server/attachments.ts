import { isNoSuchSession, type Size, type TmuxClient, type TmuxDriver } from "./tmux.ts";

/**
 * Why a terminal ended, told to its viewer:
 * - `session-ended`: the Session is unknown or Stopped, its shell exited, or it was deleted;
 * - `failed`: the tmux client could not be started;
 * - `server-stopping`: the server is stopping. The Session keeps running.
 */
export type EndReason = "session-ended" | "failed" | "server-stopping";

/** The browser side of one terminal, which the module shows output to. */
export interface Viewer {
  /** Output from the Session, in order. Only called while the tmux client is attached. */
  show(output: Buffer): void;
  /** Called at most once and last, and never after the viewer detached. */
  end(reason: EndReason): void;
}

/** One viewer's terminal on one Session. Every method is safe to call at any time. */
export interface Attachment {
  /**
   * Sends input to the Session's shell, in order. Input sent before the tmux client is
   * attached waits for it. After detach or the end it does nothing.
   * `automatic` input is what the viewer's terminal sent by itself (answers to tmux's
   * queries), not what the owner typed, so it never takes the window's size. Anything else
   * is the owner's, which claims the window (see `claim`) and, mouse reports aside, answers
   * the Session (`OwnerInput`).
   */
  input(data: string, options?: { automatic?: boolean }): void;
  /**
   * The viewer's size. Anything but whole numbers from 1 to 999 is ignored, so a caller can
   * pass on what a client sent without checking it. It always resizes the viewer's own tmux
   * client, and resizes the Session's window only while this terminal holds it.
   */
  resize(cols: number, rows: number): void;
  /**
   * The Session's window takes this terminal's size, and follows its resizes from then on,
   * until another terminal claims it. The window keeps its size when the holder detaches.
   */
  claim(): void;
  /** The viewer left: its tmux client goes away and the Session keeps running. Idempotent. */
  detach(): void;
}

/** What attaching needs from the Sessions. `Service` provides it. */
export interface Sessions {
  /** Whether there is a shell to attach to: a known Session that is running. */
  hasRunningShell(sessionId: string): Promise<boolean>;
}

/** Who hears what the owner sends a Session. `ClaudeSessionStates` provides it. */
export interface OwnerInput {
  /** Input a terminal sent the Session, `automatic` when it sent it by itself. */
  ownerSent(sessionId: string, data: string, options: { automatic: boolean }): void;
}

/** A terminal dimension a pty can take: a whole number from 1 to 999. */
function isDimension(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) > 0 && (value as number) < 1000;
}

const DEFAULT_SIZE: Size = { cols: 80, rows: 24 };

/** How long a stop waits for detached tmux clients to exit before killing them outright. */
const CLIENT_EXIT_TIMEOUT_MS = 3_000;
/** How long a stop then waits for killed tmux clients to exit before giving up on them. */
const CLIENT_KILL_TIMEOUT_MS = 1_000;

/**
 * Where a terminal is in its life, and the one record of whether its tmux client is alive:
 * - `looking-up`: the Session is being looked up and no tmux client exists yet;
 * - `attached`: the tmux client is running and relays input and output;
 * - `detaching`: the tmux client was told to go and has not exited yet;
 * - `gone`: no tmux client is running, and none will be started.
 * A terminal only moves forward through these.
 */
type Phase = "looking-up" | "attached" | "detaching" | "gone";

/**
 * Every browser terminal's life, from open to drained: looking up the Session, starting a
 * tmux client for it, relaying input and output, sizing the window to the terminal that
 * holds it (ADR-0011), and detaching. `stop` drains them all.
 */
export class Attachments {
  private readonly context: TerminalContext;
  /** Every terminal that is not yet gone. */
  private readonly terminals = new Set<Terminal>();
  /** Per Session, its window, for as long as a terminal on it is not gone or a resize runs. */
  private readonly windows = new Map<string, SessionWindow>();
  private stopping: Promise<void> | undefined;

  constructor(tmux: TmuxDriver, sessions: Sessions, ownerInput: OwnerInput) {
    this.context = {
      tmux,
      sessions,
      ownerInput,
      windowOf: (sessionId) => {
        let window = this.windows.get(sessionId);
        if (!window) {
          const created = new SessionWindow(tmux, sessionId, () => {
            if (this.windows.get(sessionId) === created) this.windows.delete(sessionId);
          });
          window = created;
          this.windows.set(sessionId, created);
        }
        return window;
      },
      forget: (terminal) => {
        this.terminals.delete(terminal);
      },
    };
  }

  /**
   * Opens a terminal on the Session for `viewer`, with the viewer's size (80 columns or 24
   * rows in place of a dimension that is not a whole number from 1 to 999). Returns at once;
   * the Session is looked up and attached in the background. With `claim`, the terminal
   * claims the Session's window at once.
   * If there is nothing to attach to, or the server is stopping, the viewer is ended.
   */
  attach(
    sessionId: string,
    size: Size,
    viewer: Viewer,
    { claim = false }: { claim?: boolean } = {},
  ): Attachment {
    const terminal = new Terminal(this.context, sessionId, size, viewer);
    if (this.stopping) {
      terminal.end("server-stopping");
    } else {
      this.terminals.add(terminal);
      if (claim) terminal.claim();
      void terminal.open();
    }
    return terminal;
  }

  /**
   * Ends every terminal; their tmux clients detach and the Sessions keep running. From the
   * first call on, `attach` ends its viewer at once. Resolves once no tmux client this module
   * started is running or will start, so tmux can then be killed without a client racing it
   * (a tmux client that connects after that can start a fresh tmux server). Idempotent.
   */
  stop(): Promise<void> {
    // Assigned before any terminal is ended, so a viewer that reattaches from its `end` is
    // already refused.
    this.stopping ??= Promise.resolve().then(() => this.drain());
    return this.stopping;
  }

  private async drain(): Promise<void> {
    const draining = [...this.terminals];
    for (const terminal of draining) terminal.end("server-stopping");
    const gone = Promise.allSettled(draining.map((terminal) => terminal.gone));
    if (await settlesWithin(gone, CLIENT_EXIT_TIMEOUT_MS)) return;
    for (const terminal of draining) terminal.kill();
    await settlesWithin(gone, CLIENT_KILL_TIMEOUT_MS);
  }
}

/** What every terminal shares with the module that holds it. */
interface TerminalContext {
  tmux: TmuxDriver;
  sessions: Sessions;
  ownerInput: OwnerInput;
  /** The Session's window, the same object for every terminal on the Session. */
  windowOf(sessionId: string): SessionWindow;
  /** Called once, when the terminal is gone. */
  forget(terminal: Terminal): void;
}

/**
 * A Session's window, ADR-0011's rules in one place. It owns:
 * - which terminal holds the window: the last to claim it, if it is still attached. A Session
 *   whose holder left has none, and its window keeps its size;
 * - the queue of tmux window resizes, run in order, each to the holder's size when it runs;
 * - whether the shell has reached the holder's size: cleared whenever the holder changes or
 *   the holder resizes, and only the holder's size counts;
 * - whether the last resize failed, so that the holder's next claim or typing tries again;
 * - the wait that holds typing back until the shell has the holder's size (`holdTypingBack`).
 */
class SessionWindow {
  private holder: Terminal | undefined;
  private shellReached = false;
  /** A resize failed, and none has been queued or has worked since. */
  private resizeFailed = false;
  /** The last of the window resizes under way. They run in order. */
  private lastResize: Promise<void> | undefined;
  /** The terminals on the Session that are not gone. */
  private members = 0;

  private readonly tmux: TmuxDriver;
  private readonly sessionId: string;
  /** Called when no terminal is on the window and no resize is under way. */
  private readonly retire: () => void;

  constructor(tmux: TmuxDriver, sessionId: string, retire: () => void) {
    this.tmux = tmux;
    this.sessionId = sessionId;
    this.retire = retire;
  }

  join(): void {
    this.members++;
  }

  /** A terminal is gone: if it held the window, it lets go, and the window keeps its size. */
  leave(terminal: Terminal): void {
    if (this.holder === terminal) this.holder = undefined;
    this.members--;
    this.retireIfIdle();
  }

  /**
   * Makes `terminal` the holder, and sizes the window to it. If it already is, only a resize
   * that failed is tried again, and typing is not held back for it anew.
   */
  claim(terminal: Terminal): void {
    if (this.holder === terminal) {
      this.retryFailedResize();
      return;
    }
    this.holder = terminal;
    this.shellReached = false;
    this.sizeWindow();
  }

  /** The window follows the holder's resizes. Nothing if `terminal` is not the holder. */
  resized(terminal: Terminal): void {
    if (this.holder !== terminal) return;
    this.shellReached = false;
    this.sizeWindow();
  }

  /**
   * Typing claims the window. The window is resized on that claim, not before this key, and
   * the shell's terminal follows the window only some time later. So when a terminal that
   * doesn't hold the window starts typing, its first character goes in alone and the rest
   * waits until the shell sees that terminal's size, or half a second has gone by. The same
   * holds for a holder whose window was sized for it a moment ago and not yet reached the
   * shell, such as one that claimed as it attached or resized.
   *
   * A holder whose resize failed has it tried again as it types. Once it has been held back
   * for that size, it is not held back again while the resize is retried.
   *
   * Calls `write` with each part of `data` once it may go in, and returns when all has. The
   * first character, or a whole escape sequence, goes in at once unless `terminal` already
   * holds the window at a size the shell has. `attached` says whether to go on waiting.
   */
  async holdTypingBack(
    terminal: Terminal,
    data: string,
    write: (part: string) => void,
    attached: () => boolean,
  ): Promise<void> {
    if (this.holder === terminal && this.shellReached) {
      this.retryFailedResize();
      return write(data);
    }
    if (!attached()) return;
    this.claim(terminal);
    try {
      if (await this.shellHasSizeOf(terminal)) {
        this.markReached(terminal);
        return write(data);
      }
      // An escape sequence must not be cut, so it goes in whole.
      const head = data.startsWith("\x1b")
        ? data
        : String.fromCodePoint(data.codePointAt(0) ?? 0);
      write(head);
      for (let i = 0; i < 50 && attached(); i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (await this.shellHasSizeOf(terminal)) break;
      }
      this.markReached(terminal);
      if (data.length > head.length) write(data.slice(head.length));
    } catch {
      // The Session went away while we were waiting; the tmux client's exit reports that.
      write(data);
    }
  }

  /**
   * Whether the shell has `terminal`'s size now, not when the key arrived: a resize during
   * the wait changes the size the shell will get.
   */
  private async shellHasSizeOf(terminal: Terminal): Promise<boolean> {
    const size = await this.tmux.shellSize(this.sessionId);
    const { cols, rows } = terminal.currentSize;
    return size.cols === cols && size.rows === rows;
  }

  private markReached(terminal: Terminal): void {
    if (this.holder === terminal) this.shellReached = true;
  }

  private retryFailedResize(): void {
    if (this.resizeFailed) this.sizeWindow();
  }

  private sizeWindow(): void {
    // Cleared as the resize is queued, so keys typed while it runs don't queue more.
    this.resizeFailed = false;
    const resize = (this.lastResize ?? Promise.resolve())
      .then(async () => {
        // The holder's size when this runs, so a run of resizes ends on the newest.
        if (this.holder) {
          await this.tmux.resizeWindow(this.sessionId, this.holder.currentSize);
          // An earlier resize in the queue may have failed after this one was queued.
          this.resizeFailed = false;
        }
      })
      .catch((error) => {
        this.resizeFailed = true;
        // A Session that went away has no window to size.
        if (!isNoSuchSession(error)) {
          console.error(`could not size the window of Session ${this.sessionId}`, error);
        }
      });
    this.lastResize = resize;
    void resize.then(() => {
      if (this.lastResize === resize) this.lastResize = undefined;
      this.retireIfIdle();
    });
  }

  private retireIfIdle(): void {
    if (this.members === 0 && !this.lastResize) this.retire();
  }
}

class Terminal implements Attachment {
  readonly sessionId: string;
  /** Settles when the terminal is gone. */
  readonly gone: Promise<void>;
  private readonly context: TerminalContext;
  private readonly viewer: Viewer;
  private phase: Phase = "looking-up";
  /** The viewer has been told the terminal ended, or has left: it is told nothing more. */
  private viewerDone = false;
  private readonly window: SessionWindow;
  private size: Size;
  private client: TmuxClient | undefined;
  /** Input sent before the tmux client was attached, in order. */
  private pendingInput: Array<{ data: string; automatic: boolean }> = [];
  /** Writes run one at a time, so waiting for tmux to resize never reorders input. */
  private writes: Promise<void> = Promise.resolve();
  private markGone!: () => void;

  constructor(context: TerminalContext, sessionId: string, size: Size, viewer: Viewer) {
    this.context = context;
    this.sessionId = sessionId;
    this.viewer = viewer;
    this.window = context.windowOf(sessionId);
    this.window.join();
    this.size = {
      cols: isDimension(size.cols) ? size.cols : DEFAULT_SIZE.cols,
      rows: isDimension(size.rows) ? size.rows : DEFAULT_SIZE.rows,
    };
    this.gone = new Promise((resolve) => {
      this.markGone = resolve;
    });
  }

  /** The terminal's size now. */
  get currentSize(): Size {
    return this.size;
  }

  async open(): Promise<void> {
    let running: boolean;
    try {
      running = await this.context.sessions.hasRunningShell(this.sessionId);
    } catch (error) {
      if (this.phase !== "looking-up") return;
      console.error(`terminal for Session ${this.sessionId} failed to look it up`, error);
      return this.end("failed");
    }
    // The viewer left, or the module is stopping, while the Session was being looked up:
    // a tmux client started now would outlive them.
    if (this.phase !== "looking-up") return;
    if (!running) return this.end("session-ended");
    try {
      this.client = this.context.tmux.spawnClient(this.sessionId, this.size);
    } catch (error) {
      console.error(`terminal for Session ${this.sessionId} failed to attach`, error);
      return this.end("failed");
    }
    this.phase = "attached";
    this.client.onData((data) => {
      if (this.phase === "attached") this.viewer.show(data);
    });
    // The shell ended, or the Session was deleted (which kills its shell), or it detached.
    this.client.onExit(() => {
      if (this.phase === "attached") this.end("session-ended");
      this.becomeGone();
    });
    for (const { data, automatic } of this.pendingInput.splice(0)) {
      this.input(data, { automatic });
    }
  }

  input(data: string, { automatic = false }: { automatic?: boolean } = {}): void {
    if (data === "") return;
    if (this.phase === "looking-up") this.pendingInput.push({ data, automatic });
    else if (this.phase === "attached") {
      this.context.ownerInput.ownerSent(this.sessionId, data, { automatic });
      const write = automatic
        ? () => this.write(data)
        : () => this.writeHeldBackUntilSized(data);
      // Nothing in a write throws; the catch keeps one that did from stopping all the rest.
      this.writes = this.writes.then(write).catch(() => {});
    }
  }

  resize(cols: number, rows: number): void {
    if (!isDimension(cols) || !isDimension(rows)) return;
    this.size = { cols, rows };
    if (this.phase === "attached") {
      this.ignoringExitedPty((client) => client.resize(cols, rows));
    }
    this.window.resized(this);
  }

  claim(): void {
    // Even while looking up the Session, so that claims are ordered as they were made.
    if (this.phase === "looking-up" || this.phase === "attached") this.window.claim(this);
  }

  detach(): void {
    this.viewerDone = true;
    this.leave();
  }

  /** Lets go of the tmux client, and tells the viewer why the terminal ended (once). */
  end(reason: EndReason): void {
    // Let go first, so a viewer that throws cannot keep a tmux client running.
    this.leave();
    if (this.viewerDone) return;
    this.viewerDone = true;
    try {
      this.viewer.end(reason);
    } catch (error) {
      console.error(
        `terminal for Session ${this.sessionId} failed to end its viewer`,
        error,
      );
    }
  }

  /** Kills a tmux client that would not detach. */
  kill(): void {
    if (this.phase === "detaching") this.ignoringExitedPty((c) => c.kill("SIGKILL"));
  }

  private leave(): void {
    if (this.phase === "looking-up") this.becomeGone();
    else if (this.phase === "attached") {
      this.phase = "detaching";
      this.ignoringExitedPty((client) => client.kill());
    }
  }

  private becomeGone(): void {
    if (this.phase === "gone") return;
    this.phase = "gone";
    this.pendingInput = [];
    this.window.leave(this);
    this.context.forget(this);
    this.markGone();
  }

  /** Writes to the tmux client only while it is attached; a gone pty must not be written. */
  private write(data: string): void {
    if (this.phase === "attached") this.ignoringExitedPty((client) => client.write(data));
  }

  /**
   * The pty can close a moment before its exit is reported, and then refuses writes, resizes
   * and signals. That is not an error: the exit, already on its way, ends the terminal.
   */
  private ignoringExitedPty(use: (client: TmuxClient) => void): void {
    if (!this.client) return;
    try {
      use(this.client);
    } catch {
      // The tmux client is exiting.
    }
  }

  /**
   * The owner's typing, held back by the window (ADR-0011) until the shell has this terminal's
   * size. Only the order of the input is the terminal's: the window sees one write at a time.
   */
  private writeHeldBackUntilSized(data: string): Promise<void> {
    return this.window.holdTypingBack(
      this,
      data,
      (part) => this.write(part),
      () => this.phase === "attached",
    );
  }
}

/** Whether `promise` settles within `ms`. */
async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([promise.then(() => true), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}
