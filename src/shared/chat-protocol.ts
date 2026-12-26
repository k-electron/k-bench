/**
 * A Chat as the server sends it: k-bench's own shape of a Claude conversation, so the browser
 * never sees Claude Code's transcript format, which only the server's reader
 * (`src/server/chat-entries.ts`) knows.
 *
 * An open Chat holds one WebSocket, `GET /api/sessions/:id/chat?from=`, on which the server
 * sends `ChatMessage`s as JSON text frames: the latest page first, then each change as Claude
 * Code writes it, and whether the Session takes a message now. Clients send nothing on it.
 * Earlier pages come from `GET /api/sessions/:id/chat/page?before=`. `POST .../chat/send`
 * types a message into the Session (`SendRequest`), and `POST .../chat/stop` interrupts it.
 *
 * Imported by the browser too, so this file has no imports and no Node APIs.
 */

/** How a tool call's input is shown. */
export type ChatToolInput =
  /** A shell command, shown as code. */
  | { form: "command"; command: string }
  /** A change to a file, shown as a diff of `before` and `after` (empty for a new file). */
  | { form: "edit"; path: string; before: string; after: string }
  /** Any other input, as indented JSON. */
  | { form: "json"; json: string };

/** What a tool call answered. */
export interface ChatToolResult {
  text: string;
  isError: boolean;
  /** The text was cut to a fixed size. */
  truncated: boolean;
}

/** A piece of a message the owner sent. */
export type PromptPart =
  | { kind: "text"; text: string }
  /** A skill or custom command the message starts with, without its slash. */
  | { kind: "skill"; name: string }
  /** Text Claude Code marked as pasted. */
  | { kind: "pasted"; text: string };

/**
 * One thing in a turn, in the order it happened. What the owner sent has the `id` Claude Code
 * gave it, the same however the Chat is read, unless it gave none.
 */
export type ChatItem =
  /** A message the owner sent. */
  | { kind: "prompt"; id?: string; parts: PromptPart[] }
  /** Claude's text, as Markdown. */
  | { kind: "reply"; text: string }
  /** Claude's thinking, when the transcript holds its text. */
  | { kind: "thinking"; text: string }
  /**
   * A tool call and its result: the tool's `name` and a `summary`, such as a Bash command's
   * first line or a file's path, or empty.
   */
  | {
      kind: "tool";
      name: string;
      summary: string;
      input: ChatToolInput;
      /** Absent until the tool answered. */
      result?: ChatToolResult;
    }
  /**
   * Questions Claude asked the owner. `answered` is absent until they were, and an answer is
   * absent when Claude Code didn't record it in a shape k-bench knows.
   */
  | {
      kind: "question";
      questions: { question: string; answer?: string }[];
      answered?: "answered" | "declined";
    }
  /** A plan Claude asked the owner to approve, as Markdown. */
  | { kind: "plan"; plan: string; answered?: "approved" | "declined" }
  /** One of Claude Code's own commands, such as `/model`, and what it printed. */
  | { kind: "command"; id?: string; command: string; output: string }
  /** A command the owner ran in the shell with `!`, and what it printed. */
  | { kind: "shell"; id?: string; command: string; output: string }
  /** Something that happened in the background, such as a task finishing. */
  | { kind: "notice"; text: string }
  /** The owner interrupted Claude. */
  | { kind: "interrupted" }
  /** Claude Code compacted the conversation, and the summary it went on from. */
  | { kind: "compacted"; summary: string }
  /** A message the reader doesn't recognise, as it was. */
  | { kind: "raw"; json: string };

/** A tool call item. */
export type ChatToolItem = Extract<ChatItem, { kind: "tool" }>;

/**
 * A message the owner sent and everything up to their next one. A page's first turn may
 * start with no prompt, when the conversation's file starts with something else.
 */
export interface ChatTurn {
  items: ChatItem[];
}

/**
 * One page of a Chat, or why there is none:
 * - `ok`: the turns, oldest first; `start`, an opaque cursor for where they start; and
 *   `before`, the cursor for the page before them, null at the conversation's start. A
 *   conversation with no messages yet, whose file Claude Code hasn't written, has no turns.
 * - `shell`: the Session is a shell, which has no Chat.
 * - `restart`: Claude Code hasn't reported the conversation's file, as one started before
 *   k-bench followed transcripts never does; a restart reports it.
 * - `unreadable`: the file is there but can't be read.
 * - `changed`: the cursor no longer reaches into the conversation's file.
 */
