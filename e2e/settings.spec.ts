import { showPromptBox } from "../test/harness/fake-claude.ts";
import { type AppPage, expect, type Kbench, test } from "./harness.ts";
import { claudeReport } from "./usage-readings.ts";

/** The Prime of a Workspace "project", reporting `tokens` in its Claude conversation. */
async function reportingPrime(app: AppPage, kbench: Kbench, tokens: number) {
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.openWorkspace("project");
  await expect(app.marker("sidebar", "Prime", "idle")).toBeVisible();
  kbench.tellClaude(
    "Prime",
    `statusline ${claudeReport({ model: "Opus 5.6", used: 46, tokens, window: 400_000 })}`,
  );
  await expect(app.paneContextUsed("left")).toHaveText(String(tokens / 1000));
}

/** The value text of a meter on `reportingPrime`'s 184k tokens, at a level. */
function valueText(level: "yellow" | "red" | "neutral") {
  const said = level === "neutral" ? "" : `, ${level}`;
  return `184k tokens, 46% used${said}, Opus 5.6`;
}

test("the gear opens Settings from the sidebar, expanded or collapsed; a reload stays, Back leaves, and so does choosing a Workspace or Session", async ({
  app,
  kbench,
  page,
}) => {
  // There before any Workspace or Usage limits reading.
  await app.settingsButton.click();
  await expect(app.settingsTitle).toBeVisible();
  await expect(page).toHaveURL(`${kbench.url}/settings`);
  await expect(app.contextUsedField("Yellow from")).toHaveValue("150");
  await expect(app.contextUsedField("Red from")).toHaveValue("250");

  await page.reload();
  await expect(app.settingsTitle).toBeVisible();

  await page.goto(kbench.url);
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.openWorkspace("project");
  await expect(app.terminalIn("left", "Prime")).toBeVisible();
  await app.createSessions("project", 1);

  await app.settingsButton.click();
  await expect(app.settingsTitle).toBeVisible();
  // No terminal stays attached, and no row reads as on screen.
  await expect(app.terminal("Prime")).toHaveCount(0);
  await expect(app.terminal("session 1")).toHaveCount(0);
  await expect(app.session("session 1")).not.toHaveAttribute("aria-current", "true");

  await page.goBack();
  await expect(app.terminalIn("right", "session 1")).toBeVisible();
  await expect(app.settingsTitle).toHaveCount(0);
  await page.goForward();
  await expect(app.settingsTitle).toBeVisible();

  // The Open Workspace, then a Session: both leave.
  await app.openWorkspace("project");
  await expect(app.terminalIn("right", "session 1")).toBeVisible();
  await expect(app.settingsTitle).toHaveCount(0);
  await app.settingsButton.click();
  await app.session("Worker").click();
  await expect(app.terminalIn("right", "Worker")).toBeVisible();
  await expect(page).toHaveURL(`${kbench.url}/`);

  // And from the collapsed sidebar, whose tiles leave too.
  await app.collapseSidebar();
  await app.settingsButton.click();
  await expect(app.settingsTitle).toBeVisible();
  await app.session("session 1").click();
  await expect(app.terminalIn("right", "session 1")).toBeVisible();
  await app.settingsButton.click();
  await app.workspaceTile("project").click();
  await expect(app.terminalIn("left", "Prime")).toBeVisible();
});

