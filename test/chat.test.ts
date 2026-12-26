import { describe, expect, it } from "vitest";
import { type ChatItem, type ChatPage, promptText } from "../src/shared/chat-protocol.ts";
import { bootWithWorkspace as boot } from "./harness/boot.ts";
import {
  fakeClaudeConversation,
  misnameTranscriptPath,
  writeReadyMadeTranscript,
} from "./harness/fake-claude.ts";
import type { TestServer } from "./harness/instance.ts";
import { pollUntil } from "./harness/poll.ts";
import type { TerminalClient } from "./harness/terminal.ts";

// The Chat's pages read the Claude conversation a Claude Session runs now, through the
// path its Claude Code reported, and answer every case it can't show with a notice.

async function chat(
  server: TestServer,
  sessionId: string,
  before?: string,
): Promise<ChatPage> {
  const query = before === undefined ? "" : `?before=${encodeURIComponent(before)}`;
  const response = await server.request(`/api/sessions/${sessionId}/chat/page${query}`);
  expect(response.status).toBe(200);
  return (await response.json()) as ChatPage;
}

/** A Claude Session whose fake Claude Code has started and reported its conversation. */
async function startedClaude(server: TestServer, workspaceId: string) {
  const claude = await server.createClaudeSession(workspaceId);
  const terminal = await server.openTerminal(claude.id);
  await terminal.waitForOutput("claude-stub conversation:");
  return { claude, terminal };
}

/** What Claude Code gave each thing the owner sent, which tells two alike apart. */
const id = expect.any(String);

function prompt(text: string): ChatItem {
  return { kind: "prompt", id, parts: [{ kind: "text", text }] };
}

/** The owner's messages on a page, in order. */
function prompts(page: ChatPage): string[] {
  if (page.status !== "ok") throw new Error(`answered ${page.status}`);
  return page.turns.flatMap((turn) =>
    turn.items.flatMap((item) =>
      item.kind === "prompt" ? [promptText(item.parts)] : [],
    ),
  );
}

async function say(terminal: TerminalClient, message: string): Promise<void> {
  terminal.run(message);
  await terminal.waitForOutput(`claude-stub heard: ${message}`);
}

describe("A Chat's page", () => {
  it("answers the latest turns of the conversation, the owner's messages and Claude's replies", async () => {
    const { server, workspace } = await boot();
    const { claude, terminal } = await startedClaude(server, workspace.id);
    await writeReadyMadeTranscript(terminal, "basic");
    await say(terminal, "what is left to do");

    const page = await chat(server, claude.id);

    if (page.status !== "ok") throw new Error(`answered ${page.status}`);
    const last = page.turns.at(-1)?.items;
    expect(last).toEqual([
      prompt("what is left to do"),
      { kind: "reply", text: "Made-up reply to: what is left to do" },
    ]);
    expect(prompts(page)).toEqual([
      "Please tidy the made-up notes.",
      "And the second list?",
      "what is left to do",
    ]);
    // Bookkeeping is hidden, however long its line, and so is an entry type k-bench doesn't
    // know that carries no message.
    expect(page.turns.flatMap(({ items }) => items.map((item) => item.kind))).toEqual([
      ...["prompt", "reply"],
      ...["prompt", "reply"],
      ...["prompt", "reply"],
    ]);
  });

  it("answers a conversation with no messages yet with no turns", async () => {
    const { server, workspace } = await boot();
    const { claude } = await startedClaude(server, workspace.id);
    // k-bench takes the report in a moment after Claude Code makes it.
    await pollUntil(async () => (await chat(server, claude.id)).status !== "restart", {
      description: "the Chat to be followed",
    });

    expect(await chat(server, claude.id)).toEqual({
      status: "ok",
      turns: [],
      start: expect.any(String),
      before: null,
    });
  });

  it("answers a shell with its notice", async () => {
    const { server, workspace } = await boot();
    const shell = await server.createSession(workspace.id);

    expect(await chat(server, shell.id)).toEqual({ status: "shell" });
  });

  it("refuses to open a Chat at a malformed address, and goes on serving", async () => {
    const { server, workspace } = await boot();
    const shell = await server.createSession(workspace.id);

    const refused = server.openTerminalSocket("/api/sessions/%E0%A4%A/chat");
    await new Promise((resolve) => refused.once("close", resolve));

    expect(await chat(server, shell.id)).toEqual({ status: "shell" });
  });

  it("doesn't follow a reported transcript that isn't named for the conversation", async () => {
    const { instance, server, workspace } = await boot();
    misnameTranscriptPath(instance.config.claudeProgram);
    const { claude, terminal } = await startedClaude(server, workspace.id);
    expect(fakeClaudeConversation(terminal)).toBeDefined();

    expect(await chat(server, claude.id)).toEqual({ status: "restart" });
  });
});

