import { describe, expect, it } from "vitest";
import type { TranscriptPage } from "../src/shared/transcript-protocol.ts";
import { bootWithWorkspace as boot } from "./harness/boot.ts";
import {
  fakeClaudeConversation,
  misnameTranscriptPath,
  omitTranscriptPath,
  writeReadyMadeTranscript,
} from "./harness/fake-claude.ts";
import type { TestServer } from "./harness/instance.ts";
import { pollUntil } from "./harness/poll.ts";
import type { TerminalClient } from "./harness/terminal.ts";

// The Transcript route reads the Claude conversation a Claude Session runs now, through the
// path its Claude Code reported, and answers every case it can't show with a notice.

async function transcript(
  server: TestServer,
  sessionId: string,
  before?: string,
): Promise<TranscriptPage> {
  const query = before === undefined ? "" : `?before=${encodeURIComponent(before)}`;
  const response = await server.request(`/api/sessions/${sessionId}/transcript${query}`);
  expect(response.status).toBe(200);
  return (await response.json()) as TranscriptPage;
}

/** A Claude Session whose fake Claude Code has started and reported its conversation. */
async function startedClaude(server: TestServer, workspaceId: string) {
  const claude = await server.createClaudeSession(workspaceId);
  const terminal = await server.openTerminal(claude.id);
  await terminal.waitForOutput("claude-stub conversation:");
  return { claude, terminal };
}

async function say(terminal: TerminalClient, message: string): Promise<void> {
  terminal.run(message);
  await terminal.waitForOutput(`claude-stub heard: ${message}`);
}

describe("The Transcript route", () => {
  it("answers the latest turns of the conversation, the owner's messages and Claude's replies", async () => {
    const { server, workspace } = await boot();
    const { claude, terminal } = await startedClaude(server, workspace.id);
    await writeReadyMadeTranscript(terminal, "basic");
    await say(terminal, "what is left to do");

    const page = await transcript(server, claude.id);

    if (page.status !== "ok") throw new Error(`answered ${page.status}`);
    const last = page.turns.at(-1)?.items;
    expect(last).toEqual([
      { kind: "prompt", text: "what is left to do" },
      { kind: "reply", text: "Made-up reply to: what is left to do" },
    ]);
    const prompts = page.turns.flatMap((turn) =>
      turn.items.filter((item) => item.kind === "prompt").map((item) => item.text),
    );
    expect(prompts).toEqual([
      "Please tidy the made-up notes.",
      "And the second list?",
      "what is left to do",
    ]);
    // Bookkeeping, however long its line, is hidden; an entry type k-bench doesn't know shows raw.
    const raw = page.turns.flatMap((turn) => turn.items.filter((i) => i.kind === "raw"));
    expect(raw).toHaveLength(1);
    expect(raw[0]).toMatchObject({ json: expect.stringContaining("kb-unknown-entry") });
  });

  it("answers a conversation with no messages yet with no turns", async () => {
    const { server, workspace } = await boot();
    const { claude } = await startedClaude(server, workspace.id);

    expect(await transcript(server, claude.id)).toEqual({
      status: "ok",
      turns: [],
      before: null,
    });
  });

  it("answers a shell with its notice", async () => {
    const { server, workspace } = await boot();
    const shell = await server.createSession(workspace.id);

    expect(await transcript(server, shell.id)).toEqual({ status: "shell" });
  });

  it("asks for a restart when Claude Code reported no transcript, and reads it after one", async () => {
    const { instance, server, workspace } = await boot();
    omitTranscriptPath(instance.config.claudeProgram);
    const { claude, terminal } = await startedClaude(server, workspace.id);
    await say(terminal, "a message before the upgrade");

    expect(await transcript(server, claude.id)).toEqual({ status: "restart" });

    omitTranscriptPath(instance.config.claudeProgram, false);
    terminal.run("exit 0");
    await terminal.waitForEnded();
    expect((await server.post(`/api/sessions/${claude.id}/restart`)).status).toBe(200);
    await (await server.openTerminal(claude.id)).waitForOutput(
      "claude-stub conversation:",
    );

    const page = await transcript(server, claude.id);
    if (page.status !== "ok") throw new Error(`answered ${page.status}`);
    expect(page.turns[0]?.items[0]).toEqual({
      kind: "prompt",
      text: "a message before the upgrade",
    });
  });

  it("doesn't follow a reported transcript that isn't named for the conversation", async () => {
    const { instance, server, workspace } = await boot();
    misnameTranscriptPath(instance.config.claudeProgram);
    const { claude, terminal } = await startedClaude(server, workspace.id);
    expect(fakeClaudeConversation(terminal)).toBeDefined();

    expect(await transcript(server, claude.id)).toEqual({ status: "restart" });
  });

  it("reads only the new conversation after a /clear", async () => {
    const { server, workspace } = await boot();
    const { claude, terminal } = await startedClaude(server, workspace.id);
    await say(terminal, "said before the clear");
    const before = fakeClaudeConversation(terminal);
    terminal.run("clear");
    await pollUntil(() => fakeClaudeConversation(terminal) !== before, {
      description: "the conversation to change",
    });
    await say(terminal, "said after the clear");

    const prompts = await pollUntil(
      async () => {
        const page = await transcript(server, claude.id);
        const prompts =
          page.status === "ok"
            ? page.turns.flatMap((turn) =>
                turn.items.filter((i) => i.kind === "prompt").map((i) => i.text),
              )
            : [];
        return prompts.includes("said after the clear") && prompts;
      },
      { description: "the Transcript to show the new conversation" },
    );
    expect(prompts).toEqual(["said after the clear"]);
  });
});

