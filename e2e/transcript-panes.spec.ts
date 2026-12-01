import { type AppPage, expect, type Kbench, test } from "./harness.ts";

// A Transcript belongs to its Pane: each Pane opens its own, and it closes once the Pane stops
// showing its Session.

async function openProject(app: AppPage, kbench: Kbench): Promise<void> {
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.openWorkspace("project");
  await expect(app.marker("sidebar", "Prime", "idle")).toBeVisible();
  await expect(app.marker("sidebar", "Worker", "idle")).toBeVisible();
}

test("both Panes' Transcripts open at once, and a Tab switch, another Workspace or shutting a Pane to its Rail closes that Pane's", async ({
  app,
  kbench,
}) => {
  await openProject(app, kbench);

  await app.transcriptToggle("left").click();
  await app.transcriptToggle("right").click();
  await expect(app.transcript("Prime")).toBeVisible();
  await expect(app.transcript("Worker")).toBeVisible();
  await app.closeTranscript("Worker");
  await expect(app.transcript("Worker")).toHaveCount(0);
  await expect(app.transcript("Prime")).toBeVisible();

  // Shutting the left Pane to its Rail closes its Transcript; reopening finds the terminal.
  await app.shutPane("left");
  await app.rail("left", "Prime").click();
  await expect(app.terminalIn("left", "Prime")).toBeVisible();
  await expect(app.transcript("Prime")).toHaveCount(0);

  // A Tab switch closes the right Pane's, and leaves the left Pane's open.
  await app.transcriptToggle("left").click();
  await app.transcriptToggle("right").click();
  await app.createSession("project");
  await expect(app.terminalIn("right", "session 1")).toBeVisible();
  await app.rightTab("Worker").click();
  await expect(app.terminalIn("right", "Worker")).toBeVisible();
  await expect(app.transcript("Worker")).toHaveCount(0);
  await expect(app.transcript("Prime")).toBeVisible();

  // Opening another Workspace closes both.
  await app.createWorkspace(kbench.instance.makeFolder("other"));
  await app.openWorkspace("other");
  await expect(app.transcript("Prime")).toHaveCount(0);
  await app.openWorkspace("project");
  await expect(app.terminalIn("left", "Prime")).toBeVisible();
  await expect(app.transcript("Prime")).toHaveCount(0);
});

test("changing to the Phone layout and back closes a Pane's Transcript, back to its live terminal", async ({
  app,
  kbench,
  page,
}) => {
  await openProject(app, kbench);
  await app.transcriptToggle("left").click();
  await expect(app.transcript("Prime")).toBeVisible();

  const desktop = page.viewportSize();
  if (!desktop) throw new Error("no viewport");
  await page.setViewportSize({ width: 412, height: desktop.height });
  // The Phone layout shows no Panes.
  await expect(app.pane("left")).toHaveCount(0);
  await page.setViewportSize(desktop);

  await expect(app.terminalIn("left", "Prime")).toBeVisible();
  await expect(app.transcript("Prime")).toHaveCount(0);
  await expect(app.transcriptToggle("left")).toHaveAttribute("aria-pressed", "false");
  await app.runCommand(
    app.terminal("Prime"),
    "after the layouts",
    "heard: after the layouts",
  );
});

test("a Session that becomes Stopped keeps its open Transcript", async ({
  app,
  kbench,
}) => {
  await openProject(app, kbench);
  kbench.tellClaude("Prime", "said before stopping");
  await expect(app.terminal("Prime")).toContainText(
    "claude-stub heard: said before stopping",
  );
  await app.transcriptToggle("left").click();
  await expect(app.transcript("Prime")).toContainText("said before stopping");

  kbench.tellClaude("Prime", "exit 0");
  await expect(
    app.terminal("Prime").getByRole("button", { name: "Restart", exact: true }),
  ).toBeAttached();
  await expect(app.transcript("Prime")).toContainText("said before stopping");
  await expect(app.transcriptToggle("left")).toHaveAttribute("aria-pressed", "true");
});

test("a Bell rung behind an open Transcript stays raised until it closes, and the terminal is back as it was", async ({
  app,
  kbench,
}) => {
  await openProject(app, kbench);
  const terminal = app.terminal("Prime");
  await app.runCommand(terminal, "before the transcript", "heard: before the transcript");

  await app.transcriptToggle("left").click();
  await expect(app.transcript("Prime")).toBeVisible();
  // Reading the Transcript isn't viewing the Session, so a Bell rung now is raised.
  await kbench.ringBell("Prime");
  await expect(app.bellBadge("Prime")).toBeVisible();

  await app.closeTranscript("Prime");
  await expect(app.bellBadge("Prime")).toHaveCount(0);
  await expect(terminal).toContainText("heard: before the transcript");
  await app.runCommand(terminal, "after the transcript", "heard: after the transcript");
  await expect(app.bellBadge("Prime")).toHaveCount(0);
});

test("after a /clear, opening the Transcript shows only the new conversation", async ({
  app,
  kbench,
}) => {
  await openProject(app, kbench);
  const terminal = app.terminal("Prime");
  kbench.tellClaude("Prime", "said before the clear");
  await expect(terminal).toContainText("claude-stub heard: said before the clear");
  kbench.tellClaude("Prime", "clear");
  kbench.tellClaude("Prime", "said after the clear");
  await expect(terminal).toContainText("claude-stub heard: said after the clear");

  await app.transcriptToggle("left").click();
  await expect(app.transcript("Prime")).toContainText("said after the clear");
  await expect(app.transcript("Prime")).not.toContainText("said before the clear");
});

test("clicking the dimmed strip of its Session above the Transcript closes it, back to the terminal with the keyboard", async ({
  app,
  kbench,
  page,
}) => {
  await openProject(app, kbench);
  const terminal = app.terminal("Prime");
  await app.runCommand(terminal, "before the strip", "heard: before the strip");
  await app.transcriptToggle("left").click();
  await expect(app.transcript("Prime")).toBeVisible();

  // The strip is the top 32 px of the Pane's terminal area.
  const area = await terminal.boundingBox();
  if (!area) throw new Error("the terminal should show");
  await page.mouse.click(area.x + area.width / 2, area.y + 16);

  await expect(app.transcript("Prime")).toHaveCount(0);
  await expect(terminal).toContainText("heard: before the strip");
  await expect(app.terminalInput(terminal)).toBeFocused();
  await page.keyboard.type("after the strip");
  await page.keyboard.press("Enter");
  await expect(terminal).toContainText("claude-stub heard: after the strip");
});

test("toggling the Transcript twice quickly leaves it as toggled, with Esc still closing a reopened one", async ({
  app,
  kbench,
  page,
}) => {
  await openProject(app, kbench);
  const terminal = app.terminal("Prime");
  const toggle = app.transcriptToggle("left");
  const transcript = app.transcript("Prime");
  await app.runCommand(terminal, "before the toggles", "heard: before the toggles");

  // Opened and closed again straight away: closed, back to the terminal with the keyboard.
  await toggle.click();
  await toggle.click();
  await expect(transcript).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(app.terminalInput(terminal)).toBeFocused();
  await app.runCommand(terminal, "after closing", "heard: after closing");

  // Closed and opened again straight away: open, with the keyboard, so Esc closes it.
  await toggle.click();
  await expect(transcript).toBeVisible();
  await toggle.click();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(transcript).toBeVisible();
  await expect(transcript).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(transcript).toHaveCount(0);
  await expect(app.terminalInput(terminal)).toBeFocused();
});
