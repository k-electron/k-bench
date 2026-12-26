import type { Locator } from "@playwright/test";
import { omitTranscriptPath, showPromptBox } from "../test/harness/fake-claude.ts";
import { type AppPage, expect, type Kbench, test } from "./harness.ts";

// A Claude Session's Chat shows its conversation as it goes and types messages into its
// terminal, which stays as it is underneath.

/** Opens a Workspace whose Claude Code draws its prompt box, and its Prime's Chat. */
async function openPrimeChat(app: AppPage, kbench: Kbench): Promise<Locator> {
  showPromptBox(kbench.instance.config.claudeProgram);
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.openWorkspace("project");
  await expect(app.terminal("Prime")).toContainText("made-up mode on");
  await app.viewButton("Chat", "left").click();
  return app.chat("Prime");
}

test("Enter sends what is written, Shift+Enter starts a new line, and the answer shows as it comes", async ({
  app,
  kbench,
  page,
}) => {
  const chat = await openPrimeChat(app, kbench);
  const input = app.chatInput("Prime");
  await expect(chat).toContainText("No messages yet");
  await expect(input).toBeFocused();

  await page.keyboard.type("tidy the notes");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("then the lists");
  await expect(input).toHaveValue("tidy the notes\nthen the lists");
  await expect(chat.getByRole("button", { name: "Send" })).toBeEnabled();
  await page.keyboard.press("Enter");

  await expect(input).toHaveValue("");
  await expect(chat).toContainText("Made-up reply to: tidy the notes");
  // Shown once: what was sent gives way to what Claude Code recorded.
  await expect(chat.getByText(/^tidy the notes\s+then the lists$/)).toHaveCount(1);
  await expect(chat).not.toContainText("Not confirmed");
});

test("a message sent while Claude works is queued, and Esc with nothing written stops Claude, once however long it is held", async ({
  app,
  kbench,
  page,
}) => {
  const chat = await openPrimeChat(app, kbench);
  const input = app.chatInput("Prime");
  await app.sendInChat("Prime", "think");
  await expect(app.marker("sidebar", "Prime", "working")).toBeVisible();
  await expect(chat.getByRole("button", { name: "Stop" })).toBeVisible();

  await input.fill("and the made-up drawer");
  await expect(chat.getByRole("button", { name: "Stop" })).toHaveCount(0);
  // With something written Esc does nothing: the text and the turn both stay.
  await page.keyboard.press("Escape");
  await expect(input).toHaveValue("and the made-up drawer");
  await page.keyboard.press("Enter");
  await expect(chat.getByText("Queued", { exact: true })).toBeVisible();
  kbench.tellClaude("Prime", "take-queued");
  await expect(chat.getByText("Queued", { exact: true })).toHaveCount(0);
  await expect(chat.getByText("and the made-up drawer", { exact: true })).toHaveCount(1);

  const stops: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/chat/stop")) stops.push(request.url());
  });
  // Held, the key repeats.
  for (let press = 0; press < 5; press++) await page.keyboard.down("Escape");
  await page.keyboard.up("Escape");
  await expect(chat).toContainText("You interrupted Claude");
  await expect(app.marker("sidebar", "Prime", "idle")).toBeVisible();
  await expect(chat).toBeVisible();
  expect(stops).toHaveLength(1);
});

test("Stop stops Claude, as does Esc after a click in the conversation, but not a double click on Send", async ({
  app,
  kbench,
  page,
}) => {
  const chat = await openPrimeChat(app, kbench);
  const stop = chat.getByRole("button", { name: "Stop" });
  const working = app.marker("sidebar", "Prime", "working");
  const interrupted = chat.getByText("You interrupted Claude");
  await app.sendInChat("Prime", "think");
  await expect(working).toBeVisible();

  await app.chatInput("Prime").fill("one more thing");
  await chat.getByRole("button", { name: "Send" }).dblclick();
  await expect(chat.getByText("Queued", { exact: true })).toBeVisible();
  await expect(stop).toBeVisible();
  await expect(interrupted).toHaveCount(0);
  kbench.tellClaude("Prime", "take-queued");
  await expect(chat.getByText("Queued", { exact: true })).toHaveCount(0);

  await expect(async () => {
    await stop.click({ timeout: 1_000 });
    await expect(interrupted).toHaveCount(1, { timeout: 2_000 });
  }).toPass();
  await expect(app.marker("sidebar", "Prime", "idle")).toBeVisible();

  await app.sendInChat("Prime", "think");
  await expect(working).toBeVisible();
  await expect(stop).toBeVisible();
  await chat.getByText("one more thing", { exact: true }).click();
  await expect(app.chatInput("Prime")).not.toBeFocused();
  await page.keyboard.press("Escape");
  await expect(interrupted).toHaveCount(2);
});

