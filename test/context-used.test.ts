import { describe, expect, it } from "vitest";
import type { SessionState } from "../src/shared/state-protocol.ts";
import { runFakeStatusLine } from "./harness/fake-claude.ts";
import { createTestInstance, type State, type TestServer } from "./harness/instance.ts";
import { pollUntil } from "./harness/poll.ts";
import { tmuxSessionNames, typeIntoSession } from "./harness/tmux.ts";

// k-bench learns each Claude Session's Model and Context used from the status line it sets
// for every Claude Session, the same one that reports the Usage limits. The fake Claude
// Code's `statusline <json>` runs that status line as Claude Code does (see fake-claude.sh).

/** Long enough that the state feed never polls in a test: every snapshot was pushed. */
const NO_POLL = { statePollMs: 600_000 };

async function boot() {
  const instance = createTestInstance();
  const server = await instance.start(NO_POLL);
  const folder = instance.makeFolder("project");
  const workspace = await server.createWorkspace({ folder });
  return { instance, server, workspace };
}

/** A started Claude Session's terminal. */
async function claudeTerminal(server: TestServer, workspaceId: string) {
  const session = await server.createClaudeSession(workspaceId);
  const terminal = await server.openTerminal(session.id);
  await terminal.waitForOutput("claude-stub ready");
  return { session, terminal };
}

/**
 * A status line input carrying the Model and the context window, as Claude Code sends it,
 * and no `rate_limits` unless given.
 */
function report(input: {
  /** The Claude conversation's ID, Claude Code's `session_id`. */
  conversation?: string;
  model?: string;
  used?: number | null;
  tokens?: number;
  window?: number;
  rateLimits?: object;
}) {
  return JSON.stringify({
    ...(input.conversation === undefined ? {} : { session_id: input.conversation }),
    ...(input.model === undefined ? {} : { model: { display_name: input.model } }),
    context_window: {
      ...(input.tokens === undefined ? {} : { total_input_tokens: input.tokens }),
      ...(input.window === undefined ? {} : { context_window_size: input.window }),
      ...(input.used === undefined ? {} : { used_percentage: input.used }),
    },
    ...(input.rateLimits ? { rate_limits: input.rateLimits } : {}),
  });
}

/** A Session in a state, by id. */
function sessionIn(state: State, id: string): SessionState | undefined {
  return state.workspaces.flatMap((w) => w.sessions).find((s) => s.id === id);
}

