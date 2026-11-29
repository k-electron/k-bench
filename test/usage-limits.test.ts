import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { UsageLimits } from "../src/shared/state-protocol.ts";
import { fakeClaudeStatusLineSetting, runFakeStatusLine } from "./harness/fake-claude.ts";
import { createTestInstance, type State, type TestServer } from "./harness/instance.ts";
import { pollUntil } from "./harness/poll.ts";
import { typeIntoSession } from "./harness/tmux.ts";

// k-bench learns the owner's Usage limits from Claude Code's status line, which it sets for
// every Claude Session and which then runs the owner's own. The fake Claude Code's
// `statusline <json>` runs that status line as Claude Code does (see fake-claude.sh).

/** Long enough that the state feed never polls in a test: every snapshot was pushed. */
const NO_POLL = { statePollMs: 600_000 };

async function boot() {
  const instance = createTestInstance();
  const server = await instance.start(NO_POLL);
  const folder = instance.makeFolder("project");
  const workspace = await server.createWorkspace({ folder });
  return { instance, server, workspace, folder };
}

/** A started Claude Session's terminal. */
async function claudeTerminal(server: TestServer, workspaceId: string) {
  const session = await server.createClaudeSession(workspaceId);
  const terminal = await server.openTerminal(session.id);
  await terminal.waitForOutput("claude-stub ready");
  return { session, terminal };
}

/** A status line input carrying `rate_limits` (each window `[used %, resets at in seconds]`). */
function reading(windows: { fiveHour?: [number, number]; weekly?: [number, number] }) {
  const window = ([used, resets]: [number, number]) => ({
    used_percentage: used,
    resets_at: resets,
  });
  return JSON.stringify({
    rate_limits: {
      ...(windows.fiveHour ? { five_hour: window(windows.fiveHour) } : {}),
      ...(windows.weekly ? { seven_day: window(windows.weekly) } : {}),
    },
  });
}

/** The Usage limits a state shows, without when each reading was received. */
function shown(state: State) {
  const limit = (value: UsageLimits["fiveHour"]) =>
    value && { usedPercentage: value.usedPercentage, resetsAt: value.resetsAt };
  return {
    fiveHour: limit(state.usageLimits.fiveHour),
    weekly: limit(state.usageLimits.weekly),
  };
}

/** Writes Claude Code settings to `file`, making its folder. */
function writeSettings(file: string, settings: string | object): void {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, typeof settings === "string" ? settings : JSON.stringify(settings));
}

describe("The Usage limits", () => {
  it("show the latest reading from any Claude Session, pushed at once, keeping a window it leaves out", async () => {
    const { server, workspace } = await boot();
    const first = await claudeTerminal(server, workspace.id);
    const second = await claudeTerminal(server, workspace.id);
    const events = await server.openEvents();
    const before = await events.waitForSnapshot(() => true, "the first snapshot");
    expect(shown(before)).toEqual({ fiveHour: null, weekly: null });

    await runFakeStatusLine(
      first.terminal,
      reading({ fiveHour: [42, 1_900_000_000], weekly: [7, 1_900_300_000] }),
    );
    const read = await events.waitForSnapshot(
      (state) => shown(state).fiveHour?.usedPercentage === 42,
      "the first reading",
    );
    expect(shown(read)).toEqual({
      fiveHour: { usedPercentage: 42, resetsAt: 1_900_000_000_000 },
      weekly: { usedPercentage: 7, resetsAt: 1_900_300_000_000 },
    });
    const received = read.usageLimits.fiveHour?.receivedAt ?? 0;
    expect(Math.abs(received - Date.now())).toBeLessThan(60_000);

    await runFakeStatusLine(
      second.terminal,
      reading({ fiveHour: [55.5, 1_900_018_000] }),
    );
    const replaced = await events.waitForSnapshot(
      (state) => shown(state).fiveHour?.usedPercentage === 55.5,
      "the second Session's reading",
    );
    expect(shown(replaced)).toEqual({
      fiveHour: { usedPercentage: 55.5, resetsAt: 1_900_018_000_000 },
      weekly: { usedPercentage: 7, resetsAt: 1_900_300_000_000 },
    });
  });

  it("survive a server restart, and take a reading made while k-bench was down", async () => {
    const { instance, server, workspace } = await boot();
    const { session, terminal } = await claudeTerminal(server, workspace.id);
    await runFakeStatusLine(
      terminal,
      reading({ fiveHour: [42, 1_900_000_000], weekly: [7, 1_900_300_000] }),
    );
    await pollUntil(async () => shown(await server.state()).weekly, {
      description: "the reading",
    });
    await server.stop();

    typeIntoSession(
      instance.config.tmuxSocket,
      session.id,
      `statusline ${reading({ fiveHour: [60, 1_900_000_000] })}`,
    );
    const restarted = await instance.start();

    const state = await pollUntil(
      async () => {
        const now = await restarted.state();
        return shown(now).fiveHour?.usedPercentage === 60 ? now : undefined;
      },
      { description: "the reading made while k-bench was down" },
    );
    expect(shown(state)).toEqual({
      fiveHour: { usedPercentage: 60, resetsAt: 1_900_000_000_000 },
      weekly: { usedPercentage: 7, resetsAt: 1_900_300_000_000 },
    });
  });

  it("ignore a malformed reading, and the Session keeps running", async () => {
    const { server, workspace } = await boot();
    const first = await claudeTerminal(server, workspace.id);
    const second = await claudeTerminal(server, workspace.id);
    await runFakeStatusLine(
      first.terminal,
      reading({ fiveHour: [42, 1_900_000_000], weekly: [7, 1_900_300_000] }),
    );
    await pollUntil(async () => shown(await server.state()).weekly, {
      description: "the reading",
    });

    await runFakeStatusLine(
      first.terminal,
      JSON.stringify({
        rate_limits: {
          five_hour: { used_percentage: "lots", resets_at: 1_900_000_000 },
          seven_day: { used_percentage: 12, resets_at: "soon" },
        },
      }),
    );
    // A later good reading, from another Session so it can't replace the bad one unread.
    await runFakeStatusLine(second.terminal, reading({ weekly: [9, 1_900_300_000] }));
    const state = await pollUntil(
      async () => {
        const now = await server.state();
        return shown(now).weekly?.usedPercentage === 9 ? now : undefined;
      },
      { description: "the good reading" },
    );

    expect(shown(state)).toEqual({
      fiveHour: { usedPercentage: 42, resetsAt: 1_900_000_000_000 },
      weekly: { usedPercentage: 9, resetsAt: 1_900_300_000_000 },
    });
    first.terminal.run("still here?");
    await first.terminal.waitForOutput("claude-stub heard: still here?");
  });
});