test("a message the server never answered for stays, not confirmed, through a reload, until dismissed", async ({
  app,
  kbench,
  page,
}) => {
  const chat = await openPrimeChat(app, kbench);
  await page.route("**/chat/send", (route) => route.abort());
  await app.sendInChat("Prime", "perhaps sent");
  await expect(chat).toContainText("Not confirmed");
  await expect(app.chatInput("Prime")).toHaveValue("");

  await page.reload();
  await expect(chat.getByText("perhaps sent", { exact: true })).toBeVisible();
  await expect(chat).toContainText("Not confirmed");

  await chat.getByRole("button", { name: "Dismiss" }).click();
  await expect(chat.getByText("perhaps sent", { exact: true })).toHaveCount(0);
});

test("a message or an edit the server refuses goes back to the input, with the reason", async ({
  app,
  kbench,
  page,
}) => {
  const chat = await openPrimeChat(app, kbench);
  await page.route("**/chat/send", (route) =>
    route.fulfill({ status: 409, json: { error: "A made-up reason" } }),
  );
  await app.sendInChat("Prime", "not taken");
  await expect(chat.getByRole("alert")).toContainText("A made-up reason");
  await expect(app.chatInput("Prime")).toHaveValue("not taken");

  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(chat.getByRole("alert")).toContainText("A made-up reason");
  await expect(app.chatInput("Prime")).toHaveValue("not taken");
  await expect(chat).toBeVisible();
});

