import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { type WebSocket, WebSocketServer } from "ws";
import { type ChatRequest, parseChatPath } from "../shared/chat-protocol.ts";
import { CLOSE_SESSION_ENDED } from "../shared/terminal-protocol.ts";
import type { Chats, OpenChat } from "./chats.ts";

/**
 * The Chat WebSocket, one per open Chat, speaking the protocol in
 * `src/shared/chat-protocol.ts`. A thin adapter onto `Chats`.
 */
export class ChatSockets {
  private readonly chats: Chats;
  private readonly open = new Set<OpenChat>();
  private readonly wss = new WebSocketServer({ noServer: true });

  constructor(chats: Chats) {
    this.chats = chats;
  }

  /** What a Chat upgrade asks for, or undefined when `request` isn't one. */
  static match(request: IncomingMessage): ChatRequest | undefined {
    return parseChatPath(request.url ?? "/");
  }

  handleUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    chat: ChatRequest,
  ): void {
    this.wss.handleUpgrade(request, socket, head, (ws) => this.serve(ws, chat));
  }

  private serve(ws: WebSocket, { sessionId, from }: ChatRequest): void {
    const chat = this.chats.open(sessionId, from, {
      tell: (message) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
      },
      end: () => ws.close(CLOSE_SESSION_ENDED, "Session deleted"),
    });
    this.open.add(chat);
    ws.on("close", () => {
      void chat.close();
      this.open.delete(chat);
    });
    ws.on("error", () => ws.terminate());
  }

  /** Drops every open Chat; once resolved, none of them reads anything more. */
  async stop(): Promise<void> {
    const closing = [...this.open].map((chat) => chat.close());
    for (const client of this.wss.clients) client.terminate();
    await Promise.all(closing);
  }
}
