import { omitTranscriptPath } from "../test/harness/fake-claude.ts";
import { type AppPage, expect, type Kbench, test } from "./harness.ts";

// A Transcript is a readable copy of the Claude conversation a Claude Session runs now,
// opened over its terminal from the Pane's label bar.

async function openProject(app: AppPage, kbench: Kbench): Promise<void> {
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.openWorkspace("project");
  await expect(app.marker("sidebar", "Prime", "idle")).toBeVisible();
  await expect(app.marker("sidebar", "Worker", "idle")).toBeVisible();
}

/** Sends the Prime's Claude Code a message, with no browser involved, and waits for it. */
async function tellPrime(app: AppPage, kbench: Kbench, message: string): Promise<void> {
  kbench.tellClaude("Prime", message);
  await expect(app.terminal("Prime")).toContainText(`claude-stub heard: ${message}`);
}

test("each Pane's label bar has a Transcript toggle for a Claude Session and none for a shell, following the right Pane's Tab", async ({
  app,
  kbench,
}) => {
  await openProject(app, kbench);
  await expect(app.transcriptToggle("left")).toBeVisible();
  await expect(app.transcriptToggle("right")).toBeVisible();

  // A conversation with no messages yet says so.
  await app.transcriptToggle("right").click();
  await expect(app.transcript("Worker")).toContainText("No messages yet");
  await app.closeTranscript("Worker");

  await app.createSession("project");
  await expect(app.terminalIn("right", "session 1")).toBeVisible();
  await expect(app.transcriptToggle("right")).toHaveCount(0);
  await expect(app.transcriptToggle("left")).toBeVisible();

  await app.rightTab("Worker").click();
  await expect(app.terminalIn("right", "Worker")).toBeVisible();
  await expect(app.transcriptToggle("right")).toBeVisible();
});

test("the Transcript shows the latest turns over the terminal's area only, follows the divider, and closes with its ✕, its toggle or Esc, back to the terminal", async ({
  app,
  kbench,
  page,
}) => {
  await openProject(app, kbench);
  kbench.tellClaude("Prime", "transcript basic");
  await tellPrime(app, kbench, "what is left to do");
  const terminal = app.terminal("Prime");
  const transcript = app.transcript("Prime");
  const toggle = app.transcriptToggle("left");

  await toggle.click();
  await expect(transcript).toContainText("Please tidy the made-up notes.");
  await expect(transcript).toContainText("The second list is tidy too.");
  await expect(transcript).toContainText("what is left to do");
  await expect(transcript).toContainText("Made-up reply to: what is left to do");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(transcript).toBeFocused();

  // Esc closes it, and goes no further: the Session hears the next line as typed.
  await page.keyboard.press("Escape");
  await expect(transcript).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(app.terminalInput(terminal)).toBeFocused();
  await page.keyboard.type("after the transcript");
  await page.keyboard.press("Enter");
  await expect(terminal).toContainText("claude-stub heard: after the transcript");

  // It covers the terminal exactly, leaving the label bars and Tabs in view, and follows a
  // divider drag.
  await toggle.click();
  await expect(transcript).toContainText("Made-up reply to: after the transcript");
  const coversTerminal = async () => {
    const [cover, under] = await Promise.all([
      transcript.boundingBox(),
      terminal.boundingBox(),
    ]);
    return cover !== null && JSON.stringify(cover) === JSON.stringify(under);
  };
  await expect.poll(coversTerminal).toBe(true);
  await expect(toggle).toBeVisible();
  await expect(app.rightTab("Worker")).toBeVisible();
  const before = await transcript.boundingBox();
  await app.dragDivider(-200);
  await expect
    .poll(async () => (await transcript.boundingBox())?.width)
    .toBeLessThan((before?.width ?? 0) - 100);
  await expect.poll(coversTerminal).toBe(true);

  await app.closeTranscript("Prime");
  await expect(transcript).toHaveCount(0);
  await expect(app.terminalInput(terminal)).toBeFocused();

  await toggle.click();
  await expect(transcript).toBeVisible();
  await toggle.click();
  await expect(transcript).toHaveCount(0);
  await expect(app.terminalInput(terminal)).toBeFocused();
});

test("a Claude Session whose Claude Code didn't report its transcript asks for a restart, and shows its conversation after one", async ({
  app,
  kbench,
}) => {
  const program = kbench.instance.config.claudeProgram;
  omitTranscriptPath(program);
  await openProject(app, kbench);
  await tellPrime(app, kbench, "said before the upgrade");

  await app.transcriptToggle("left").click();
  await expect(app.transcript("Prime")).toContainText(
    "Restart this Session to see its Transcript",
  );
  await app.closeTranscript("Prime");

  omitTranscriptPath(program, false);
  kbench.tellClaude("Prime", "exit 0");
  await app
    .terminal("Prime")
    .getByRole("button", { name: "Restart", exact: true })
    .click();
  await expect(app.marker("sidebar", "Prime", "idle")).toBeVisible();

  await app.transcriptToggle("left").click();
  await expect(app.transcript("Prime")).toContainText("said before the upgrade");
});
