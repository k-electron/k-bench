import { describe, expect, it } from "vitest";
import { bootWithWorkspace } from "./harness/boot.ts";
import { openChat, post, send, sent } from "./harness/open-chat.ts";

// Sending from a Chat types into the Session's terminal, only while Claude Code's prompt box
// is there to take it.

describe("Sending from a Chat", () => {
  it("sends the message as one, newlines and all, and shows it with Claude's reply", async () => {
    const { server, claude, chat } = await openChat();
    const long = `one very long line ${"of made-up words ".repeat(100)}`.trim();
    const message = `first line\n\n  third, indented\n${long}\nlast 👩‍👩‍👧 line`;

    await send(server, claude.id, message);

    await chat.until((c) => c.items.at(-1)?.kind === "reply", "the reply");
    expect(sent(chat)).toEqual([message]);
  });

  it("sends endings that Enter means something else after", async () => {
    const { server, claude, chat } = await openChat();

    await send(server, claude.id, "a path ending in \\");
    await chat.until((c) => sent(c).length === 1, "the message");

    expect(sent(chat)).toEqual(["a path ending in \\"]);
  });

  it("never presses a key a message holds", async () => {
    const { server, claude, chat } = await openChat();

    await send(server, claude.id, "one\u001b[201~\rtwo\u0003 three");
    await chat.until((c) => sent(c).length === 1, "the message");

    expect(sent(chat)).toEqual(["one[201~\ntwo three"]);
  });

  it("leaves text the owner had typed in the terminal there, unsent", async () => {
    const { server, claude, terminal, chat } = await openChat();
    terminal.type("a half-typed thought");
    await terminal.waitForOutput("a half-typed thought");

    await send(server, claude.id, "sent from the Chat");
    await chat.until((c) => sent(c).length === 1, "the message");
    terminal.type(" finished\r");
    await chat.until((c) => sent(c).length === 2, "the terminal's own message");

    expect(sent(chat)).toEqual(["sent from the Chat", "a half-typed thought finished"]);
  });

  it("with edit, leaves the text in the terminal's input for the owner to send", async () => {
    const { server, claude, terminal, chat } = await openChat();

    await send(server, claude.id, "first\nsecond", "edit");
    await terminal.waitForOutput("second");
    expect(sent(chat)).toEqual([]);
    terminal.type(" and more\r");

    await chat.until((c) => sent(c).length === 1, "the message");
    expect(sent(chat)).toEqual(["first\nsecond and more"]);
  });

  it("puts aside a draft whose first line is blank, wherever the cursor is in it", async () => {
    const { server, claude, terminal, chat } = await openChat();
    terminal.type("\na half-typed thought");
    await terminal.waitForOutput("a half-typed thought");
    terminal.type("\u001b[A");

    await send(server, claude.id, "sent from the Chat");
    await chat.until((c) => sent(c).length === 1, "the message");

    expect(sent(chat)).toEqual(["sent from the Chat"]);
  });

  it("types nothing over a draft while the terminal has another put aside, which would be lost", async () => {
    const { server, claude, terminal, chat } = await openChat();
    terminal.type("put aside\u0013");
    await terminal.waitForOutput("draft stashed");
    terminal.type("a half-typed thought");
    await terminal.waitForOutput("a half-typed thought");

    expect((await post(server, claude.id, "hello")).status).toBe(409);

    terminal.type("\r");
    await chat.until((c) => sent(c).length === 1, "the draft");
    terminal.type("\r");
    await chat.until((c) => sent(c).length === 2, "what was put aside");
    expect(sent(chat)).toEqual(["a half-typed thought", "put aside"]);
  });

  it("runs a message that starts with ! in the shell", async () => {
    const { server, claude, chat } = await openChat();

    await send(server, claude.id, "! made-up command");

    await chat.until((c) => c.items.length === 1, "the command");
    expect(chat.items).toEqual([
      {
        kind: "shell",
        id: expect.any(String),
        command: "made-up command",
        output: "made-up shell output",
      },
    ]);
  });

  it("refuses an empty message, a lone slash and a lone !", async () => {
    const { server, claude } = await openChat();

    for (const text of ["", " \n ", "/", "!", " ! "]) {
      expect((await post(server, claude.id, text)).status).toBe(422);
    }
  });

  it.each([
    ["a permission prompt", "ask-permission", true],
    ["a menu", "menu", false],
    ["a dialog with a text field of its own", "field", false],
  ])(
    "types nothing into %s, and says the terminal is needed",
    async (_, command, waiting) => {
      const { server, claude, terminal, chat } = await openChat();
      terminal.run(command);

      await chat.until((c) => c.input?.ready === false, "the terminal to be needed");
      expect(chat.input).toEqual({ ready: false, waiting });
      expect((await post(server, claude.id, "yes")).status).toBe(409);

      // The next line the program reads is this one, whole.
      terminal.run("answer");
      await chat.until((c) => c.input?.ready === true, "the Session to take a message");
      expect(sent(chat)).toEqual([]);
    },
  );

  it("types nothing while the terminal is about to run a shell command", async () => {
    const { server, claude, terminal, chat } = await openChat();
    terminal.type("!ls");

    await chat.until((c) => c.input?.ready === false, "the terminal to be needed");

    expect((await post(server, claude.id, "hello")).status).toBe(409);
  });

  it("refuses a shell, a Stopped Session and an unknown one", async () => {
    const { server, workspace } = await bootWithWorkspace();
    const shell = await server.createSession(workspace.id);
    const claude = await server.createClaudeSession(workspace.id);
    const terminal = await server.openTerminal(claude.id);
    await terminal.waitForOutput("claude-stub ready");
    terminal.run("exit 0");
    await terminal.waitForEnded();

    expect((await post(server, shell.id, "hello")).status).toBe(409);
    expect((await post(server, claude.id, "hello")).status).toBe(409);
    expect((await post(server, "unknown", "hello")).status).toBe(404);
  });
});
