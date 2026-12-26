import { showPromptBox } from "../test/harness/fake-claude.ts";
import { type AppPage, expect, type Kbench, test } from "./harness.ts";
import { answerOffline, SITE } from "./link-output.ts";

// These run on the `phone` project.

/** Shows the Open Workspace's Prime on the phone, its fake Claude Code ready. */
async function showPrime(app: AppPage, kbench: Kbench): Promise<void> {
  showPromptBox(kbench.instance.config.claudeProgram);
  await app.openDrawer();
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  // Loading k-bench opens the Open Workspace on its Prime, with the drawer shut.
  await app.page.reload();
  await expect(app.terminal("Prime")).toContainText("made-up mode on");
}

/** Shrinks the page to what the on-screen keyboard leaves of it. */
async function raiseKeyboard(app: AppPage): Promise<void> {
  const viewport = app.page.viewportSize();
  if (!viewport) throw new Error("no viewport");
  await app.page.setViewportSize({
    width: viewport.width,
    height: viewport.height - 300,
  });
}

test("the Chat covers the terminal and its Extra keys, without the keyboard, and the terminal is the same size after", async ({
  app,
  kbench,
}) => {
  await showPrime(app, kbench);
  const terminal = app.terminal("Prime");
  const before = await terminal.boundingBox();
  const row = app.page.getByRole("group", { name: "Extra keys", exact: true });
  await expect(row).toBeVisible();

  await app.viewButton("Chat").tap();
  await expect(app.chatInput("Prime")).toBeVisible();
  await expect(app.chatInput("Prime")).not.toBeFocused();
  const [chat, keys] = await Promise.all([
    app.chat("Prime").boundingBox(),
    row.boundingBox(),
  ]);
  if (!chat || !keys) throw new Error("both should be laid out");
  expect(chat.y).toBeLessThanOrEqual(before?.y ?? 0);
  expect(chat.y + chat.height).toBeGreaterThanOrEqual(keys.y + keys.height);

  await app.viewButton("Terminal").tap();
  await expect(app.chat("Prime")).toBeHidden();
  await expect(row).toBeVisible();
  await expect(app.terminalInput(terminal)).not.toBeFocused();
  expect(await terminal.boundingBox()).toEqual(before);
});

test("the keyboard stays up from terminal to Chat and back, with the button under the keys over the terminal", async ({
  app,
  kbench,
}) => {
  await showPrime(app, kbench);
  await app.terminalInput(app.terminal("Prime")).focus();
  await raiseKeyboard(app);
  await expect(app.overlayKey("Enter")).toBeVisible();
  const keys = await app.page
    .getByRole("group", { name: "Typing keys", exact: true })
    .boundingBox();
  const button = await app.viewButton("Chat").boundingBox();
  if (!keys || !button) throw new Error("both should show");
  expect(button.y).toBeGreaterThanOrEqual(keys.y + keys.height);

  await app.viewButton("Chat").tap();
  await expect(app.chatInput("Prime")).toBeFocused();
  await expect(app.overlayKey("Enter")).toHaveCount(0);

  await app.viewButton("Terminal").tap();
  await expect(app.terminalInput(app.terminal("Prime"))).toBeFocused();
  await expect(app.overlayKey("Enter")).toBeVisible();
});

test("Enter starts a new line and only Send sends", async ({ app, kbench }) => {
  await showPrime(app, kbench);
  await app.viewButton("Chat").tap();
  const input = app.chatInput("Prime");
  await input.tap();
  await app.page.keyboard.type("first line");
  await app.page.keyboard.press("Enter");
  await app.page.keyboard.type("second line");
  await expect(input).toHaveValue("first line\nsecond line");

  await app.chat("Prime").getByRole("button", { name: "Send" }).tap();
  await expect(app.chat("Prime")).toContainText("Made-up reply to: first line");
  await expect(input).toHaveValue("");
  // Sending keeps the keyboard.
  await expect(input).toBeFocused();
});

test("tapping a Link in the Chat opens its address in a new browser tab", async ({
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
  await app.viewButton("Chat").tap();

  const opened = context.waitForEvent("page");
  await app
    .chat("Prime")
    .getByRole("link", { name: `${SITE}/guide` })
    .tap();
  await expect(await opened).toHaveURL(`${SITE}/guide`);
});

test("on a tablet, opening the Chat brings up no keyboard that wasn't up", async ({
  app,
  kbench,
}) => {
  await showPrime(app, kbench);
  await app.page.setViewportSize({ width: 1180, height: 820 });
  await expect(app.terminalIn("left", "Prime")).toContainText("made-up mode on");
  await app.terminalInput(app.terminal("Prime")).blur();

  await app.viewButton("Chat", "left").tap();
  await expect(app.chatInput("Prime")).toBeEnabled();
  await expect(app.chat("Prime")).toContainText("No messages yet");
  await expect(app.chatInput("Prime")).not.toBeFocused();

  await app.viewButton("Terminal", "left").tap();
  await app.terminalInput(app.terminal("Prime")).focus();
  await app.viewButton("Chat", "left").tap();
  await expect(app.chatInput("Prime")).toBeFocused();
});
