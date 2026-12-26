import { describe, expect, it } from "vitest";
import { writeReadyMadeTranscript } from "./harness/fake-claude.ts";
import { activity, openChat, send, sent } from "./harness/open-chat.ts";
import { pollUntil } from "./harness/poll.ts";
import { typeIntoSession } from "./harness/tmux.ts";

// An open Chat follows its conversation as Claude Code writes it, and what Claude is doing.

describe("A Chat while Claude works", () => {
  it("shows what is queued until Claude takes it, partway through the turn", async () => {
    const { server, claude, chat } = await openChat();
    await send(server, claude.id, "think");
    await chat.until((c) => sent(c).length === 1, "the turn");

    await send(server, claude.id, "one more thing");
    await chat.until((c) => c.queued.length === 1, "the queued message");
    expect(chat.queued).toEqual(["one more thing"]);

    await send(server, claude.id, "take-queued");
    await chat.until((c) => c.queued.length === 0, "the queue to empty");
    expect(sent(chat)).toEqual(["think", "one more thing"]);
    expect(chat.turns).toHaveLength(1);
  });

  it("shows the Session Working when Claude starts on a queued message by itself", async () => {
    const { server, claude, chat } = await openChat();
    await send(server, claude.id, "think");
    await chat.until((c) => sent(c).length === 1, "the turn");
    await send(server, claude.id, "one more thing");
    await chat.until((c) => c.queued.length === 1, "the queued message");

    await send(server, claude.id, "finish");
    await chat.until((c) => sent(c).length === 2, "the queued message's turn");

    await pollUntil(async () => (await activity(server, claude.id)) === "working", {
      description: "the Session to be Working",
    });
  });

  it("forgets what was queued when the Claude Code that held it has gone", async () => {
    const { server, claude, terminal, chat } = await openChat();
    await send(server, claude.id, "think");
    await chat.until((c) => sent(c).length === 1, "the turn");
    await send(server, claude.id, "one more thing");
    await chat.until((c) => c.queued.length === 1, "the queued message");
    await send(server, claude.id, "exit 0");
    await terminal.waitForEnded();
    await chat.until((c) => c.input?.ready === false, "the prompt box to be gone");
    await server.post(`/api/sessions/${claude.id}/restart`);
    await chat.until((c) => c.input?.ready === true, "the prompt box");

    await send(server, claude.id, "after the restart");

    await chat.until((c) => sent(c).length === 2, "the message");
    await chat.until((c) => c.queued.length === 0, "the queue to empty");
  });

  it("leaves the Session Working when the owner interrupts a turn and starts another at once", async () => {
    const { server, claude, terminal, chat } = await openChat();
    await send(server, claude.id, "think");
    await pollUntil(async () => (await activity(server, claude.id)) === "working", {
      description: "the Session to be Working",
    });
    await writeReadyMadeTranscript(terminal, "interrupted_and_on");
    await chat.until((c) => sent(c).length === 2, "the new turn");
    // The Chat reads this only once it has dealt with what it read before.
    await writeReadyMadeTranscript(terminal, "skill");
    await chat.until((c) => sent(c).length === 3, "the turn after");

    expect(await activity(server, claude.id)).toBe("working");
  });

  it("stops Claude, once, and shows the Session Idle", async () => {
    const { server, claude, terminal, chat } = await openChat();
    await send(server, claude.id, "think");
    await pollUntil(async () => (await activity(server, claude.id)) === "working", {
      description: "the Session to be Working",
    });
    await pollUntil(
      () => /claude-stub thinking[\s\S]*made-up mode on/.test(terminal.output),
      { description: "the prompt box, drawn again during the turn" },
    );

    // Asked again before the Session shows it, as by a second press, it interrupts only once.
    for (const _ of [1, 2, 3]) {
      const response = await server.post(`/api/sessions/${claude.id}/chat/stop`);
      expect(response.status).toBe(204);
    }

    await terminal.waitForOutput("claude-stub interrupted");
    expect(terminal.output.match(/claude-stub interrupted/g)).toHaveLength(1);
    expect(terminal.output).not.toContain("claude-stub pressed Esc");
    await chat.until((c) => c.items.at(-1)?.kind === "interrupted", "the interruption");
    await pollUntil(async () => (await activity(server, claude.id)) === "idle", {
      description: "the Session to be Idle",
    });
  });

  it("takes messages again, the Session Idle, once the owner turned down what Claude asked", async () => {
    const { instance, server, claude, chat } = await openChat();
    await send(server, claude.id, "ask-permission");
    await chat.until(
      ({ input }) => input?.ready === false && input.waiting,
      "Claude to be asking",
    );

    typeIntoSession(instance.config.tmuxSocket, claude.id, "decline");

    await chat.until((c) => c.input?.ready === true, "the Session to take a message");
    expect(await activity(server, claude.id)).toBe("idle");
  });

  it("refuses to stop a Session that isn't Working", async () => {
    const { server, claude } = await openChat();

    const response = await server.post(`/api/sessions/${claude.id}/chat/stop`);

    expect(response.status).toBe(409);
  });
});

describe("Following a Chat", () => {
  it("moves to the new conversation when the Session does", async () => {
    const { server, claude, chat } = await openChat();
    await send(server, claude.id, "in the old conversation");
    await chat.until((c) => sent(c).length === 1, "the message");

    await send(server, claude.id, "clear");
    await chat.until((c) => c.turns.length === 0, "the new, empty conversation");
    await send(server, claude.id, "in the new one");
    await chat.until((c) => sent(c).length === 1, "its first message");

    expect(sent(chat)).toEqual(["in the new one"]);
  });

  it("opens again from where a client's pages start, with nothing in between lost", async () => {
    const { server, claude, terminal, chat } = await openChat();
    await writeReadyMadeTranscript(terminal, "many_turns");
    await chat.until((c) => c.turns.length === 45, "every turn");
    const reopened = await server.openChat(claude.id);
    await reopened.until((c) => c.turns.length > 0, "the latest page");
    const page = reopened.messages.find((message) => message.type === "page");
    if (page?.type !== "page" || page.page.status !== "ok") throw new Error("no page");
    const first = sent(reopened)[0];
    reopened.close();
    await writeReadyMadeTranscript(terminal, "basic");

    const resumed = await server.openChat(claude.id, page.page.start);
    await resumed.until((c) => c.turns.length > 0, "the page again");

    expect(resumed.messages[0]).toMatchObject({ type: "page", resumed: true });
    expect(sent(resumed)[0]).toBe(first);
    expect(sent(resumed).at(-1)).toBe("And the second list?");
  });
});
