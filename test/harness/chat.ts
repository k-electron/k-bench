import { WebSocket } from "ws";
import {
  type ChatInput,
  type ChatItem,
  type ChatMessage,
  type ChatPage,
  type ChatTurn,
  openChatPath,
} from "../../src/shared/chat-protocol.ts";
import { pollUntil } from "./poll.ts";

/** A client of the Chat WebSocket, which holds the Chat as a browser does. */
export class ChatClient {
  private readonly socket: WebSocket;
  /** Every message received so far, oldest first. */
  readonly messages: ChatMessage[] = [];
  /** The turns since the latest page's start. */
  turns: ChatTurn[] = [];
  queued: string[] = [];
  input: ChatInput | undefined;
  /** What the latest page answered. */
  status: ChatPage["status"] | undefined;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.on("message", (data: Buffer) => {
      const message = JSON.parse(data.toString()) as ChatMessage;
      this.messages.push(message);
      this.take(message);
    });
  }

  static async open(
    baseUrl: string,
    sessionId: string,
    headers: Record<string, string>,
    from?: string,
  ): Promise<ChatClient> {
    const url = new URL(openChatPath(sessionId, from), baseUrl);
    url.protocol = "ws:";
    const socket = new WebSocket(url, { headers });
    const client = new ChatClient(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    return client;
  }

  private take(message: ChatMessage): void {
    if (message.type === "queued") this.queued = message.messages.map(({ text }) => text);
    else if (message.type === "input") this.input = message.input;
    else if (message.type === "page") {
      this.status = message.page.status;
      this.turns = message.page.status === "ok" ? message.page.turns : [];
    } else {
      for (const { turn, item, value } of message.changes) {
        this.turns[turn] ??= { items: [] };
        (this.turns[turn] as ChatTurn).items[item] = value;
      }
    }
  }

  /** Every item, in order. */
  get items(): ChatItem[] {
    return this.turns.flatMap((turn) => turn.items);
  }

  /** Waits until the Chat is as `matches` wants it. */
  async until(matches: (chat: this) => boolean, description: string): Promise<void> {
    await pollUntil(() => matches(this) || undefined, {
      description: `${description}; the Chat held:\n${JSON.stringify([this.items, this.queued, this.input], null, 1)}`,
    });
  }

  close(): void {
    this.socket.close();
  }
}
