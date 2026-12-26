import { useCallback, useEffect, useReducer, useRef } from "react";
import {
  type ChatChange,
  type ChatInput,
  type ChatMessage,
  type ChatPage,
  type ChatTurn,
  decodeChatMessage,
  openChatPath,
  type QueuedMessage,
} from "../../src/shared/chat-protocol.ts";
import { CLOSE_SESSION_ENDED } from "../../src/shared/terminal-protocol.ts";
import { api } from "./api";

/** A turn with a key that stays its own as turns are added before and after it. */
export interface KeyedTurn extends ChatTurn {
  key: string;
}

/** A Session's Chat as this page holds it. */
export interface ChatView {
  /** `ok` once there are turns to show (possibly none), or why there are none. */
  status: "loading" | ChatPage["status"];
  /** The turns fetched before the live ones, oldest first. */
  earlier: KeyedTurn[];
  /** The turns the server keeps up to date. */
  live: KeyedTurn[];
  /** Where the live turns start, to open the Chat there again. */
  start: string | undefined;
  /** The cursor for the page before the turns, null when they reach the conversation's start. */
  before: string | null;
  /** The server couldn't be asked for the page before, the last time it was. */
  earlierFailed: boolean;
  /** The messages Claude Code holds until it can take them. */
  queued: QueuedMessage[];
  /** Whether the Session takes a message; undefined until the server has said. */
  input: ChatInput | undefined;
  /** Whether the server can be reached now. */
  connected: boolean;
  /** Whether it couldn't be, or no longer, the last time it was tried. */
  lost: boolean;
  /** How many times the conversation was replaced by another, such as after `/clear`. */
  conversation: number;
}

const NOTHING: ChatView = {
  status: "loading",
  earlier: [],
  live: [],
  start: undefined,
  before: null,
  earlierFailed: false,
  queued: [],
  input: undefined,
  connected: false,
  lost: false,
  conversation: 0,
};

type Action =
  | ChatMessage
  | { type: "connected"; on: boolean }
  /** The page before the cursor `before`; undefined when the server couldn't be asked. */
  | { type: "earlier"; before: string; page: ChatPage | undefined };

function keyed(turns: ChatTurn[], start: string): KeyedTurn[] {
  return turns.map((turn, index) => ({ ...turn, key: `${start} ${index}` }));
}

function withPage(view: ChatView, page: ChatPage, resumed: boolean): ChatView {
  if (page.status !== "ok") {
    const { connected, lost, input, conversation } = view;
    return { ...NOTHING, connected, lost, input, conversation, status: page.status };
  }
  const live = keyed(page.turns, page.start);
  const shown = { ...view, status: page.status, live, start: page.start };
  if (resumed) return shown;
  return {
    ...shown,
    earlier: [],
    before: page.before,
    earlierFailed: false,
    queued: [],
    conversation: view.conversation + 1,
  };
}

function withChanges(live: KeyedTurn[], start: string, changes: ChatChange[]) {
  const turns = [...live];
  const fresh = new Set<number>();
  for (const { turn, item, value } of changes) {
    const now = turns[turn] ?? { key: `${start} ${turn}`, items: [] };
    // Copied once, so a turn that didn't change isn't drawn again.
    const copy = fresh.has(turn) ? now : { ...now, items: [...now.items] };
    fresh.add(turn);
    copy.items[item] = value;
    turns[turn] = copy;
  }
  return turns;
}

function reduce(view: ChatView, action: Action): ChatView {
  switch (action.type) {
    case "page":
      return withPage(view, action.page, action.resumed);
    case "changes":
      return {
        ...view,
        live: withChanges(view.live, view.start ?? "", action.changes),
      };
    case "queued":
      return { ...view, queued: action.messages };
    case "input":
      return { ...view, input: action.input };
    case "connected":
      return { ...view, connected: action.on, lost: !action.on };
    case "earlier": {
      // Unless the Chat moved on to another conversation meanwhile.
      if (view.status !== "ok" || view.before !== action.before) return view;
      const { page } = action;
      if (page?.status !== "ok") return { ...view, earlierFailed: true };
      return {
        ...view,
        earlier: [...keyed(page.turns, page.start), ...view.earlier],
        before: page.before,
        earlierFailed: false,
      };
    }
  }
}

const RETRY_FIRST_MS = 500;
const RETRY_MAX_MS = 5_000;

/**
 * The Chat of the Session `sessionId`, followed while `following`. When it stops, or loses
 * the server, it keeps what it shows and catches up from there after, so switching to the
 * terminal and back never shows it empty. `loadEarlier` fetches the page before the turns,
 * unless they reach the start or it is already on its way.
 */
export function useChat(
  sessionId: string,
  following: boolean,
): ChatView & { loadEarlier: () => void } {
  const [view, dispatch] = useReducer(reduce, NOTHING);
  const start = useRef(view.start);
  start.current = view.start;

  useEffect(() => {
    if (!following) return;
    let socket: WebSocket | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    let done = false;
    const connect = () => {
      clearTimeout(retry);
      const url = new URL(openChatPath(sessionId, start.current), window.location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(url);
      socket = ws;
      ws.onopen = () => {
        attempts = 0;
        if (!done) dispatch({ type: "connected", on: true });
      };
      ws.onmessage = (event) => {
        const message = decodeChatMessage(String(event.data));
        if (message && !done) dispatch(message);
      };
      ws.onclose = (event) => {
        if (done || socket !== ws) return;
        dispatch({ type: "connected", on: false });
        if (event.code === CLOSE_SESSION_ENDED) return;
        retry = setTimeout(
          connect,
          Math.min(RETRY_FIRST_MS * 2 ** attempts, RETRY_MAX_MS),
        );
        attempts += 1;
      };
    };
    // A phone that slept or regained its network should not wait out the backoff.
    const wake = () => {
      if (
        document.visibilityState !== "hidden" &&
        socket?.readyState === WebSocket.CLOSED
      )
        connect();
    };
    connect();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    return () => {
      done = true;
      clearTimeout(retry);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
      socket?.close();
    };
  }, [sessionId, following]);

  const fetching = useRef<string | null>(null);
  const { before } = view;
  const loadEarlier = useCallback(() => {
    if (before === null || fetching.current === before) return;
    fetching.current = before;
    const add = (page: ChatPage | undefined) => {
      if (fetching.current === before) fetching.current = null;
      dispatch({ type: "earlier", before, page });
    };
    api.chatPage(sessionId, before).then(add, () => add(undefined));
  }, [sessionId, before]);

  return { ...view, loadEarlier };
}
