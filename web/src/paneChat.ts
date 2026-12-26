import { perSession } from "./perSessionStorage";

/*
 * Which Sessions the owner reads as a Chat rather than in the terminal, and what they have
 * written to each and not sent. Both are kept on this Device until changed: a phone and a
 * laptop can show the same Session differently.
 */

const chats = perSession("k-bench.chats", (value): value is true => value === true);
const drafts = perSession(
  "k-bench.chat-drafts",
  (value): value is string => typeof value === "string",
);

/** A Pane's Chat, for the Session the Pane shows. */
export interface PaneChat {
  /** The Session has a Chat, so the Pane has the button that switches to it and back. */
  offered: boolean;
  /** The Chat covers the terminal. */
  open: boolean;
  /** Shows the Chat, or the terminal. */
  setOpen(open: boolean): void;
}

/** The Chat of the Session a Pane shows, if it is a Claude Session. */
export function usePaneChat(
  session: { id: string; kind: "shell" | "claude" } | undefined,
): PaneChat {
  const id = session?.kind === "claude" ? session.id : undefined;
  const open = chats.use(id) === true;
  return {
    offered: id !== undefined,
    open,
    setOpen: (next) => {
      if (id !== undefined) chats.set(id, next || undefined);
    },
  };
}

/** The owner's unsent message to a Session. */
export function useDraft(sessionId: string): [string, (text: string) => void] {
  const draft = drafts.use(sessionId) ?? "";
  return [draft, (text) => drafts.set(sessionId, text || undefined)];
}

/** Puts `text`, which wasn't sent after all, back before anything written since. */
export function returnToDraft(sessionId: string, text: string): void {
  const since = drafts.get(sessionId);
  drafts.set(sessionId, since ? `${text}\n${since}` : text);
}

/** Forgets every Session not in `existing` (deleted here or on another Device). */
export function forgetChatsOfMissing(existing: ReadonlySet<string>): void {
  chats.forgetMissing(existing);
  drafts.forgetMissing(existing);
}
