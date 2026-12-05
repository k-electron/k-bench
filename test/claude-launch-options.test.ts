import { describe, expect, it } from "vitest";
import { bootWithWorkspace as boot } from "./harness/boot.ts";
import { fakeClaudeArgs, fakeClaudeSettings } from "./harness/fake-claude.ts";
import {
  createTestInstance,
  otherSessions,
  type TestServer,
} from "./harness/instance.ts";
import { writeOldStore } from "./harness/old-store.ts";
import { pollUntil } from "./harness/poll.ts";

// What reaches Claude Code is the contract with it (ADR-0005), so these tests read the flags,
// the settings and the environment the stub (test/harness/fake-claude.sh) was started with.

const FOCUS_SETTINGS = { theme: "dark", viewMode: "focus", tui: "fullscreen" };

/** The stub's arguments begin `--session-id <conversation ID>`; the flags are what follows. */
const SESSION_ID_ARGS = 2;

function flagsAfterSessionId(args: string[]): string[] {
  return args.slice(SESSION_ID_ARGS);
}

/** Launches a Claude Session with the options and returns what the stub was started with. */
async function launch(
  server: TestServer,
  workspaceId: string,
  claude: Record<string, unknown>,
) {
  const session = await server.createClaudeSession(workspaceId, { claude });
  const terminal = await server.openTerminal(session.id);
  const args = await fakeClaudeArgs(terminal);
  return {
    session,
    terminal,
    flags: flagsAfterSessionId(args),
    settings: await fakeClaudeSettings(terminal),
    advisorDisabled: terminal.output.includes("advisor tool disabled: 1"),
  };
}

const DEFAULTS = { model: "default", effort: "default", advisor: "default" };

describe("Launch options", () => {
  it("add no flag or setting for Default; the settings carry only the dark theme", async () => {
    const { server, workspace } = await boot();

    const { flags, settings, advisorDisabled } = await launch(server, workspace.id, {
      ...DEFAULTS,
      focusView: false,
    });

    expect(flags).toEqual([]);
    expect(settings).toEqual({ theme: "dark" });
    expect(advisorDisabled).toBe(false);
  });

  it("pass an explicit model, effort and advisor as flags", async () => {
    const { server, workspace } = await boot();

    const { flags, advisorDisabled } = await launch(server, workspace.id, {
      model: "opus",
      effort: "xhigh",
      advisor: "sonnet",
      focusView: false,
    });

    expect(flags).toEqual([
      "--model",
      "opus",
      "--effort",
      "xhigh",
      "--advisor",
      "sonnet",
    ]);
    expect(advisorDisabled).toBe(false);
  });

  it("turn the advisor off with the environment, not a flag", async () => {
    const { server, workspace } = await boot();

    const { flags, advisorDisabled } = await launch(server, workspace.id, {
      ...DEFAULTS,
      advisor: "off",
      focusView: false,
    });

    expect(advisorDisabled).toBe(true);
    expect(flags).toEqual([]);
  });

  it("start Focus view with both settings, and nothing else", async () => {
    const { server, workspace } = await boot();

    const { flags, settings } = await launch(server, workspace.id, {
      ...DEFAULTS,
      focusView: true,
    });

    expect(flags).toEqual([]);
    expect(settings).toEqual(FOCUS_SETTINGS);
  });

  it("are refused when a value is unknown, naming the field, and create no Session", async () => {
    const { server, workspace } = await boot();
    const valid = { ...DEFAULTS, focusView: false };
    const refused: Array<[string, Record<string, unknown>]> = [
      ["claude.model", { ...valid, model: "gpt-9" }],
      ["claude.effort", { ...valid, effort: "extreme" }],
      // Haiku is a model, not an advisor.
      ["claude.advisor", { ...valid, advisor: "haiku" }],
      ["claude.focusView", { ...valid, focusView: "yes" }],
    ];

    for (const [field, claude] of refused) {
      const response = await server.post(`/api/workspaces/${workspace.id}/sessions`, {
        claude,
      });
      expect(response.status, field).toBe(422);
      expect(((await response.json()) as { error: string }).error, field).toContain(
        field,
      );
    }

    expect(otherSessions((await server.state()).workspaces[0])).toEqual([]);
  });

  it("survive a k-bench restart: the Session started again launches with them", async () => {
    const { instance, server, workspace } = await boot();
    const first = await launch(server, workspace.id, {
      model: "haiku",
      effort: "low",
      advisor: "off",
      focusView: true,
    });
    await server.stop();
    const restarted = await instance.start();
    // The Session outlived the server; now Claude Code quits, and the Session is restarted.
    const terminal = await restarted.openTerminal(first.session.id);
    terminal.run("exit 0");
    await pollUntil(
      async () =>
        otherSessions((await restarted.state()).workspaces[0])[0]?.status === "stopped",
      { description: "the Session to be Stopped" },
    );

    const response = await restarted.post(`/api/sessions/${first.session.id}/restart`);

    expect(response.status).toBe(200);
    // Nothing was typed, so the resume found no conversation and a fresh start followed.
    const again = await restarted.openTerminal(first.session.id);
    expect(flagsAfterSessionId(await fakeClaudeArgs(again))).toEqual([
      "--model",
      "haiku",
      "--effort",
      "low",
    ]);
    expect(await fakeClaudeSettings(again)).toEqual(FOCUS_SETTINGS);
    expect(again.output).toContain("advisor tool disabled: 1");
  });

  it("of a Claude Session the owner made are kept through an upgrade", async () => {
    const instance = createTestInstance();
    const folder = instance.makeFolder("project");
    writeOldStore(
      instance,
      4,
      `
      ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'shell';
      ALTER TABLE sessions ADD COLUMN conversation_id TEXT;
      ALTER TABLE sessions ADD COLUMN launch_options TEXT;
      CREATE TABLE claude_last_launch_options (id INTEGER PRIMARY KEY CHECK (id = 1), options TEXT NOT NULL);
      INSERT INTO workspaces VALUES ('w1', 'project', '${folder}', 0);
      INSERT INTO sessions VALUES ('s1', 'w1', 'plan', 1, 'claude',
        '11111111-1111-4111-8111-111111111111',
        '{"model":"sonnet","effort":"low","advisor":"default","focusView":false}');
    `,
    );
    const server = await instance.start();

    await server.post("/api/sessions/s1/restart");
    const terminal = await server.openTerminal("s1");

    // `--resume <conversation ID>` finds nothing, so a fresh start with the same ID follows.
    expect(flagsAfterSessionId(await fakeClaudeArgs(terminal))).toEqual([
      "--model",
      "sonnet",
      "--effort",
      "low",
    ]);
  });
});
