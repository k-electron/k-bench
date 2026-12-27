import { describe, expect, it } from "vitest";
import type { InstanceConfig } from "../src/server/config.ts";
import type { SessionActivity } from "../src/shared/state-protocol.ts";
import { showPromptBox } from "./harness/fake-claude.ts";
import { createTestInstance, type State, type TestServer } from "./harness/instance.ts";
import { send } from "./harness/open-chat.ts";
import { pollUntil } from "./harness/poll.ts";
import {
  allowOptionChanges,
  attachedClientCount,
  failOptionChanges,
  typeIntoSession,
} from "./harness/tmux.ts";

// A Claude Session is Working while Claude Code is in a turn, Waiting while it asks the
// owner something, and Idle once the turn ends. The fake Claude Code runs k-bench's hooks as
// Claude Code does: a message starts a turn and ends it once answered, `think` starts one
// and holds it, and its other commands ask and answer (see fake-claude.sh).

/**
 * Long enough that the state feed's poll never runs during a test, so a snapshot that
 * arrives was pushed when the state changed.
 */
const NO_POLL = { statePollMs: 600_000 };

async function boot(options = {}, config: Partial<InstanceConfig> = {}) {
  const instance = createTestInstance(config);
  const server = await instance.start(options);
  const workspace = await server.createWorkspace({
    folder: instance.makeFolder("project"),
  });
  return { instance, server, workspace };
}

/** A quiet time short enough for a test, yet well over tmux's one-second activity clock. */
const QUICK_SETTLE = { workingQuietMs: 2_000 };

/** Every state the Session is read in, read again and again, until `done`. */
async function activitiesUntil(
  server: TestServer,
  sessionId: string,
  done: () => boolean,
): Promise<Set<SessionActivity | null | undefined>> {
  const seen = new Set<SessionActivity | null | undefined>();
  await pollUntil(
    async () => {
      seen.add(activityOf(await server.state(), sessionId));
      return done();
    },
    { description: "the end of the reads" },
  );
  return seen;
}

function activityOf(state: State, sessionId: string) {
  return state.workspaces.flatMap((w) => w.sessions).find((s) => s.id === sessionId)
    ?.activity;
}

async function waitForActivity(
  server: TestServer,
  sessionId: string,
  activity: SessionActivity,
): Promise<void> {
  await pollUntil(async () => activityOf(await server.state(), sessionId) === activity, {
    description: `the Session ${activity}`,
  });
}

/**
 * A Claude Session whose turn has just ended, and whose Claude Code has started on a queued
 * message by itself. Nothing has read its state since.
 */
async function bootOnQueuedTurn(options = {}, config: Partial<InstanceConfig> = {}) {
  const { instance, server, workspace } = await boot(options, config);
  showPromptBox(instance.config.claudeProgram);
  const claude = await server.createClaudeSession(workspace.id);
  const terminal = await server.openTerminal(claude.id);
  await terminal.waitForOutput("made-up mode on");
  await send(server, claude.id, "think");
  await waitForActivity(server, claude.id, "working");
  await send(server, claude.id, "one more thing");
  await send(server, claude.id, "finish");
  await terminal.waitForOutput("claude-stub finished");
  return { instance, server, claude };
}