test("the same words sent twice, and text Claude Code records differently, each show once", async ({
  app,
  kbench,
}) => {
  const chat = await openPrimeChat(app, kbench);
  await app.sendInChat("Prime", "continue");
  await expect(chat.getByText("Made-up reply to: continue")).toHaveCount(1);
  await app.sendInChat("Prime", "continue");
  await expect(chat.getByText("Made-up reply to: continue")).toHaveCount(2);
  await expect(chat.getByText("continue", { exact: true })).toHaveCount(2);

  await app.sendInChat("Prime", "\u001b[31mred\u001b[0m");
  await expect(chat.getByText(/Made-up reply to: .*red/)).toHaveCount(1);
  await expect(chat.getByText(/^.?\[31mred/)).toHaveCount(1);

  await app.sendInChat("Prime", "! made-up command");
  await expect(chat).toContainText("made-up shell output");
  await expect(chat.getByText(/made-up command/)).toHaveCount(1);
});

test("while Claude Code needs its own keys the input gives way to Return to terminal, and it comes back with what was written", async ({
  app,
  kbench,
  page,
}) => {
  const chat = await openPrimeChat(app, kbench);
  const input = app.chatInput("Prime");
  await input.fill("half a thought");

  kbench.tellClaude("Prime", "ask-permission");
  const back = chat.getByRole("button", { name: "Return to terminal" });
  await expect(back).toBeVisible();
  await expect(chat).toContainText("Claude is waiting for you");
  await expect(input).toHaveCount(0);
  kbench.tellClaude("Prime", "run-tools");
  await expect(chat).toContainText("Claude needs your permission");

  await back.click();
  await expect(chat).toBeHidden();
  await expect(app.terminalInput(app.terminal("Prime"))).toBeFocused();
  await page.keyboard.type("answer");
  await page.keyboard.press("Enter");
  await expect(app.terminal("Prime")).toContainText("made-up mode on");

  await app.viewButton("Chat", "left").click();
  await expect(input).toHaveValue("half a thought");
  await expect(input).toBeFocused();
});

test("holding Send, or Cmd+Shift+Enter, moves the text to the terminal's input, unsent, and shows the terminal", async ({
  app,
  kbench,
  page,
}) => {
  const chat = await openPrimeChat(app, kbench);
  const input = app.chatInput("Prime");
  const terminal = app.terminal("Prime");
  const send = chat.getByRole("button", { name: "Send" });
  await input.fill("finish this one");

  await send.hover();
  await page.mouse.down();
  const edit = page.getByRole("button", { name: /^Edit in terminal/ });
  await expect(edit).toBeVisible();
  // Letting go of the held button isn't a click on Send.
  await page.mouse.up();
  await expect(input).toHaveValue("finish this one");
  await edit.click();

  await expect(chat).toBeHidden();
  await expect(app.terminalInput(terminal)).toBeFocused();
  await expect(terminal).toContainText("❯ finish this one");
  await expect(terminal).not.toContainText("claude-stub heard: finish this one");
  await page.keyboard.type(" by hand");
  await page.keyboard.press("Enter");
  await expect(terminal).toContainText("claude-stub heard: finish this one by hand");

  await app.viewButton("Chat", "left").click();
  await expect(input).toHaveValue("");
  await input.fill("and this one");
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(chat).toBeHidden();
  await expect(terminal).toContainText("❯ and this one");
});

test("text that starts with ! says it runs in the shell", async ({ app, kbench }) => {
  const chat = await openPrimeChat(app, kbench);
  await app.chatInput("Prime").fill("!ls");
  await expect(chat).toContainText("Runs in shell");
  await app.chatInput("Prime").fill("ls");
  await expect(chat).not.toContainText("Runs in shell");
});

test("without the server nothing can be sent, and what is written stays until it is back", async ({
  app,
  kbench,
}) => {
  const chat = await openPrimeChat(app, kbench);
  const input = app.chatInput("Prime");
  await input.fill("said while away");
  await expect(chat.getByRole("button", { name: "Send" })).toBeEnabled();

  await kbench.stopServer();
  await expect(chat).toContainText("reconnecting…");
  await expect(chat.getByRole("button", { name: "Send" })).toBeDisabled();
  await input.press("Enter");
  await expect(input).toHaveValue("said while away");

  await kbench.startServer();
  await expect(chat).not.toContainText("reconnecting…");
  await input.press("Enter");
  await expect(chat).toContainText("Made-up reply to: said while away");
});

test("a Chat first opened without the server says it is reconnecting", async ({
  app,
  kbench,
}) => {
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.openWorkspace("project");
  await expect(app.terminal("Prime")).toContainText("claude-stub ready");
  await kbench.stopServer();

  await app.viewButton("Chat", "left").click();

  await expect(app.chat("Prime")).toContainText("reconnecting…");
  await kbench.startServer();
  await expect(app.chat("Prime")).not.toContainText("reconnecting…");
});

test("a Stopped Session's Chat stays readable, with Restart in place of the input", async ({
  app,
  kbench,
}) => {
  const chat = await openPrimeChat(app, kbench);
  await app.sendInChat("Prime", "said before stopping");
  await expect(chat).toContainText("Made-up reply to: said before stopping");

  kbench.tellClaude("Prime", "exit 0");
  const restart = chat.getByRole("button", { name: "Restart", exact: true });
  await expect(restart).toBeVisible();
  await expect(app.chatInput("Prime")).toHaveCount(0);
  await expect(chat).toContainText("Made-up reply to: said before stopping");

  await restart.click();
  await expect(app.chatInput("Prime")).toBeVisible();
  await expect(chat).toContainText("Made-up reply to: said before stopping");
});

test("a Claude Session whose Claude Code didn't report its transcript asks for a restart, and shows its conversation after one", async ({
  app,
  kbench,
}) => {
  const program = kbench.instance.config.claudeProgram;
  omitTranscriptPath(program);
  const chat = await openPrimeChat(app, kbench);
  kbench.tellClaude("Prime", "said before the upgrade");
  await expect(app.terminal("Prime")).toContainText(
    "claude-stub heard: said before the upgrade",
  );
  await expect(chat).toContainText("Restart this Session to see its Chat");

  omitTranscriptPath(program, false);
  kbench.tellClaude("Prime", "exit 0");
  await chat.getByRole("button", { name: "Restart", exact: true }).click();
  await expect(chat).toContainText("said before the upgrade");
});
