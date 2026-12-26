import { showPromptBox } from "../test/harness/fake-claude.ts";
import { AppPage, expect, type Kbench, test } from "./harness.ts";

// Each Claude Session shows its Chat or its terminal, as the owner last chose on this Device,
// wherever it is shown.

async function openProject(app: AppPage, kbench: Kbench): Promise<void> {
  showPromptBox(kbench.instance.config.claudeProgram);
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.openWorkspace("project");
  await expect(app.terminal("Prime")).toContainText("made-up mode on");
  await expect(app.terminal("Worker")).toContainText("made-up mode on");
}

test("each Session keeps its own choice of Chat or terminal, through Tabs, Workspaces, layouts and a reload, and a shell has none", async ({
  app,
  kbench,
  page,
}) => {
  await openProject(app, kbench);
  await app.viewButton("Chat", "right").click();
  await expect(app.chat("Worker")).toBeVisible();
  await expect(app.chat("Prime")).toHaveCount(0);
  await app.chatInput("Worker").fill("not sent yet");

  await app.createSession("project");
  await expect(app.terminalIn("right", "session 1")).toBeVisible();
  await expect(app.chat("Worker")).toHaveCount(0);
  await expect(app.viewButton("Chat", "right")).toHaveCount(0);
  await expect(app.viewButton("Chat", "left")).toBeVisible();
  await app.rightTab("Worker").click();
  await expect(app.chatInput("Worker")).toHaveValue("not sent yet");

  await app.createWorkspace(kbench.instance.makeFolder("other"));
  await app.openWorkspace("other");
  await expect(app.chat("Worker")).toHaveCount(0);
  await app.openWorkspace("project");
  await expect(app.chatInput("Worker")).toHaveValue("not sent yet");

  await page.reload();
  await expect(app.chatInput("Worker")).toHaveValue("not sent yet");
  await expect(app.viewButton("Chat", "left")).toBeVisible();

  await app.viewButton("Terminal", "right").click();
  await expect(app.chat("Worker")).toBeHidden();
  await page.reload();
  await expect(app.viewButton("Chat", "right")).toBeVisible();
  await expect(app.chat("Worker")).toHaveCount(0);
});

test("the Chat covers its terminal exactly, which stays attached and the same size, so a Bell rung is seen and switching back shows it at once", async ({
  app,
  kbench,
}) => {
  await openProject(app, kbench);
  const terminal = app.terminal("Prime");
  const chat = app.chat("Prime");
  await expect(app.terminalInput(terminal)).toBeAttached();
  const under = await terminal.boundingBox();
  await app.viewButton("Chat", "left").click();
  await expect(chat).toBeVisible();
  expect(await chat.boundingBox()).toEqual(under);
  await expect.poll(() => terminal.boundingBox()).toEqual(under);

  // Reading the Chat is viewing the Session. A Session out of sight shows its Bell once the
  // Bells have been noticed.
  await app.createSession("project");
  await expect(app.terminalIn("right", "session 1")).toBeVisible();
  kbench.tellClaude("Prime", "bell");
  kbench.tellClaude("Worker", "bell");
  await expect(app.bellBadge("Worker")).toBeVisible();
  kbench.tellClaude("Prime", "said after the bell");
  await expect(chat).toContainText("Made-up reply to: said after the bell");
  await expect(app.bellBadge("Prime")).toHaveCount(0);

  const recording = await app.recordFrames(
    (document, { terminal, output }) =>
      document
        .querySelector(`[aria-label="${terminal}"]`)
        ?.textContent?.includes(output) ?? false,
    { terminal: "Terminal Prime", output: "heard: said after the bell" },
  );
  for (const next of ["Terminal", "Chat", "Terminal"] as const) {
    await app.viewButton(next, "left").click();
  }
  await expect(chat).toBeHidden();
  await expect(app.terminalInput(terminal)).toBeFocused();
  const frames = await recording.stop();
  expect(frames.length).toBeGreaterThan(0);
  expect(frames).not.toContain(false);
});

test("two tabs open at once keep each other's drafts, and a sent one is gone from both", async ({
  app,
  kbench,
  page,
}) => {
  await openProject(app, kbench);
  await app.viewButton("Chat", "left").click();
  await app.viewButton("Chat", "right").click();
  await expect(app.chatInput("Worker")).toBeVisible();
  const other = new AppPage(await page.context().newPage(), kbench.instance.root);
  await other.page.goto(kbench.url);
  await expect(other.chatInput("Worker")).toBeVisible();

  await app.chatInput("Prime").fill("for the Prime");
  await other.chatInput("Worker").fill("for the Worker");
  await page.reload();
  await expect(app.chatInput("Prime")).toHaveValue("for the Prime");
  await expect(app.chatInput("Worker")).toHaveValue("for the Worker");

  await app.sendInChat("Prime", "for the Prime");
  await expect(app.chat("Prime")).toContainText("Made-up reply to: for the Prime");
  await other.chatInput("Worker").fill("more for the Worker");
  await expect(other.chatInput("Prime")).toHaveValue("");
  await page.reload();
  await expect(app.chatInput("Worker")).toHaveValue("more for the Worker");
  await expect(app.chatInput("Prime")).toHaveValue("");
});

test("after a /clear the Chat moves to the new conversation", async ({ app, kbench }) => {
  await openProject(app, kbench);
  kbench.tellClaude("Prime", "said before the clear");
  await app.viewButton("Chat", "left").click();
  const chat = app.chat("Prime");
  await expect(chat).toContainText("Made-up reply to: said before the clear");

  kbench.tellClaude("Prime", "clear");
  await expect(chat).not.toContainText("said before the clear");
  kbench.tellClaude("Prime", "said after the clear");
  await expect(chat).toContainText("Made-up reply to: said after the clear");
});
