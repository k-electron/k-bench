import { sessionsByRole } from "../../src/shared/session-roles.ts";
import {
  decodeSnapshot,
  type RightPaneState,
  type State,
} from "../../src/shared/state-protocol.ts";

/**
 * The part of a WebSocket the state client uses. The browser's `WebSocket` and the `ws`
 * package's both fit.
 */
export interface EventsSocket {
  // biome-ignore lint/suspicious/noExplicitAny: both WebSocket classes type their events differently
  onopen: ((event: any) => void) | null;
  // biome-ignore lint/suspicious/noExplicitAny: both WebSocket classes type their events differently
  onmessage: ((event: any) => void) | null;
  // biome-ignore lint/suspicious/noExplicitAny: both WebSocket classes type their events differently
  onclose: ((event: any) => void) | null;
  close(): void;
}

export interface StateClientOptions {
  /** Opens the events WebSocket. Called again for every reconnect. */
  openSocket: () => EventsSocket;
  /** How long `whenShown` waits before giving up. Defaults to 5s. */
  showTimeoutMs?: number;
}

/**
 * A change the owner made, shown before the Host has it: how it alters the state, and the
 * request that saves it. See `StateClient.showChange`.
 */
export interface ShownChange {
  /** How the change alters the state. Called with the state the change lands on. */
  apply: (state: State) => State;
  /** The save, answering with the revision from which snapshots show the change. */
  save: Promise<Answer>;
}

/** What a change's request answered with: the revision from which snapshots show it. */
export interface Answer {
  revision: number;
}

/**
 * The state the server reports, kept current over the events WebSocket, a way to wait for
 * the effect of a change, and a way to show a change before the Host has it.
 */
export interface StateClient {
  /**
   * The newest snapshot with every change still on its way applied on top, oldest first, if
   * a snapshot has arrived.
   */
  readonly state: State | undefined;
  /** Calls `listener` with the current state if there is one, then with every change to it. */
  subscribe(listener: (state: State) => void): () => void;
  /**
   * Shows `change` at once, and keeps showing it over every snapshot until one has it: a
   * snapshot at the revision its save answered with or later, or any snapshot on a
   * connection opened after the save was answered. It also stops showing when the Host
   * refuses it or the request fails, in which case this rejects with the save's failure.
   * Otherwise resolves like `whenShown` once the save is answered: true once the change
   * shows, false if that timed out (the change keeps showing until a snapshot has it).
   */
  showChange(change: ShownChange): Promise<boolean>;
  /**
   * Resolves once state shows `change`: true, or false if it timed out first (or the client
   * was closed). Resolves true at once if the snapshot that shows it already arrived.
   */
  whenShown(change: Answer): Promise<boolean>;
  /**
   * Reconnects for a fresh snapshot, whose first message is the current truth. For a socket
   * that may be dead (the device slept).
   */
  resync(): void;
  /** Disconnects for good and stops reconnecting. */
  close(): void;
}

const INITIAL_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 10_000;
/**
 * How long a wait for a change to show lasts before the action finishes anyway, so a dialog
 * is never stuck while the events WebSocket is down. The change shows once it reconnects.
 */
const DEFAULT_SHOW_TIMEOUT_MS = 5_000;

/** An answer, and the events connection open when it came. */
interface Answered extends Answer {
  connection: number;
}

/**
 * Whether a snapshot at `revision`, on the connection numbered `current`, shows the change
 * `answered`. A connection opened after the answer reads state after it, too.
 */
function showsChange(answered: Answered, current: number, revision: number): boolean {
  return answered.connection < current || revision >= answered.revision;
}

/** A `whenShown` call waiting for a snapshot that shows its change. */
interface Waiter {
  answered: Answered;
  /** True when a snapshot showed the change, false when the wait timed out. */
  done: (shown: boolean) => void;
}

/** A change shown before the Host has it. */
interface Pending {
  apply: (state: State) => State;
  /** Set once the save is answered; until then the change stays shown. */
  answered?: Answered;
}

/**
 * Reorders the items `ids` names, in that order, among the places those items hold in
 * `items`. Whatever `ids` doesn't name keeps its place, and an id that `items` no longer
 * has is left out.
 */
function reorderNamed<T extends { id: string }>(items: T[], ids: readonly string[]): T[] {
  const wanted = new Set(ids);
  const ordered = ids.flatMap((id) => items.find((item) => item.id === id) ?? []);
  let next = 0;
  return items.map((item) => (wanted.has(item.id) ? (ordered[next++] as T) : item));
}

/** How reordering the Workspaces to `ids` alters the state. */
export function reorderingWorkspaces(ids: readonly string[]): ShownChange["apply"] {
  return (state) => ({ ...state, workspaces: reorderNamed(state.workspaces, ids) });
}

/**
 * How reordering a Workspace's Other Sessions to `ids` alters the state. Its Prime and
 * Worker stay first.
 */
