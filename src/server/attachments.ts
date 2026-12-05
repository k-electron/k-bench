import { endWaiting } from "./claude.ts";
import type { Size, TmuxClient, TmuxDriver } from "./tmux.ts";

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
   * but mouse reports is a key from the owner, which ends Waiting (`endWaiting`)
   * and claims the window (see `claim`).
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
  private stopping: Promise<void> | undefined;

  constructor(tmux: TmuxDriver, sessions: Sessions) {
    /**
     * Per Session, the terminal that holds its window: the last to claim it, if it is still
     * attached. A Session whose holder left has none, and its window keeps its size.
     */
    const holders = new Map<string, Terminal>();
    /** Per Session with window resizes under way, the last of them. They run in order. */
    const windowResizes = new Map<string, Promise<void>>();
    const sizeWindow = (sessionId: string) => {
      const resize = (windowResizes.get(sessionId) ?? Promise.resolve())
        .then(async () => {
          // The holder's size when this runs, so a run of resizes ends on the newest.
          const holder = holders.get(sessionId);
          if (holder) await tmux.resizeWindow(sessionId, holder.currentSize);
        })
        // A Session that went away has no window to size.
        .catch(() => {});
      windowResizes.set(sessionId, resize);
      void resize.then(() => {
        if (windowResizes.get(sessionId) === resize) windowResizes.delete(sessionId);
      });
    };
    /**
     * Per Session with an `endWaiting` under way, whether another key came meanwhile. A run
     * of keys asks tmux one at a time, and once more after the last, so no key is dropped.
     */
    const endingWaiting = new Map<string, boolean>();
    const answer = (sessionId: string) => {
      endingWaiting.set(sessionId, false);
      // A Session that went away has no state to end; its tmux client's exit reports it.
      void endWaiting(tmux, sessionId)
        .catch(() => {})
        .finally(() => {
          const again = endingWaiting.get(sessionId);
          endingWaiting.delete(sessionId);
          if (again) answer(sessionId);
        });
    };
    this.context = {
      tmux,
      sessions,
      holders,
      sizeWindow,
      ownerTyped: (sessionId) => {
        if (endingWaiting.has(sessionId)) endingWaiting.set(sessionId, true);
        else answer(sessionId);
      },
      forget: (terminal) => {
        this.terminals.delete(terminal);
        if (holders.get(terminal.sessionId) === terminal) {
          holders.delete(terminal.sessionId);
        }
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
  holders: Map<string, Terminal>;
  /** Resizes the Session's window to its holder's size, after any resize already under way. */
  sizeWindow(sessionId: string): void;
  /** The owner sent the Session a key, which ends Waiting. */
  ownerTyped(sessionId: string): void;
  /** Called once, when the terminal is gone. */
  forget(terminal: Terminal): void;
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
  private size: Size;
  /**
   * The Session's program has seen this terminal's size since the window was last sized for
   * it. Until then, what the owner types is held back (see `writeHeldBackUntilSized`).
   */
  private sizeReached = false;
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
      if (!automatic && !isOnlyMouseReports(data))
        this.context.ownerTyped(this.sessionId);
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
    if (this.context.holders.get(this.sessionId) === this) {
      this.sizeReached = false;
      this.context.sizeWindow(this.sessionId);
    }
  }

  claim(): void {
    // Even while looking up the Session, so that claims are ordered as they were made.
    if (this.phase === "looking-up" || this.phase === "attached") this.takeWindow();
  }

  /** Becomes the Session's holder, and sizes its window to this terminal. */
  private takeWindow(): void {
    const { holders, sizeWindow } = this.context;
    if (holders.get(this.sessionId) === this) return;
    holders.set(this.sessionId, this);
    this.sizeReached = false;
    sizeWindow(this.sessionId);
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
   * Typing claims the window. The window is resized on that claim, not before this key, and
   * the shell's terminal follows the window only some time later. So when a terminal that
   * doesn't hold the window starts typing, its first character goes in alone and the rest
   * waits until the shell sees that terminal's size, or half a second has gone by. The same
   * holds for a holder whose window was sized for it a moment ago and not yet reached the
   * shell, such as one that claimed as it attached or resized.
   */
  private async writeHeldBackUntilSized(data: string): Promise<void> {
    const { holders, tmux } = this.context;
    if (holders.get(this.sessionId) === this && this.sizeReached) {
      return this.write(data);
    }
    if (this.phase !== "attached") return;
    this.takeWindow();
    // Against this terminal's size now, not when the key arrived: a resize during the wait
    // changes the size the shell will get.
    const isThisSize = (a: Size) =>
      a.cols === this.size.cols && a.rows === this.size.rows;
    try {
      if (isThisSize(await tmux.shellSize(this.sessionId))) {
        this.sizeReached = true;
        return this.write(data);
      }
      // An escape sequence must not be cut, so it goes in whole.
      const head = data.startsWith("\x1b")
        ? data
        : String.fromCodePoint(data.codePointAt(0) ?? 0);
      this.write(head);
      for (let i = 0; i < 50 && this.phase === "attached"; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (isThisSize(await tmux.shellSize(this.sessionId))) break;
      }
      this.sizeReached = true;
      if (data.length > head.length) this.write(data.slice(head.length));
    } catch {
      // The Session went away while we were waiting; the tmux client's exit reports that.
      this.write(data);
    }
  }
}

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