describe("A Transcript's tool calls", () => {
  it("answers thinking and each tool call with its input and result, in the turn they answer", async () => {
    const { server, workspace } = await boot();
    const { claude, terminal } = await startedClaude(server, workspace.id);
    await writeReadyMadeTranscript(terminal, "tools");

    const page = await transcript(server, claude.id);

    if (page.status !== "ok") throw new Error(`answered ${page.status}`);
    // Tool results, recorded as user entries, stay in the turn of the call they answer; the
    // thinking Claude Code kept no text of, bookkeeping and the subagent's own conversation
    // don't show; an unknown entry type and a line that isn't JSON come back raw.
    expect(page.turns).toHaveLength(1);
    expect(page.turns[0]?.items).toEqual([
      { kind: "prompt", text: "Please check the made-up project." },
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
        input: { form: "json", json: '{\n  "file_path": "/project/missing.txt"\n}' },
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
      { kind: "raw", json: expect.stringContaining("kb-unknown-tool-entry") },
      { kind: "raw", json: expect.stringContaining("this made-up line is cut off") },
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

describe("Paging back through a Transcript", () => {
  /** The prompts of a page's turns, in order. */
  function prompts(page: TranscriptPage): string[] {
    if (page.status !== "ok") throw new Error(`answered ${page.status}`);
    return page.turns.flatMap((turn) =>
      turn.items.filter((item) => item.kind === "prompt").map((item) => item.text),
    );
  }

  /** The cursor for the page before `page`, which the test needs there to be. */
  function cursor(page: TranscriptPage): string {
    if (page.status !== "ok" || page.before === null) throw new Error("no page before");
    return page.before;
  }

  it("joins its pages with no turn lost or repeated, back to the first turn, whose page has no cursor", async () => {
    const { server, workspace } = await boot();
    const { claude, terminal } = await startedClaude(server, workspace.id);
    await writeReadyMadeTranscript(terminal, "many_turns");

    const pages: string[][] = [];
    let page = await transcript(server, claude.id);
    pages.unshift(prompts(page));
    while (page.status === "ok" && page.before !== null) {
      page = await transcript(server, claude.id, page.before);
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
    const old = cursor(await transcript(server, claude.id));

    // A new conversation that starts just as the old one did, so only the cursor's
    // conversation tells them apart.
    terminal.run("clear");
    terminal.run("transcript many_turns");
    await say(terminal, "a message in the new conversation");
    expect(await transcript(server, claude.id, old)).toEqual({ status: "changed" });

    const current = cursor(await transcript(server, claude.id));
    terminal.run("shrink-transcript");
    await terminal.waitForOutput("claude-stub shrank transcript");
    expect(await transcript(server, claude.id, current)).toEqual({ status: "changed" });
  });
});