export function reorderingSessions(
  workspaceId: string,
  ids: readonly string[],
): ShownChange["apply"] {
  return (state) => ({
    ...state,
    workspaces: state.workspaces.map((w) => {
      if (w.id !== workspaceId) return w;
      const { primeAndWorker, others } = sessionsByRole(w.sessions);
      return { ...w, sessions: [...primeAndWorker, ...reorderNamed(others, ids)] };
    }),
  });
}

/** How setting a Workspace's right Pane alters the state. */
export function settingRightPane(
  workspaceId: string,
  rightPane: RightPaneState,
): ShownChange["apply"] {
  return (state) => ({
    ...state,
    workspaces: state.workspaces.map((w) =>
      w.id === workspaceId ? { ...w, rightPane } : w,
    ),
  });
}

/**
 * Connects to the events WebSocket and keeps `state` current. Snapshots come in order on
 * the one socket, so the newest always wins, and they are never edited: a change shown
 * before the Host has it is laid over the newest snapshot each time `state` is read. A
 * change finishes showing when a snapshot at the revision its request answered with arrives
 * (see `StateFeed` on the server), or any snapshot on a connection opened since, which is
 * fresher still. The socket reconnects by itself with backoff.
 */
export function createStateClient(options: StateClientOptions): StateClient {
  const { openSocket, showTimeoutMs = DEFAULT_SHOW_TIMEOUT_MS } = options;
  const listeners = new Set<(state: State) => void>();
  const waiters = new Set<Waiter>();
  /** Changes shown before the Host has them, oldest first. */
  let pending: Pending[] = [];
  /** The newest snapshot, as it came. */
  let snapshot: State | undefined;
  /** `snapshot` with `pending` applied: what the client reports. */
  let state: State | undefined;
  let socket: EventsSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = INITIAL_BACKOFF_MS;
  let closed = false;
  /** Counts connections, so a waiter knows a later one's snapshots are fresh. */
  let connection = 0;
  /** The revision of the newest snapshot on the current connection, if one has come. */
  let latest: number | undefined;

  const notify = () => {
    if (!state) return;
    for (const listener of listeners) listener(state);
  };

  /** Recomputes `state` from the snapshot and the changes still shown, and tells listeners. */
  const refresh = () => {
    state = snapshot && pending.reduce((shown, p) => p.apply(shown), snapshot);
    notify();
  };

  /** Stops showing the changes whose snapshot has arrived. True if any stopped. */
  const dropShown = (current: number): boolean => {
    const remaining = pending.filter(
      ({ answered }) => !answered || !showsChange(answered, current, latest ?? -1),
    );
    const dropped = remaining.length < pending.length;
    pending = remaining;
    return dropped;
  };

  const detach = () => {
    clearTimeout(retry);
    if (!socket) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.close();
    socket = undefined;
  };

  const connect = () => {
    if (closed) return;
    detach();
    const current = ++connection;
    latest = undefined;
    const opened = openSocket();
    socket = opened;
    opened.onopen = () => {
      delay = INITIAL_BACKOFF_MS;
    };
    opened.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      const decoded = decodeSnapshot(event.data);
      if (!decoded) return;
      const { revision, ...fresh } = decoded;
      snapshot = fresh;
      latest = revision;
      dropShown(current);
      refresh();
      for (const waiter of [...waiters]) {
        if (showsChange(waiter.answered, current, revision)) waiter.done(true);
      }
    };
    opened.onclose = () => {
      // A restarted server numbers its revisions from 0 again.
      latest = undefined;
      retry = setTimeout(connect, delay);
      delay = Math.min(delay * 2, MAX_BACKOFF_MS);
    };
  };

  connect();

  const whenShown = ({ revision }: Answer): Promise<boolean> => {
    if (closed) return Promise.resolve(false);
    const answered = { revision, connection };
    // The snapshot may well arrive before the response that names its revision.
    if (showsChange(answered, connection, latest ?? -1)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => waiter.done(false), showTimeoutMs);
      const waiter: Waiter = {
        answered,
        done: (shown) => {
          clearTimeout(timer);
          waiters.delete(waiter);
          resolve(shown);
        },
      };
      waiters.add(waiter);
    });
  };

  return {
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      if (state) listener(state);
      return () => {
        listeners.delete(listener);
      };
    },
    whenShown,
    async showChange({ apply, save }) {
      // Nothing to show, but the save's failure still reaches the caller.
      if (closed) return save.then(() => false);
      const change: Pending = { apply };
      pending.push(change);
      refresh();
      let answer: Answer;
      try {
        answer = await save;
      } catch (failure) {
        // Refused or lost: the snapshot under it was never edited, so it just stops showing.
        pending = pending.filter((p) => p !== change);
        refresh();
        throw failure;
      }
      if (!pending.includes(change)) return whenShown(answer);
      change.answered = { ...answer, connection };
      if (dropShown(connection)) refresh();
      return whenShown(answer);
    },
    resync: connect,
    close() {
      closed = true;
      detach();
      listeners.clear();
      pending = [];
      for (const waiter of [...waiters]) waiter.done(false);
    },
  };
}
