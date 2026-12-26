import { expect } from "vitest";
import type { State } from "../../src/shared/state-protocol.ts";
import { bootWithWorkspace } from "./boot.ts";
import type { ChatClient } from "./chat.ts";
import { showPromptBox } from "./fake-claude.ts";
import type { TestServer } from "./instance.ts";
import { pollUntil } from "./poll.ts";

/** A Claude Session showing its prompt box, its terminal, and a Chat open on it. */
export async function openChat() {
  const { instance, server, workspace } = await bootWithWorkspace();
  showPromptBox(instance.config.claudeProgram);
  const claude = await server.createClaudeSession(workspace.id);
  const terminal = await server.openTerminal(claude.id);
  const chat = await server.openChat(claude.id);
  await chat.until((c) => c.input?.ready === true, "the Session to take a message");
  return { instance, server, claude, terminal, chat };
}

export function post(server: TestServer, sessionId: string, text: string, how = "send") {
  return server.post(`/api/sessions/${sessionId}/chat/send`, { text, how });
}

/**
 * Sends `text` once the Session takes a message, as the owner does. The fake Claude Code
 * draws its prompt box again only after a command's hooks have run, and until then k-bench
 * refuses the message and types nothing.
 */
export async function send(
  server: TestServer,
  sessionId: string,
  text: string,
  how = "send",
) {
  const status = await pollUntil(
    async () => {
      const response = await post(server, sessionId, text, how);
      return response.status === 409 ? undefined : response.status;
    },
    { description: `the Session to take ${JSON.stringify(text)}` },
  );
  expect(status).toBe(204);
}

/** The messages the owner sent, as Claude Code got them. */
export function sent(chat: ChatClient): string[] {
  return chat.items.flatMap((item) =>
    item.kind === "prompt"
      ? [item.parts.map((part) => ("text" in part ? part.text : part.name)).join(" ")]
      : [],
  );
}

export async function activity(server: TestServer, sessionId: string) {
  const state = (await (await server.request("/api/state")).json()) as State;
  return state.workspaces
    .flatMap((workspace) => workspace.sessions)
    .find((session) => session.id === sessionId)?.activity;
}
