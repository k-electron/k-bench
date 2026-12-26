import {
  CLOSE_SESSION_ENDED,
  type ClientMessage,
  encodeClientMessage,
  type TerminalSize,
  terminalPath,
} from "../../src/shared/terminal-protocol.ts";

/**
 * The part of a WebSocket the terminal connection uses. The browser's `WebSocket` and the
 * `ws` package's both fit.
 */
export interface TerminalSocket {
  binaryType: string;
  readonly readyState: number;
  // biome-ignore lint/suspicious/noExplicitAny: both WebSocket classes type their events differently
  onopen: ((event: any) => void) | null;
  // biome-ignore lint/suspicious/noExplicitAny: both WebSocket classes type their events differently
  onmessage: ((event: any) => void) | null;
  // biome-ignore lint/suspicious/noExplicitAny: both WebSocket classes type their events differently
  onclose: ((event: any) => void) | null;
  send(data: string): void;
  close(): void;
}

// WebSocket's `readyState` values, spelled out so nothing here needs the browser's global.
const CONNECTING = 0;
const OPEN = 1;

const DEFAULT_RETRY_FIRST_MS = 500;
const DEFAULT_RETRY_MAX_MS = 5000;

/** Whether the owner can see the page, and what says it became visible. */
export interface PageVisibility {
  /** Whether the page is visible now. */
  isVisible(): boolean;
  /** Calls `listener` whenever the page becomes visible. Returns how to unsubscribe. */
  onVisible(listener: () => void): () => void;
}

export interface TerminalConnectionOptions {
  sessionId: string;
  /** The terminal's size now; the socket opens at it, and so does every reconnect. */
  size: TerminalSize;
  /** Opens the terminal WebSocket at `path` (from `terminalPath`; it claims the Session's window if the page is visible). Called again for every retry. */
  openSocket: (path: string) => TerminalSocket;
  /**
   * Subscribes `retry` to whatever says the network may be back (the page became visible,
   * the browser went online) and returns how to unsubscribe. Optional.
   */
  wake?: (retry: () => void) => () => void;
  /**
   * Whether the owner can see the page. Only a page they can see claims the Session's window:
   * every open, including each reconnect, claims if the page is visible at that moment, and
   * the page becoming visible while connected claims. Optional; without it the page counts as
   * visible.
   */
  visibility?: PageVisibility;
  /** The first retry's delay; each further one doubles it up to `retryMaxMs`. Defaults to 500. */
  retryFirstMs?: number;
  /** The longest retry delay. Defaults to 5000. */
  retryMaxMs?: number;
}

/** What a connection reports. */
export interface TerminalListener {
  /**
   * Output arrives as the bytes the Session's terminal shows. `replacesScreen` is true for
   * the first output of every attach (the first and each reconnect): tmux redraws
   * the whole screen on every attach, so a view replaces the screen it drew earlier with
   * the output that follows.
   */
  output(bytes: Uint8Array, replacesScreen: boolean): void;
  /**
   * True when the connection dropped and is retrying; false once it is back.
   */
  reconnecting(on: boolean): void;
  /** The Session was deleted or its shell exited: the connection will not retry. */
  ended(): void;
}

/**
 * The browser's connection to one Session's terminal, speaking
 * `src/shared/terminal-protocol.ts`: the counterpart of the server's `Attachments`, with no
 * React and no xterm.js.
 */
export interface TerminalConnection {
  /**
   * Sends what the terminal typed or answered. `automatic` marks input the terminal sent by
   * itself rather than for the owner. Kept until the socket opens if it is still opening;
   * dropped while a retry waits.
   */
  input(data: string, automatic?: boolean): void;
  /** The terminal changed size. Reconnects open at the newest size. */
  resize(cols: number, rows: number): void;
  /**
   * The owner looks at this terminal now, so the Session's window takes its size, if the page
   * is visible.
   */
  claim(): void;
  /** Calls the listener's handlers for what happens from now on. Returns how to stop. */
  subscribe(listener: Partial<TerminalListener>): () => void;
  /** Disconnects for good and stops reconnecting. */
  close(): void;
}