describe("A Claude Session's state", () => {
  it("is Idle when launched, Working in a turn and Idle once it is answered, each pushed at once", async () => {
    const { server, workspace } = await boot(NO_POLL);
    const claude = await server.createClaudeSession(workspace.id);
    const terminal = await server.openTerminal(claude.id);
    await terminal.waitForOutput("claude-stub ready");
    const events = await server.openEvents();
    await events.waitForSnapshot(
      (state) => activityOf(state, claude.id) === "idle",
      "the launched Session Idle",
    );

    terminal.run("think");
    await events.waitForSnapshot(
      (state) => activityOf(state, claude.id) === "working",
      "the Session Working once a turn starts",
    );

    terminal.run("a message");
    await terminal.waitForOutput("claude-stub heard: a message");
    await events.waitForSnapshot(
      (state) => activityOf(state, claude.id) === "idle",
      "the Session Idle once its turn is answered",
    );
  });

  it("is Working when Claude Code starts on a queued message by itself, and Idle once that turn ends", async () => {
    const { instance, server, workspace } = await boot();
    showPromptBox(instance.config.claudeProgram);
    const claude = await server.createClaudeSession(workspace.id);
    const terminal = await server.openTerminal(claude.id);
    await terminal.waitForOutput("made-up mode on");
    // No Chat is open: this only types into the terminal.
    await send(server, claude.id, "think");
    await waitForActivity(server, claude.id, "working");
    await send(server, claude.id, "one more thing");
    await send(server, claude.id, "finish");
    await terminal.waitForOutput("claude-stub finished");

    await waitForActivity(server, claude.id, "working");

    await send(server, claude.id, "finish");
    await waitForActivity(server, claude.id, "idle");
    // The conversation still holds the queued message, whose turn is over.
    for (let read = 0; read < 5; read++) {
      expect(activityOf(await server.state(), claude.id)).toBe("idle");
    }
  });

  it("is Working in every one of many reads at once, when Claude Code starts on a queued message", async () => {
    const { server, claude } = await bootOnQueuedTurn(NO_POLL);

    const states = await Promise.all(Array.from({ length: 10 }, () => server.state()));

    expect(states.map((state) => activityOf(state, claude.id))).toEqual(
      states.map(() => "working"),
    );
  });

  it("stays Idle once a queued message's turn has settled, however often it is read", async () => {
    const { server, claude } = await bootOnQueuedTurn(NO_POLL, QUICK_SETTLE);
    await waitForActivity(server, claude.id, "working");

    // The owner interrupts the turn, which no hook reports.
    await waitForActivity(server, claude.id, "idle");

    for (let read = 0; read < 5; read++) {
      expect(activityOf(await server.state(), claude.id)).toBe("idle");
    }
  });

  it("is Working on a queued message at the next read, when tmux refused to be told at the last", async () => {
    const { instance, server, claude } = await bootOnQueuedTurn(NO_POLL);
    failOptionChanges(instance.config.tmuxSocket);
    expect((await server.request("/api/state")).status).toBe(500);
    allowOptionChanges(instance.config.tmuxSocket);

    expect(activityOf(await server.state(), claude.id)).toBe("working");
  });

  it("is Idle in a new conversation", async () => {
    const { server, workspace } = await boot();
    const claude = await server.createClaudeSession(workspace.id);
    const terminal = await server.openTerminal(claude.id);
    terminal.run("think");
    await pollUntil(
      async () => activityOf(await server.state(), claude.id) === "working",
    );

    terminal.run("clear");

    await pollUntil(async () => activityOf(await server.state(), claude.id) === "idle", {
      description: "the Session Idle in its new conversation",
    });
  });

  it("is Waiting while Claude Code asks permission, even once viewed, and Working once answered", async () => {
    const { instance, server, workspace } = await boot();
    const socket = instance.config.tmuxSocket;
    const claude = await server.createClaudeSession(workspace.id);
    await waitForActivity(server, claude.id, "idle");
    // Typed with no terminal attached, so no key of the owner's answers the prompt.
    typeIntoSession(socket, claude.id, "think");
    await waitForActivity(server, claude.id, "working");

    typeIntoSession(socket, claude.id, "ask-permission");
    await waitForActivity(server, claude.id, "waiting");

    const terminal = await server.openTerminal(claude.id);
    await pollUntil(() => attachedClientCount(socket, claude.id) === 1);
    expect(activityOf(await server.state(), claude.id)).toBe("waiting");

    typeIntoSession(socket, claude.id, "answer");
    await waitForActivity(server, claude.id, "working");
    terminal.close();
  });

  it("is Waiting while Claude Code asks a question, and Working once the owner sends it a key", async () => {
    const { instance, server, workspace } = await boot();
    const socket = instance.config.tmuxSocket;
    const claude = await server.createClaudeSession(workspace.id);
    const terminal = await server.openTerminal(claude.id);
    await terminal.waitForOutput("claude-stub ready");
    // Each line the stub prints says the hooks for it have run.
    typeIntoSession(socket, claude.id, "think");
    await terminal.waitForOutput("claude-stub thinking");
    // Another tool is running, which isn't a question.
    expect(activityOf(await server.state(), claude.id)).toBe("working");
    typeIntoSession(socket, claude.id, "ask-question");
    await terminal.waitForOutput("claude-stub asking a question");
    expect(activityOf(await server.state(), claude.id)).toBe("waiting");

    // The owner picks an option, which no hook reports when it denies the tool.
    terminal.type("1");

    await waitForActivity(server, claude.id, "working");
  });

  it("stays Waiting through mouse reports and the terminal's automatic answers, until a key", async () => {
    const { instance, server, workspace } = await boot();
    const socket = instance.config.tmuxSocket;
    const claude = await server.createClaudeSession(workspace.id);
    const terminal = await server.openTerminal(claude.id);
    await terminal.waitForOutput("claude-stub ready");
    typeIntoSession(socket, claude.id, "think");
    typeIntoSession(socket, claude.id, "ask-permission");
    await terminal.waitForOutput("claude-stub asking permission");

    // A click, as SGR and as legacy mouse reports, then an answer to a query of tmux's.
    terminal.type("\x1b[<0;5;5M\x1b[<0;5;5m");
    terminal.type("\x1b[M !!");
    terminal.type("\x1b[?1;2c", { automatic: true });

    let spellOver = false;
    // biome-ignore lint/style/noRestrictedGlobals: proving they don't end Waiting means reading for long enough that one that did would show; there is no outcome to wait for.
    setTimeout(() => {
      spellOver = true;
    }, 1_000);
    const seen = await activitiesUntil(server, claude.id, () => spellOver);
    expect(seen).toEqual(new Set(["waiting"]));

    terminal.type("1");

    await waitForActivity(server, claude.id, "working");
  });

  it("is Waiting while a subagent asks permission, and unchanged by a subagent's tool use and finish", async () => {
    const { instance, server, workspace } = await boot();
    const socket = instance.config.tmuxSocket;
    const claude = await server.createClaudeSession(workspace.id);
    const terminal = await server.openTerminal(claude.id);
    await terminal.waitForOutput("claude-stub ready");
    typeIntoSession(socket, claude.id, "think");
    await terminal.waitForOutput("claude-stub thinking");

    // A prompt needs the owner, whichever agent asked.
    typeIntoSession(socket, claude.id, "subagent-ask-permission");
    await terminal.waitForOutput("claude-stub subagent asking permission");
    expect(activityOf(await server.state(), claude.id)).toBe("waiting");

    typeIntoSession(socket, claude.id, "subagent-stop");
    await terminal.waitForOutput("claude-stub subagent finished");

    expect(activityOf(await server.state(), claude.id)).toBe("waiting");
  });

  it("is reported by hooks that add nothing to the Claude conversation", async () => {
    const { server, workspace } = await boot();
    const claude = await server.createClaudeSession(workspace.id);
    const terminal = await server.openTerminal(claude.id);

    terminal.run("clear");
    terminal.run("a message");
    // The stub reports a hook's output before it answers the message it ran for.
    await terminal.waitForOutput("claude-stub heard: a message");

    expect(terminal.output).not.toContain("claude-stub context:");
  });

  it("stays Working while Claude Code keeps printing, and settles to Idle once it goes quiet", async () => {
    const { instance, server, workspace } = await boot({}, QUICK_SETTLE);
    const socket = instance.config.tmuxSocket;
    const claude = await server.createClaudeSession(workspace.id);
    const terminal = await server.openTerminal(claude.id);
    typeIntoSession(socket, claude.id, "think");
    await waitForActivity(server, claude.id, "working");

    // Prints for well past the quiet time, with the state read all the while.
    typeIntoSession(socket, claude.id, "print 6");
    const seen = await activitiesUntil(server, claude.id, () =>
      terminal.output.includes("claude-stub printed"),
    );
    expect(seen).toEqual(new Set(["working"]));

    await waitForActivity(server, claude.id, "idle");
  });

  it("stays Idle once settled, when Claude Code prints again with no new turn", async () => {
    const { instance, server, workspace } = await boot({}, QUICK_SETTLE);
    const socket = instance.config.tmuxSocket;
    const claude = await server.createClaudeSession(workspace.id);
    const terminal = await server.openTerminal(claude.id);
    typeIntoSession(socket, claude.id, "think");
    await waitForActivity(server, claude.id, "working");
    // The owner interrupts the turn, which no hook reports.
    await waitForActivity(server, claude.id, "idle");

    // One of the redraws Claude Code makes now and then between turns.
    typeIntoSession(socket, claude.id, "print 1");
    const seen = await activitiesUntil(server, claude.id, () =>
      terminal.output.includes("claude-stub printed"),
    );

    expect(seen).toEqual(new Set(["idle"]));
    expect(activityOf(await server.state(), claude.id)).toBe("idle");
  });

  it("stays Waiting through a quiet spell", async () => {
    const { instance, server, workspace } = await boot({}, QUICK_SETTLE);
    const socket = instance.config.tmuxSocket;
    const claude = await server.createClaudeSession(workspace.id);
    typeIntoSession(socket, claude.id, "think");
    typeIntoSession(socket, claude.id, "ask-permission");
    await waitForActivity(server, claude.id, "waiting");

    let spellOver = false;
    // biome-ignore lint/style/noRestrictedGlobals: proving it never settles means reading it all through a spell longer than the quiet time; there is no outcome to wait for.
    setTimeout(() => {
      spellOver = true;
    }, 2 * QUICK_SETTLE.workingQuietMs);
    const seen = await activitiesUntil(server, claude.id, () => spellOver);

    expect(seen).toEqual(new Set(["waiting"]));
  });

  it("is not reported for a shell or a Stopped Session", async () => {
    const { server, workspace } = await boot();
    const shell = await server.createSession(workspace.id);
    const claude = await server.createClaudeSession(workspace.id);
    const terminal = await server.openTerminal(claude.id);
    terminal.run("think");
    await pollUntil(
      async () => activityOf(await server.state(), claude.id) === "working",
    );

    terminal.run("exit 0");
    await terminal.waitForEnded();

    const state = await server.state();
    expect(activityOf(state, claude.id)).toBeNull();
    expect(activityOf(state, shell.id)).toBeNull();
  });
});
