import { type AppPage, expect, type Kbench, test } from "./harness.ts";
import { answerOffline, SITE } from "./link-output.ts";

// These run on the `phone` project: in the Phone layout a Transcript opens from the Extra keys.

/** Shows the Open Workspace's Prime on the phone, its fake Claude Code ready. */
async function showPrime(app: AppPage, kbench: Kbench): Promise<void> {
  await app.openDrawer();
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  // Loading k-bench opens the Open Workspace on its Prime, with the drawer shut.
  await app.page.reload();
  await expect(app.terminal("Prime")).toContainText("claude-stub ready");
}

/** The Extra keys other than the Transcript toggle. */
const OTHER_KEYS = [
  "Esc",
  "Tab",
  "Shift Tab",
  "Ctrl",
  "Left",
  "Up",
  "Down",
  "Right",
  "Enter",
];

test("the Transcript key opens it over the terminal, above the Extra keys, with the keyboard put away and the other keys dimmed", async ({
  app,
  kbench,
}) => {
  await showPrime(app, kbench);
  const input = app.terminalInput(app.terminal("Prime"));
  const row = app.page.getByRole("group", { name: "Extra keys", exact: true });
  const rowBefore = await row.boundingBox();
  const toggle = app.extraKey("Transcript");
  await input.focus();

  await toggle.tap();

  const transcript = app.transcript("Prime");
  await expect(transcript).toBeVisible();
  await expect(input).not.toBeFocused();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  // It covers the terminal's area, and the Extra keys stay where they were.
  const box = await transcript.boundingBox();
  const rowAfter = await row.boundingBox();
  if (!box || !rowBefore || !rowAfter) throw new Error("both should show");
  expect(rowAfter).toEqual(rowBefore);
  expect(box.y + box.height).toBeLessThanOrEqual(rowAfter.y);
  // No other key can reach a Session the owner can't see.
  for (const name of OTHER_KEYS) await expect(app.extraKey(name)).toBeDisabled();
  // Behind it the terminal lets go of the Session, so a Bell can be raised.
  await kbench.ringBell("Prime");

  // A second tap closes it, and the keyboard stays down.
  await toggle.tap();
  await expect(transcript).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(input).not.toBeFocused();
  for (const name of OTHER_KEYS) await expect(app.extraKey(name)).toBeEnabled();

  // So does its ✕.
  await toggle.tap();
  await expect(transcript).toBeVisible();
  await app.closeTranscript("Prime");
  await expect(transcript).toHaveCount(0);
  await expect(input).not.toBeFocused();
});

test("tapping the dimmed strip of its Session above the Transcript closes it, with the keyboard left down", async ({
  app,
  kbench,
}) => {
  await showPrime(app, kbench);
  const terminal = app.terminal("Prime");
  await app.extraKey("Transcript").tap();
  await expect(app.transcript("Prime")).toBeVisible();

  // The strip is the top 32 px of the terminal's area.
  const area = await terminal.boundingBox();
  if (!area) throw new Error("the terminal should show");
  await app.page.touchscreen.tap(area.x + area.width / 2, area.y + 16);

  await expect(app.transcript("Prime")).toHaveCount(0);
  await expect(app.extraKey("Transcript")).toHaveAttribute("aria-pressed", "false");
  await expect(terminal).toContainText("claude-stub ready");
  await expect(app.terminalInput(terminal)).not.toBeFocused();
});

test("only a Claude Session's full Extra keys row has the Transcript key, and switching Session closes the Transcript", async ({
  app,
  kbench,
}) => {
  await showPrime(app, kbench);
  await app.extraKey("Transcript").tap();
  await expect(app.transcript("Prime")).toBeVisible();

  // Creating a shell shows it, which closes the Prime's Transcript; a shell has none.
  await app.openDrawer();
  await app.createSession("project");
  await expect(app.terminal("session 1")).toBeVisible();
  await expect(app.transcript("Prime")).toHaveCount(0);
  await expect(app.extraKey("Transcript")).toHaveCount(0);

  // Back on the Prime, its terminal shows.
  await app.openSessionsSheet();
  await app.sheetRow("Prime").tap();
  await expect(app.terminal("Prime")).toContainText("claude-stub ready");
  await expect(app.transcript("Prime")).toHaveCount(0);
  await expect(app.extraKey("Transcript")).toHaveAttribute("aria-pressed", "false");

  // The keys shown while the on-screen keyboard is up have no Transcript key.
  const viewport = app.page.viewportSize();
  if (!viewport) throw new Error("no viewport");
  await app.terminalInput(app.terminal("Prime")).focus();
  await app.page.setViewportSize({
    width: viewport.width,
    height: viewport.height - 300,
  });
  await expect(app.overlayKey("Enter")).toBeVisible();
  await expect(app.overlayKey("Transcript")).toHaveCount(0);
});

test("tapping a Link in the Transcript opens its address in a new browser tab", async ({
  app,
  kbench,
  context,
}) => {
  await answerOffline(context);
  await showPrime(app, kbench);
  kbench.tellClaude("Prime", "transcript markdown");
  await expect(app.terminal("Prime")).toContainText(
    "claude-stub wrote transcript markdown",
  );
  await app.extraKey("Transcript").tap();

  const opened = context.waitForEvent("page");
  await app
    .transcript("Prime")
    .getByRole("link", { name: `${SITE}/guide` })
    .tap();
  await expect(await opened).toHaveURL(`${SITE}/guide`);
});