/**
 * Opens the terminal and keeps it connected for as long as its Session is shown. When the
 * socket drops it reconnects by itself with backoff, reporting `reconnecting` meanwhile, and
 * retries at once when `wake` fires unless a socket is already opening. It claims the
 * Session's window only for a visible page (see `visibility`). A close with
 * `CLOSE_SESSION_ENDED` reports `ended` and is never retried.
 */
export function createTerminalConnection(
  options: TerminalConnectionOptions,
): TerminalConnection {
  const {
    sessionId,
    openSocket,
    wake,
    visibility,
    retryFirstMs = DEFAULT_RETRY_FIRST_MS,
    retryMaxMs = DEFAULT_RETRY_MAX_MS,
  } = options;
  const listeners = new Set<Partial<TerminalListener>>();
  let size = options.size;
  let socket: TerminalSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let reconnecting = false;
  let closed = false;
  let ended = false;
  // Messages sent while the socket is still opening (a freshly opened Session) are kept, not
  // dropped, and sent once it opens.
  const queued: ClientMessage[] = [];
  const pageIsVisible = () => visibility?.isVisible() ?? true;

  const setReconnecting = (on: boolean) => {
    if (reconnecting === on) return;
    reconnecting = on;
    for (const listener of [...listeners]) listener.reconnecting?.(on);
  };

  const send = (message: ClientMessage) => {
    if (socket?.readyState === OPEN) socket.send(encodeClientMessage(message));
    else if (socket?.readyState === CONNECTING) queued.push(message);
  };

  const connect = () => {
    clearTimeout(retry);
    // The first output of this socket replaces whatever an earlier one drew.
    let first = true;
    const ws = openSocket(terminalPath(sessionId, size, pageIsVisible()));
    socket = ws;
    ws.binaryType = "arraybuffer";
    ws.onopen = () => {
      attempts = 0;
      setReconnecting(false);
      for (const message of queued.splice(0)) {
        // A claim never outlives the visibility it was made under: a page that is hidden
        // again by the time the socket opens must not take the window.
        if (message.type === "claim" && !pageIsVisible()) continue;
        ws.send(encodeClientMessage(message));
      }
    };
    ws.onmessage = (event) => {
      if (socket !== ws || !(event.data instanceof ArrayBuffer)) return;
      const bytes = new Uint8Array(event.data);
      const replacesScreen = first;
      first = false;
      for (const listener of [...listeners]) listener.output?.(bytes, replacesScreen);
    };
    ws.onclose = (event) => {
      if (closed || socket !== ws) return;
      // The Session was deleted or its shell exited: the state feed shows which.
      if (event.code === CLOSE_SESSION_ENDED) {
        ended = true;
        for (const listener of [...listeners]) listener.ended?.();
        return;
      }
      setReconnecting(true);
      const delay = Math.min(retryFirstMs * 2 ** attempts, retryMaxMs);
      attempts += 1;
      retry = setTimeout(connect, delay);
    };
  };

  // A phone that slept or regained its network should not wait out the backoff.
  const stopWaking = wake?.(() => {
    const waiting =
      socket && socket.readyState !== OPEN && socket.readyState !== CONNECTING;
    if (waiting && !closed && !ended && attempts > 0) connect();
  });

  // A page the owner turns back to takes the window, even when its connection never dropped.
  const stopWatchingVisibility = visibility?.onVisible(() => {
    if (!closed && !ended) send({ type: "claim" });
  });

  connect();

  return {
    input(data, automatic) {
      send(automatic ? { type: "input", data, automatic } : { type: "input", data });
    },
    resize(cols, rows) {
      size = { cols, rows };
      send({ type: "resize", cols, rows });
    },
    claim() {
      if (pageIsVisible()) send({ type: "claim" });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close() {
      closed = true;
      clearTimeout(retry);
      stopWaking?.();
      stopWatchingVisibility?.();
      listeners.clear();
      socket?.close();
    },
  };
}
