import type { Page, Route } from "@playwright/test";
import { type AppPage, expect, type Kbench, test } from "./harness.ts";

// What each frame shows as a Transcript opens and closes over its Session's terminal.

test("closing a Transcript never shows a blank terminal", async ({ app, kbench }) => {
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.openWorkspace("project");
  const terminal = app.terminal("Prime");
  await app.runCommand(terminal, "before the transcript", "heard: before the transcript");
  await app.transcriptToggle("left").click();
  await expect(app.transcript("Prime")).toBeVisible();

  const recording = await app.recordFrames(
    (document, { transcript, terminal, output }) => ({
      transcript: document.querySelector(`[aria-label="${transcript}"]`) !== null,
      output:
        document
          .querySelector(`[aria-label="${terminal}"]`)
          ?.textContent?.includes(output) ?? false,
    }),
    {
      transcript: "Transcript Prime",
      terminal: "Terminal Prime",
      output: "heard: before the transcript",
    },
  );
  await app.closeTranscript("Prime");
  // biome-ignore lint/plugin: proving no frame goes blank needs a fixed window; nothing signals a frame that never comes.
  await app.page.waitForTimeout(2_000);
  const frames = await recording.stop();

  expect(frames.at(-1)).toEqual({ transcript: false, output: true });
  expect(frames.filter((frame) => !frame.transcript && !frame.output)).toEqual([]);
});

async function openProjectWithTurns(app: AppPage, kbench: Kbench): Promise<void> {
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.openWorkspace("project");
  await expect(app.marker("sidebar", "Prime", "idle")).toBeVisible();
  kbench.tellClaude("Prime", "transcript basic");
  await expect(app.terminal("Prime")).toContainText("claude-stub wrote transcript basic");
}

/** Holds back every Transcript's first page until `release`, so it stays loading. */
async function holdFirstPages(page: Page): Promise<{ release: () => Promise<void> }> {
  const held: Route[] = [];
  let holding = true;
  await page.route(/\/transcript$/, (route) =>
    holding ? held.push(route) : route.continue(),
  );
  return {
    release: async () => {
      holding = false;
      for (const route of held) await route.continue();
    },
  };
}

test("opening a Transcript never shows it empty: it says it is loading until its turns arrive", async ({
  app,
  kbench,
  page,
}) => {
  await openProjectWithTurns(app, kbench);
  const firstPages = await holdFirstPages(page);
  const recording = await app.recordFrames(
    (document, { transcript, turn, loading }) => {
      const region = document.querySelector(`[aria-label="${transcript}"]`);
      if (region === null) return null;
      return {
        turns: region.textContent?.includes(turn) ?? false,
        loading:
          region.querySelector(`[role="status"][aria-label="${loading}"]`) !== null,
      };
    },
    {
      transcript: "Transcript Prime",
      turn: "Please tidy the made-up notes.",
      loading: "Loading Transcript",
    },
  );

  await app.transcriptToggle("left").click();
  // biome-ignore lint/plugin: every frame of a slow load must show something, which only recording for a while shows.
  await page.waitForTimeout(500);
  await firstPages.release();
  await expect(app.transcript("Prime")).toContainText("Please tidy the made-up notes.");
  const frames = (await recording.stop()).filter((frame) => frame !== null);

  expect(frames.length).toBeGreaterThan(0);
  expect(frames.filter((frame) => !frame.turns && !frame.loading)).toEqual([]);
  expect(frames.some((frame) => frame.loading)).toBe(true);
});

test("Esc closes a Transcript that is still loading, back to the terminal with the keyboard", async ({
  app,
  kbench,
  page,
}) => {
  await openProjectWithTurns(app, kbench);
  const firstPages = await holdFirstPages(page);
  const terminal = app.terminal("Prime");
  const transcript = app.transcript("Prime");

  await app.transcriptToggle("left").click();
  await expect(
    transcript.getByRole("status", { name: "Loading Transcript", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(transcript).toHaveCount(0);
  await expect(app.terminalInput(terminal)).toBeFocused();
  await firstPages.release();
});

test("showing another Tab closes its Pane's Transcript at once, with none left over the new Session", async ({
  app,
  kbench,
}) => {
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.openWorkspace("project");
  await app.createSession("project");
  await expect(app.terminalIn("right", "session 1")).toBeVisible();
  await app.rightTab("Worker").click();
  await app.transcriptToggle("right").click();
  await expect(app.transcript("Worker")).toBeVisible();

  // Any Transcript in the Pane: one left sliding away would be named for the Session now shown.
  const recording = await app.recordFrames(
    (document, { pane, terminal }) => ({
      transcript:
        document.querySelector(`[aria-label="${pane}"] [aria-label^="Transcript "]`) !==
        null,
      shell: document.querySelector(`[aria-label="${terminal}"]`) !== null,
    }),
    { pane: "Right Pane", terminal: "Terminal session 1" },
  );
  await app.rightTab("session 1").click();
  await expect(app.terminalIn("right", "session 1")).toBeVisible();
  // biome-ignore lint/plugin: proving the old Transcript never shows over the new Session needs a fixed window.
  await app.page.waitForTimeout(1_000);
  const frames = await recording.stop();

  expect(frames.some((frame) => frame.shell)).toBe(true);
  expect(frames.filter((frame) => frame.transcript && frame.shell)).toEqual([]);
});