describe("A Claude Session's Model and Context used", () => {
  it("show what its status line last reported, on that Session only, pushed at once, without Usage limits", async () => {
    const { server, workspace } = await boot();
    const first = await claudeTerminal(server, workspace.id);
    const second = await claudeTerminal(server, workspace.id);
    const shell = await server.createSession(workspace.id);
    const events = await server.openEvents();
    const before = await events.waitForSnapshot(() => true, "the first snapshot");
    expect(sessionIn(before, first.session.id)?.report).toBeNull();

    await runFakeStatusLine(
      first.terminal,
      report({ model: "Opus 5.5", used: 42, tokens: 84_000, window: 200_000 }),
    );
    const read = await events.waitForSnapshot(
      (state) => sessionIn(state, first.session.id)?.report != null,
      "the report",
    );

    expect(sessionIn(read, first.session.id)?.report).toEqual({
      model: "Opus 5.5",
      contextUsed: 42,
      tokensUsed: 84_000,
      contextWindow: 200_000,
    });
    expect(sessionIn(read, second.session.id)?.report).toBeNull();
    expect(sessionIn(read, shell.id)?.report).toBeNull();
    expect(read.usageLimits).toEqual({ fiveHour: null, weekly: null });
  });

  it("come with the Usage limits in one report, and a later report without Usage limits leaves them alone", async () => {
    const { server, workspace } = await boot();
    const { session, terminal } = await claudeTerminal(server, workspace.id);
    const rateLimits = {
      five_hour: { used_percentage: 42, resets_at: 1_900_000_000 },
      seven_day: { used_percentage: 7, resets_at: 1_900_300_000 },
    };

    await runFakeStatusLine(
      terminal,
      report({
        model: "Opus 5.5",
        used: 10,
        tokens: 20_000,
        window: 200_000,
        rateLimits,
      }),
    );
    const both = await pollUntil(
      async () => {
        const now = await server.state();
        return sessionIn(now, session.id)?.report && now.usageLimits.weekly
          ? now
          : undefined;
      },
      { description: "the report and the Usage limits" },
    );
    expect(both.usageLimits.fiveHour?.usedPercentage).toBe(42);
    expect(both.usageLimits.weekly?.usedPercentage).toBe(7);

    await runFakeStatusLine(
      terminal,
      report({ model: "Sonnet 5", used: 30, tokens: 60_000, window: 200_000 }),
    );
    const later = await pollUntil(
      async () => {
        const now = await server.state();
        return sessionIn(now, session.id)?.report?.model === "Sonnet 5" ? now : undefined;
      },
      { description: "the report without Usage limits" },
    );

    expect(sessionIn(later, session.id)?.report?.contextUsed).toBe(30);
    expect(later.usageLimits).toEqual(both.usageLimits);
  });

  it("keep a field a report leaves out or sends malformed, ignore a wholly malformed report, and the Session keeps running", async () => {
    const { server, workspace } = await boot();
    const { session, terminal } = await claudeTerminal(server, workspace.id);
    const other = await claudeTerminal(server, workspace.id);
    await runFakeStatusLine(
      terminal,
      report({ model: "Opus 5.5", used: 42, tokens: 84_000, window: 200_000 }),
    );
    await pollUntil(async () => sessionIn(await server.state(), session.id)?.report, {
      description: "the first report",
    });

    // Before a new process's first reply, such as after a restart that resumes, Claude Code
    // sends `used_percentage` as null and no tokens.
    await runFakeStatusLine(
      terminal,
      report({ model: "Sonnet 5", used: null, tokens: 0, window: 200_000 }),
    );
    await pollUntil(
      async () =>
        sessionIn(await server.state(), session.id)?.report?.model === "Sonnet 5" ||
        undefined,
      { description: "the report with no share used" },
    );
    await runFakeStatusLine(
      terminal,
      JSON.stringify({
        model: { display_name: 5 },
        context_window: { used_percentage: "lots" },
      }),
    );
    await runFakeStatusLine(terminal, "not JSON at all");
    // A later report from another Session, so the bad ones are surely taken first.
    await runFakeStatusLine(other.terminal, report({ model: "Haiku 5" }));
    const state = await pollUntil(
      async () => {
        const now = await server.state();
        return sessionIn(now, other.session.id)?.report ? now : undefined;
      },
      { description: "the other Session's report" },
    );

    expect(sessionIn(state, session.id)?.report).toEqual({
      model: "Sonnet 5",
      contextUsed: 42,
      tokensUsed: 84_000,
      contextWindow: 200_000,
    });
    terminal.run("still here?");
    await terminal.waitForOutput("claude-stub heard: still here?");
  });

  it("empty when the Session starts a new Claude conversation, as `/clear` does, until it reports a share", async () => {
    const { server, workspace } = await boot();
    const { session, terminal } = await claudeTerminal(server, workspace.id);
    await runFakeStatusLine(
      terminal,
      report({
        conversation: "first",
        model: "Opus 5.5",
        used: 42,
        tokens: 84_000,
        window: 200_000,
      }),
    );
    await pollUntil(async () => sessionIn(await server.state(), session.id)?.report, {
      description: "the first conversation's report",
    });

    // After `/clear`, Claude Code reports the new conversation before its first reply.
    await runFakeStatusLine(
      terminal,
      report({ conversation: "second", model: "Opus 5.5", used: null, window: 200_000 }),
    );
    const cleared = await pollUntil(
      async () => {
        const now = sessionIn(await server.state(), session.id)?.report;
        return now?.contextUsed === null ? now : undefined;
      },
      { description: "Context used to empty" },
    );

    expect(cleared).toEqual({
      model: "Opus 5.5",
      contextUsed: null,
      tokensUsed: null,
      contextWindow: 200_000,
    });
  });

  it("take a report made while k-bench was down by a Session that has stopped since", async () => {
    const { instance, server, workspace } = await boot();
    const { session } = await claudeTerminal(server, workspace.id);
    await server.stop();

    // Claude Code redraws its status line one last time, then exits, before k-bench is back.
    const socket = instance.config.tmuxSocket;
    typeIntoSession(
      socket,
      session.id,
      `statusline ${report({ model: "Opus 5.5", used: 42 })}`,
    );
    typeIntoSession(socket, session.id, "exit 0");
    await pollUntil(
      () => !tmuxSessionNames(socket).includes(`kb-${session.id}`) || undefined,
      {
        description: "the Session's pane to go",
      },
    );
    const restarted = await instance.start(NO_POLL);

    const now = await pollUntil(
      async () => {
        const state = sessionIn(await restarted.state(), session.id);
        return state?.report ? state : undefined;
      },
      { description: "the report made before the Session stopped" },
    );
    expect(now.status).toBe("stopped");
    expect(now.report).toMatchObject({ model: "Opus 5.5", contextUsed: 42 });
  });

  it("survive a server restart, take a report made while k-bench was down, and stay while the Session is Stopped", async () => {
    const { instance, server, workspace } = await boot();
    const { session, terminal } = await claudeTerminal(server, workspace.id);
    await runFakeStatusLine(
      terminal,
      report({ model: "Opus 5.5", used: 42, tokens: 84_000, window: 200_000 }),
    );
    await pollUntil(async () => sessionIn(await server.state(), session.id)?.report, {
      description: "the report",
    });
    await server.stop();

    typeIntoSession(
      instance.config.tmuxSocket,
      session.id,
      `statusline ${report({ used: 55, tokens: 110_000 })}`,
    );
    const restarted = await instance.start(NO_POLL);
    const expected = {
      model: "Opus 5.5",
      contextUsed: 55,
      tokensUsed: 110_000,
      contextWindow: 200_000,
    };
    await pollUntil(
      async () =>
        sessionIn(await restarted.state(), session.id)?.report?.contextUsed === 55 ||
        undefined,
      { description: "the report made while k-bench was down" },
    );

    const reopened = await restarted.openTerminal(session.id);
    reopened.run("exit 0");
    const stopped = await pollUntil(
      async () => {
        const now = sessionIn(await restarted.state(), session.id);
        return now?.status === "stopped" ? now : undefined;
      },
      { description: "the Session to stop" },
    );
    expect(stopped.report).toEqual(expected);
  });
});