describe("A Claude Session's status line", () => {
  // Has a `'` and a `$`, so it breaks if it is ever spliced into k-bench's script as text.
  const OWNER_COMMAND = `printf '%s|%s\\n' "$(sed -n 's/.*"model":"\\([^"]*\\)".*/\\1/p')" 'it'"'"'s mine'`;

  it("prints the owner's own status line on the same input, or nothing when they have none", async () => {
    const { instance, server, workspace } = await boot();
    const none = await claudeTerminal(server, workspace.id);
    writeSettings(join(instance.config.claudeUserSettingsDir, "settings.json"), {
      statusLine: { type: "command", command: OWNER_COMMAND },
    });
    const owners = await claudeTerminal(server, workspace.id);
    const input = `{"model":"opus",${reading({ fiveHour: [1, 1_900_000_000] }).slice(1)}`;

    expect(await runFakeStatusLine(none.terminal, input)).toBe("");
    expect(await runFakeStatusLine(owners.terminal, input)).toBe("opus|it's mine");
  });

  it("is the one Claude Code would run, local then project then user, with its refresh and padding", async () => {
    const { instance, server, workspace, folder } = await boot();
    writeSettings(join(instance.config.claudeUserSettingsDir, "settings.json"), {
      statusLine: { type: "command", command: "echo user", padding: 1 },
    });
    writeSettings(join(folder, ".claude", "settings.json"), {
      statusLine: {
        type: "command",
        command: "echo project",
        padding: 2,
        refreshInterval: 5,
      },
    });
    const project = await claudeTerminal(server, workspace.id);
    writeSettings(join(folder, ".claude", "settings.local.json"), {
      theme: "light",
      statusLine: { type: "command", command: "echo local" },
    });
    const local = await claudeTerminal(server, workspace.id);

    expect(await runFakeStatusLine(project.terminal, "{}")).toBe("project");
    expect(await fakeClaudeStatusLineSetting(project.terminal)).toEqual({
      type: "command",
      padding: 2,
      refreshInterval: 5,
    });
    expect(await runFakeStatusLine(local.terminal, "{}")).toBe("local");
    expect(await fakeClaudeStatusLineSetting(local.terminal)).toEqual({
      type: "command",
    });
  });

  it("is left to the owner's settings when they can't be read", async () => {
    const { instance, server, workspace } = await boot();
    writeSettings(
      join(instance.config.claudeUserSettingsDir, "settings.json"),
      "{ not JSON",
    );

    const { terminal } = await claudeTerminal(server, workspace.id);

    expect(await fakeClaudeStatusLineSetting(terminal)).toBe("none");
  });
});