export type ChatPage =
  | { status: "ok"; turns: ChatTurn[]; start: string; before: string | null }
  | { status: "shell" | "restart" | "unreadable" | "changed" };

/** An item that is new or changed: the `item`th of the `turn`th turn since the last `page`. */
export interface ChatChange {
  turn: number;
  item: number;
  value: ChatItem;
}

/**
 * Whether the Session takes a message now. When it doesn't, `waiting` says Claude Code is
 * Waiting on the owner, rather than showing something else that needs its own keys, such as
 * a menu.
 */
export type ChatInput = { ready: true } | { ready: false; waiting: boolean };

/** A message Claude Code holds until it can take it, with the `id` it gave it, if any. */
export interface QueuedMessage {
  id?: string;
  text: string;
}

/** What the server sends on an open Chat's WebSocket. */
export type ChatMessage =
  /**
   * The latest page, which replaces every turn the client holds from its start on. With
   * `resumed` it starts at the `from` the client asked for, so the earlier pages the client
   * holds still join it.
   */
  | { type: "page"; page: ChatPage; resumed: boolean }
  /** Items added or changed since. */
  | { type: "changes"; changes: ChatChange[] }
  /** The messages Claude Code holds until it can take them, oldest first. */
  | { type: "queued"; messages: QueuedMessage[] }
  | { type: "input"; input: ChatInput };

/** What sending asks for. */
export interface SendRequest {
  text: string;
  /**
   * `send` submits the text as a message. `edit` leaves it in the terminal's input, where
   * the cursor is, for the owner to finish and send themselves.
   */
  how: "send" | "edit";
}

/** A message's text as the owner typed it. */
export function promptText(parts: readonly PromptPart[]): string {
  return parts
    .map((part) => (part.kind === "skill" ? `/${part.name}` : part.text))
    .reduce((all, next, index) => {
      const afterSkill = parts[index - 1]?.kind === "skill";
      return all + (afterSkill ? " " : "") + next;
    }, "");
}

/** Everything but text, newlines and tabs, so a message can never press a key. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are its point
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** `text` as it is typed into the Session's terminal. */
export function typeable(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(CONTROL, "").trimEnd();
}

/**
 * Whether there is something in `text` to send. A `/` alone would run whatever Claude Code
 * lists first, and a `!` alone leaves its prompt box waiting for a shell command.
 */
export function isMessage(text: string): boolean {
  return !/^[/!]?$/.test(typeable(text).trim());
}

/** `text` without the notes Claude Code adds for Claude alone. */
export function withoutReminders(text: string): string {
  return text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>\n?/g, "");
}

const CHAT_PATH = /^\/api\/sessions\/([^/]+)\/chat$/;

/** The path of a Session's Chat, and of what is under it. */
function chatPath(sessionId: string, under = ""): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}/chat${under}`;
}

/** The path that opens a Session's Chat, with its page starting at the cursor `from`. */
export function openChatPath(sessionId: string, from?: string): string {
  const path = chatPath(sessionId);
  return from === undefined ? path : `${path}?from=${encodeURIComponent(from)}`;
}

/** What opening a Chat asks for: which Session, and the cursor its page is to start at. */
export interface ChatRequest {
  sessionId: string;
  from: string | undefined;
}

/** What a request URL opens a Chat on, or undefined when it isn't a Chat's, or malformed. */
export function parseChatPath(url: string): ChatRequest | undefined {
  try {
    const { pathname, searchParams } = new URL(url, "http://localhost");
    const sessionId = CHAT_PATH.exec(pathname)?.[1];
    if (sessionId === undefined) return undefined;
    return {
      sessionId: decodeURIComponent(sessionId),
      from: searchParams.get("from") ?? undefined,
    };
  } catch {
    return undefined;
  }
}

/** The path that asks for a page of a Session's Chat: its latest, or the page `before`. */
export function chatPagePath(sessionId: string, before?: string): string {
  const path = chatPath(sessionId, "/page");
  return before === undefined ? path : `${path}?before=${encodeURIComponent(before)}`;
}

export function chatSendPath(sessionId: string): string {
  return chatPath(sessionId, "/send");
}

export function chatStopPath(sessionId: string): string {
  return chatPath(sessionId, "/stop");
}

/** The message a text frame holds, or undefined when it is not one. */
export function decodeChatMessage(text: string): ChatMessage | undefined {
  try {
    const message: unknown = JSON.parse(text);
    return typeof message === "object" && message !== null && "type" in message
      ? (message as ChatMessage)
      : undefined;
  } catch {
    return undefined;
  }
}