describe("The owner's Usage limits", () => {
  it("keep the most used of a window when an idle Claude Session redraws its status line with an older reading", async () => {
    const { server, workspace } = await boot();
    const active = await claudeTerminal(server, workspace.id);
    const idle = await claudeTerminal(server, workspace.id);
    const limits = (fiveHour: number, resetsAt = 1_900_000_000) => ({
      five_hour: { used_percentage: fiveHour, resets_at: resetsAt },
      seven_day: { used_percentage: 36, resets_at: 1_900_300_000 },
    });
    /** Runs a Session's status line and waits until k-bench has taken it. */
    const redraw = async (
      who: { session: { id: string }; terminal: Parameters<typeof runFakeStatusLine>[0] },
      used: number,
      rateLimits: object,
    ) => {
      await runFakeStatusLine(who.terminal, report({ used, rateLimits }));
      return pollUntil(
        async () => {
          const now = await server.state();
          return sessionIn(now, who.session.id)?.report?.contextUsed === used
            ? now
            : undefined;
        },
        { description: `the reading with Context used ${used}` },
      );
    };

    await redraw(idle, 1, limits(2));
    await redraw(active, 2, limits(40));
    // Claude Code redraws an idle Session's status line on its refresh interval, with the
    // Usage limits as they were at that Session's own last reply.
    const afterIdle = await redraw(idle, 3, limits(2));
    expect(afterIdle.usageLimits.fiveHour?.usedPercentage).toBe(40);

    // And once the window has reset: the idle Session still has the last window's reading.
    await redraw(active, 4, limits(1, 1_900_018_000));
    const afterReset = await redraw(idle, 5, limits(2));
    expect(afterReset.usageLimits.fiveHour).toMatchObject({
      usedPercentage: 1,
      resetsAt: 1_900_018_000_000,
    });
  });
});