describe("A Chat's tool calls", () => {
  it("answers thinking and each tool call with its input and result, in the turn they answer", async () => {
    const { server, workspace } = await boot();
    const { claude, terminal } = await startedClaude(server, workspace.id);
    await writeReadyMadeTranscript(terminal, "tools");

    const page = await chat(server, claude.id);

    if (page.status !== "ok") throw new Error(`answered ${page.status}`);
    // Tool results, recorded as user entries, stay in the turn of the call they answer; the
    // thinking Claude Code kept no text of, bookkeeping, the subagent's own conversation and a
    // line that isn't JSON don't show; an unknown entry type that carries a message comes
    // back raw.
    expect(page.turns).toHaveLength(1);
    expect(page.turns[0]?.items).toEqual([
      prompt("Please check the made-up project."),
      { kind: "thinking", text: "Made-up thinking about the project." },
      {
        kind: "tool",
        name: "Bash",
        summary: "git status",
        input: { form: "command", command: "git status\ngit log -1" },
        result: {
          text: "On branch made-up\nnothing to commit",
          isError: false,
          truncated: false,
        },
      },
      {
        kind: "tool",
        name: "Read",
        summary: "/project/missing.txt",
        input: { form: "json", json: expect.stringContaining("/project/missing.txt") },
        result: { text: "File does not exist.", isError: true, truncated: false },
      },
      {
        kind: "tool",
        name: "Edit",
        summary: "/project/notes.txt",
        input: {
          form: "edit",
          path: "/project/notes.txt",
          before: "first line\nold line\nlast line",
          after: "first line\nnew line\nlast line",
        },
        result: {
          text: "The made-up file has been updated.",
          isError: false,
          truncated: false,
        },
      },
      {
        kind: "tool",
        name: "Agent",
        summary: "Look around the made-up project",
        input: expect.objectContaining({ form: "json" }),
        result: { text: "Made-up agent summary.", isError: false, truncated: false },
      },
      { kind: "raw", json: expect.stringContaining("kb-unknown-message") },
      {
        kind: "tool",
        name: "Bash",
        summary: "cat made-up.log",
        input: { form: "command", command: "cat made-up.log" },
        result: expect.objectContaining({ isError: false, truncated: true }),
      },
      { kind: "reply", text: "Checked the made-up project." },
    ]);
    // A very long result is cut to its start.
    const long = page.turns[0]?.items.at(-2);
    if (long?.kind !== "tool") throw new Error("no long result");
    expect(long.result?.text).toMatch(/^made-up log line 1\nmade-up log line 2\n/);
    expect(long.result?.text).not.toContain("made-up log line 3000");
  });
});