test("a saved pair recolours meters and fields on every Device, waits for the two to fit, and resets to the defaults", async ({
  app,
  otherDevice,
  kbench,
  page,
}) => {
  await reportingPrime(app, kbench, 184_000);
  await expect(app.paneContextUsed("left")).toHaveAttribute(
    "aria-valuetext",
    valueText("yellow"),
  );
  await otherDevice.settingsButton.click();
  await app.settingsButton.click();
  const yellow = app.contextUsedField("Yellow from");
  const red = app.contextUsedField("Red from");

  // Moving both up, yellow first: it doesn't fit yet, so nothing is saved.
  await yellow.fill("300");
  await yellow.press("Tab");
  await expect(app.page.getByRole("alert")).toHaveText("Yellow must be below red.");
  await expect(yellow).toHaveValue("300");
  await expect(yellow).toHaveAttribute("aria-invalid", "true");
  await expect(app.sessionContextUsed("Prime")).toHaveAttribute(
    "aria-valuetext",
    valueText("yellow"),
  );
  await expect(otherDevice.contextUsedField("Yellow from")).toHaveValue("150");

  // Once they fit, Enter saves both.
  await red.fill("400");
  await red.press("Enter");
  await expect(app.page.getByRole("alert")).toHaveCount(0);
  for (const device of [app, otherDevice]) {
    await expect(device.sessionContextUsed("Prime")).toHaveAttribute(
      "aria-valuetext",
      valueText("neutral"),
    );
  }
  await expect(otherDevice.contextUsedField("Yellow from")).toHaveValue("300");
  await expect(otherDevice.contextUsedField("Red from")).toHaveValue("400");

  // Leaving a field saves too. A change from another Device leaves unsaved typing alone.
  await red.fill("12a");
  await otherDevice.contextUsedField("Yellow from").fill("100");
  await otherDevice.contextUsedField("Yellow from").press("Tab");
  await otherDevice.contextUsedField("Red from").fill("180");
  await otherDevice.contextUsedField("Red from").press("Tab");
  await expect(app.sessionContextUsed("Prime")).toHaveAttribute(
    "aria-valuetext",
    valueText("red"),
  );
  await expect(yellow).toHaveValue("100");
  await expect(red).toHaveValue("12a");

  for (const value of ["12a", "0", "1001", "1.5", ""]) {
    await red.fill(value);
    await red.press("Enter");
    await expect(app.page.getByRole("alert")).toHaveText(
      "Enter a whole number from 1 to 1,000.",
    );
    await expect(red).toHaveAttribute("aria-invalid", "true");
  }

  await app.page.getByRole("button", { name: "Reset to defaults" }).click();
  await expect(app.page.getByRole("alert")).toHaveCount(0);
  await expect(yellow).toHaveValue("150");
  await expect(red).toHaveValue("250");
  await expect(otherDevice.contextUsedField("Yellow from")).toHaveValue("150");
  await expect(app.sessionContextUsed("Prime")).toHaveAttribute(
    "aria-valuetext",
    valueText("yellow"),
  );

  // Typing not saved is dropped on leaving the page.
  await yellow.fill("200");
  await page.goBack();
  await expect(app.settingsTitle).toHaveCount(0);
  await app.settingsButton.click();
  await expect(yellow).toHaveValue("150");
});

test("a Bell rung in the Session that was on screen shows while Settings is open, and a Chat's draft is there on the way back", async ({
  app,
  kbench,
}) => {
  showPromptBox(kbench.instance.config.claudeProgram);
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.openWorkspace("project");
  await expect(app.terminal("Prime")).toContainText("made-up mode on");
  await app.viewButton("Chat", "left").click();
  await app.chatInput("Prime").fill("not sent yet");
  await app.createSessions("project", 1);

  await app.settingsButton.click();
  await kbench.ringBell("session 1");

  await expect(app.bellBadge("session 1")).toBeVisible();
  await app.openWorkspace("project");
  await expect(app.terminalIn("right", "session 1")).toBeVisible();
  await expect(app.bellBadge("session 1")).toHaveCount(0);
  await expect(app.chatInput("Prime")).toHaveValue("not sent yet");
});

test("a value retyped while the last is on its way is saved after it, and a message about the pair goes once it fits", async ({
  app,
  otherDevice,
  page,
}) => {
  await app.settingsButton.click();
  await otherDevice.settingsButton.click();
  const yellow = app.contextUsedField("Yellow from");
  const held: Array<() => void> = [];
  await page.route("**/api/settings/context-used", async (route) => {
    await new Promise<void>((release) => held.push(release));
    await route.continue();
  });

  // Back to what was in force, before the Host has the value between: it still counts.
  await yellow.fill("160");
  await yellow.press("Enter");
  await expect.poll(() => held.length).toBe(1);
  await yellow.fill("150");
  await yellow.press("Enter");
  held[0]?.();
  await expect.poll(() => held.length).toBe(2);
  held[1]?.();
  await expect(otherDevice.contextUsedField("Yellow from")).toHaveValue("150");
  await expect(yellow).toHaveValue("150");

  // Another Device raises red over the refused yellow: it fits now, so nothing says it
  // doesn't, though it is saved only on Enter or leaving the field.
  await yellow.fill("300");
  await yellow.press("Enter");
  await expect(app.page.getByRole("alert")).toHaveText("Yellow must be below red.");
  await otherDevice.contextUsedField("Red from").fill("500");
  await otherDevice.contextUsedField("Red from").press("Enter");
  await expect(app.contextUsedField("Red from")).toHaveValue("500");
  await expect(app.page.getByRole("alert")).toHaveCount(0);
  await expect(yellow).toHaveValue("300");
});
