import { chmodSync, existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { statusLineReadingsDir } from "../src/server/claude-report-intake.ts";
import type { UsageLimits } from "../src/shared/state-protocol.ts";
import { usageLimitViews } from "../web/src/usageLimits.ts";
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

  it("clear away a reading a stopped status line left half written, once it is stale", async () => {
    const instance = createTestInstance();
    const dir = statusLineReadingsDir(instance.config.dataDir);
    mkdirSync(dir, { recursive: true });
    const stale = join(dir, ".123.tmp");
    const writing = join(dir, ".456.tmp");
    writeFileSync(stale, "{");
    const twoMinutesAgo = new Date(Date.now() - 120_000);
    utimesSync(stale, twoMinutesAgo, twoMinutesAgo);
    writeFileSync(writing, "{");

    await instance.start(NO_POLL);

    expect(existsSync(stale)).toBe(false);
    expect(existsSync(writing)).toBe(true);
  });

  it("don't stop k-bench starting when their folder can't be read", async () => {
    const instance = createTestInstance();
    const dir = statusLineReadingsDir(instance.config.dataDir);
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o000);
    try {
      const server = await instance.start(NO_POLL);
      expect(shown(await server.state())).toEqual({ fiveHour: null, weekly: null });
    } finally {
      chmodSync(dir, 0o755);
    }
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

describe("A Usage limit's Pace and share used", () => {
  // The owner's status line takes the sign from the unrounded Pace and rounds the numbers as
  // Python does, halves to even, so the sidebar must too or the two disagree by a point.
  it("read as the owner's status line writes them", () => {
    const now = 1_900_000_000_000;
    // Each window is exactly half gone.
    const halfGone = (used: number, windowMs: number) => ({
      usedPercentage: used,
      resetsAt: now + windowMs / 2,
      receivedAt: now,
    });
    const shown = (fiveHour: number, weekly: number) =>
      usageLimitViews(
        {
          fiveHour: halfGone(fiveHour, 5 * 3_600_000),
          weekly: halfGone(weekly, 7 * 86_400_000),
        },
        now,
      ).map((view) =>
        view.outOfDate ? "out of date" : `${view.paceText} ${view.valueText}`,
      );

    expect(shown(52.5, 46.5)).toEqual([
      "+2 52% used, 2 ahead of Pace, resets in 2h 30m",
      "−4 46% used, 4 behind Pace, resets in 3d 12h",
    ]);
    expect(shown(50.4, 49.6)).toEqual([
      "+0 50% used, 0 ahead of Pace, resets in 2h 30m",
      "−0 50% used, 0 behind Pace, resets in 3d 12h",
    ]);
    expect(shown(50, 50)).toEqual([
      "±0 50% used, on Pace, resets in 2h 30m",
      "±0 50% used, on Pace, resets in 3d 12h",
    ]);
  });
});