describe("What Claude Code records in tags", () => {
  it("answers skills, commands, pasted text and notices as what they are, and the owner's own tags as written", async () => {
    const { server, workspace } = await boot();
    const { claude, terminal } = await startedClaude(server, workspace.id);
    await writeReadyMadeTranscript(terminal, "tagged");

    const page = await chat(server, claude.id);

    if (page.status !== "ok") throw new Error(`answered ${page.status}`);
    expect(page.turns.map((turn) => turn.items)).toEqual([
      [
        {
          kind: "prompt",
          id,
          parts: [
            { kind: "skill", name: "made-up-skill" },
            { kind: "text", text: "tidy the made-up list" },
          ],
        },
        { kind: "reply", text: "Tidied the made-up list." },
      ],
      [
        {
          kind: "command",
          id,
          command: "/model made-up",
          output: "Set model to Made-up 5",
        },
      ],
      [{ kind: "shell", id, command: "echo made-up", output: "made-up shell output" }],
      [
        {
          kind: "prompt",
          id,
          parts: [
            { kind: "text", text: "Look at <b>this</b>:" },
            { kind: "pasted", text: "made-up line 1\nmade-up line 2" },
          ],
        },
        { kind: "notice", text: "Made-up task completed" },
        { kind: "interrupted" },
        {
          kind: "compacted",
          summary: "This session is being continued. Made-up summary.",
        },
      ],
    ]);
  });

  it("answers a message of the owner's that mentions those tags as they wrote it, and nothing for a reminder", async () => {
    const { server, workspace } = await boot();
    const { claude, terminal } = await startedClaude(server, workspace.id);
    await writeReadyMadeTranscript(terminal, "own_tags");

    const page = await chat(server, claude.id);

    if (page.status !== "ok") throw new Error(`answered ${page.status}`);
    expect(page.turns.flatMap((turn) => turn.items)).toEqual([
      prompt("Why does the log hold <bash-input>ls</bash-input> tags?"),
      prompt("<local-command-stdout>made-up</local-command-stdout> is all it says"),
      prompt("<task-notification>made-up</task-notification>"),
    ]);
  });

  it("answers Claude's questions and plans with what the owner answered", async () => {
    const { server, workspace } = await boot();
    const { claude, terminal } = await startedClaude(server, workspace.id);
    await writeReadyMadeTranscript(terminal, "asked");

    const page = await chat(server, claude.id);

    if (page.status !== "ok") throw new Error(`answered ${page.status}`);
    expect(page.turns[0]?.items.slice(1)).toEqual([
      {
        kind: "question",
        questions: [{ question: "Which made-up city?", answer: "Southtown" }],
        answered: "answered",
      },
      { kind: "plan", plan: "## First made-up plan", answered: "declined" },
      { kind: "plan", plan: "## Second made-up plan", answered: "approved" },
      { kind: "reply", text: "Off to Southtown." },
    ]);
  });
});

describe("Paging back through a Chat", () => {
  /** The cursor for the page before `page`, which the test needs there to be. */
  function cursor(page: ChatPage): string {
    if (page.status !== "ok" || page.before === null) throw new Error("no page before");
    return page.before;
  }

  it("joins its pages with no turn lost or repeated, back to the first turn, whose page has no cursor", async () => {
    const { server, workspace } = await boot();
    const { claude, terminal } = await startedClaude(server, workspace.id);
    await writeReadyMadeTranscript(terminal, "many_turns");

    const pages: string[][] = [];
    let page = await chat(server, claude.id);
    pages.unshift(prompts(page));
    while (page.status === "ok" && page.before !== null) {
      page = await chat(server, claude.id, page.before);
      pages.unshift(prompts(page));
    }

    expect(pages.length).toBeGreaterThanOrEqual(3);
    expect(pages.flat()).toEqual(
      Array.from({ length: 45 }, (_, i) => `made-up question ${i + 1}`),
    );
  });

  it("answers changed for a cursor its conversation's file no longer reaches: once the conversation moved on, or the file shrank", async () => {
    const { server, workspace } = await boot();
    const { claude, terminal } = await startedClaude(server, workspace.id);
    await writeReadyMadeTranscript(terminal, "many_turns");
    const old = cursor(await chat(server, claude.id));

    // A new conversation that starts just as the old one did, so only the cursor's
    // conversation tells them apart.
    terminal.run("clear");
    terminal.run("transcript many_turns");
    await say(terminal, "a message in the new conversation");
    expect(await chat(server, claude.id, old)).toEqual({ status: "changed" });

    const current = cursor(await chat(server, claude.id));
    terminal.run("shrink-transcript");
    await terminal.waitForOutput("claude-stub shrank transcript");
    expect(await chat(server, claude.id, current)).toEqual({ status: "changed" });
  });
});
