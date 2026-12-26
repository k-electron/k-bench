import { useEffect } from "react";
import {
  type ChatItem,
  promptText,
  typeable,
  withoutReminders,
} from "../../src/shared/chat-protocol.ts";
import { ApiError, api } from "./api";
import type { ChatView } from "./chatConnection";
import { returnToDraft } from "./paneChat";
import { perSession } from "./perSessionStorage";

/*
 * The messages the owner sent from a Chat that its conversation doesn't show yet, kept on
 * this Device so that a reload loses none. Each shows at once, and goes once Claude Code has
 * recorded or queued it. A message is never sent again by itself: whether Claude got it is
 * for the owner to see in the terminal.
 */

export interface SentMessage {
  id: string;
  text: string;
  /** Too long has passed without the conversation showing it. */
  unconfirmed: boolean;
  /** The IDs of the messages with its text that aren't it: they were there before it. */
  others: string[];
}

/** How long Claude Code has to record a message while it is taking them. */
const CONFIRM_MS = 10_000;

const NONE: readonly SentMessage[] = [];

function isSentMessage(value: unknown): value is SentMessage {
  const { id, text, unconfirmed, others } = (value ?? {}) as Record<string, unknown>;
  return (
    typeof id === "string" &&
    typeof text === "string" &&
    typeof unconfirmed === "boolean" &&
    Array.isArray(others)
  );
}

const outboxes = perSession(
  "k-bench.chat-outbox",
  (value): value is readonly SentMessage[] =>
    Array.isArray(value) && value.every(isSentMessage),
);

function change(
  sessionId: string,
  next: (now: readonly SentMessage[]) => readonly SentMessage[],
): void {
  const now = outboxes.get(sessionId) ?? NONE;
  const after = next(now);
  if (after !== now) outboxes.set(sessionId, after.length > 0 ? after : undefined);
}

/** Forgets every Session not in `existing` (deleted here or on another Device). */
export function forgetOutboxesOfMissing(existing: ReadonlySet<string>): void {
  outboxes.forgetMissing(existing);
}

/**
 * Text as it compares: what Claude Code records of a message, and a Chat shows of that, has
 * other spaces than were typed, and neither its reminders nor the tags around pasted text.
 */
function plain(text: string): string {
  return withoutReminders(typeable(text))
    .replace(/<\/?pasted_content\b[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^! /, "!");
}

/** What the owner typed for `item`, with its ID, or undefined when they didn't type it. */
function typedIn(item: ChatItem): { id?: string; text: string } | undefined {
  if (item.kind === "prompt") return { id: item.id, text: promptText(item.parts) };
  if (item.kind === "command") return { id: item.id, text: item.command };
  if (item.kind === "shell") return { id: item.id, text: `!${item.command}` };
  return undefined;
}

/** The IDs of the messages with this text that the conversation, or its queue, shows. */
function shownWith(chat: ChatView, text: string): string[] {
  const wanted = plain(text);
  return [...chat.live.flatMap((turn) => turn.items.map(typedIn)), ...chat.queued]
    .filter((shown) => shown !== undefined && plain(shown.text) === wanted)
    .map((shown, at) => shown?.id ?? `#${at}`);
}

/** The messages of `all` that `chat` doesn't show yet; `all` itself when that is every one. */
function notShown(all: readonly SentMessage[], chat: ChatView): readonly SentMessage[] {
  const found: string[] = [];
  const left = all.filter((sent) => {
    const id = shownWith(chat, sent.text).find(
      (shown) => !sent.others.includes(shown) && !found.includes(shown),
    );
    if (id !== undefined) found.push(id);
    return id === undefined;
  });
  if (found.length === 0) return all;
  return left.map((sent) => ({ ...sent, others: [...sent.others, ...found] }));
}

/**
 * Sends `text` to the Session. When the server refuses it nothing was typed, so it goes back
 * in the draft, and the reason is returned.
 */
export async function sendMessage(
  sessionId: string,
  chat: ChatView,
  text: string,
): Promise<string | undefined> {
  const id = `${Date.now()} ${Math.random()}`;
  const others = shownWith(chat, text);
  change(sessionId, (now) => [...now, { id, text, unconfirmed: false, others }]);
  try {
    await api.sendToChat(sessionId, { text, how: "send" });
    return undefined;
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) {
      dismiss(sessionId, id);
      returnToDraft(sessionId, text);
      return error.message;
    }
    // The server, or what is in front of it, failed partway: it may have been typed.
    change(sessionId, (now) =>
      now.map((sent) => (sent.id === id ? { ...sent, unconfirmed: true } : sent)),
    );
    return undefined;
  }
}

/** Stops showing a message the conversation never showed. */
export function dismiss(sessionId: string, id: string): void {
  change(sessionId, (now) => now.filter((sent) => sent.id !== id));
}

/** The messages sent to the Session that `chat` doesn't show yet, oldest first. */
export function useOutbox(sessionId: string, chat: ChatView): readonly SentMessage[] {
  const all = outboxes.use(sessionId) ?? NONE;
  const waiting = notShown(all, chat);

  useEffect(() => {
    if (waiting !== all) change(sessionId, (now) => notShown(now, chat));
  }, [sessionId, all, waiting, chat]);

  // Only while Claude Code takes messages: one that opened a menu shows once that closes.
  const ready = chat.connected && chat.input?.ready === true;
  const newest = waiting.findLast((sent) => !sent.unconfirmed)?.id;
  useEffect(() => {
    if (!ready || newest === undefined) return;
    const timer = setTimeout(
      () =>
        change(sessionId, (now) => {
          const last = now.findIndex((sent) => sent.id === newest);
          return now.map((sent, at) =>
            at <= last ? { ...sent, unconfirmed: true } : sent,
          );
        }),
      CONFIRM_MS,
    );
    return () => clearTimeout(timer);
  }, [sessionId, ready, newest]);

  return waiting;
}
