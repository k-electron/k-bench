import type { Locator } from "@playwright/test";
import { showPromptBox } from "../test/harness/fake-claude.ts";
import { type AppPage, expect, type Kbench, test } from "./harness.ts";

// In a Chat, everything Claude does between two pieces of text folds into one line, which
// opens to its steps, each of which opens to what it did.

async function openSection(
  app: AppPage,
  kbench: Kbench,
  section: string,
  shows: string,
): Promise<Locator> {
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.openWorkspace("project");
  await expect(app.marker("sidebar", "Prime", "idle")).toBeVisible();
  kbench.tellClaude("Prime", `transcript ${section}`);
  await expect(app.terminal("Prime")).toContainText(
    `claude-stub wrote transcript ${section}`,
  );
  await app.viewButton("Chat", "left").click();
  const chat = app.chat("Prime");
  await expect(chat).toContainText(shows);
  return chat;
}

test("the steps between two texts are one line that sums them up, opening to each step and then to what it did", async ({
  app,
  kbench,
}) => {
  const chat = await openSection(app, kbench, "tools", "Checked the made-up project.");
  const step = (name: string | RegExp) => chat.getByRole("button", { name });

  const block = step(/^Ran 2 commands, read 1 file, edited 1 file, ran 1 subagent/);
  await expect(block).toContainText("1 failed");
  await expect(step("Bash · git status")).toHaveCount(0);

  await block.click();
  for (const name of [
    "Thinking",
    "Bash · git status",
    "Read · /project/missing.txt",
    "Edit · /project/notes.txt",
    "Agent · Look around the made-up project",
    "Bash · cat made-up.log",
  ]) {
    await expect(step(name)).toBeVisible();
  }

  const thinking = chat.getByText("Made-up thinking about the project.");
  await step("Thinking").click();
  await expect(thinking).toBeVisible();
  await step("Thinking").click();
  await expect(thinking).toHaveCount(0);

  await step("Bash · git status").click();
  await expect(chat.getByText("nothing to commit")).toBeVisible();

  // A failing tool's result is marked as an error.
  await expect(step("Read · /project/missing.txt")).toContainText("failed");
  await step("Read · /project/missing.txt").click();
  await expect(chat.getByText("File does not exist.")).toBeVisible();

  // An Edit shows as a diff: only the lines it changed are removed and added.
  await step("Edit · /project/notes.txt").click();
  await expect(chat.getByRole("deletion")).toHaveText(["old line"]);
  await expect(chat.getByRole("insertion")).toHaveText(["new line"]);
  await expect(chat.getByText("first line")).toBeVisible();

  // A very long result is cut, and says so.
  await step("Bash · cat made-up.log").click();
  await expect(chat).toContainText("made-up log line 1");
  await expect(chat).not.toContainText("made-up log line 3000");
  await expect(chat.getByText(/cut short/)).toBeVisible();

  // What is open stays open behind the terminal.
  await app.viewButton("Terminal", "left").click();
  await expect(chat).toBeHidden();
  await app.viewButton("Chat", "left").click();
  await expect(chat.getByText("nothing to commit")).toBeVisible();
});

test("while Claude works, the last block says what it is doing now, and then what it did", async ({
  app,
  kbench,
}) => {
  showPromptBox(kbench.instance.config.claudeProgram);
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.openWorkspace("project");
  await expect(app.terminal("Prime")).toContainText("made-up mode on");
  await app.viewButton("Chat", "left").click();
  const chat = app.chat("Prime");
  await app.sendInChat("Prime", "think");
  await expect(chat.getByRole("status").filter({ hasText: "Working" })).toBeVisible();

  // Of two calls at once, the one still running.
  kbench.tellClaude("Prime", "run-tools");
  const block = chat.getByRole("button", { name: /Running · made-up slow check/ });
  await expect(block).toBeVisible();
  await expect(chat.getByRole("status").filter({ hasText: "Working" })).toHaveCount(0);

  // Opened, it stays open through what comes after.
  await block.click();
  const quick = chat.getByRole("button", { name: "Bash · made-up quick check" });
  await expect(quick).toBeVisible();
  kbench.tellClaude("Prime", "finish");
  await expect(chat.getByRole("button", { name: /^Ran 2 commands/ })).toBeVisible();
  await expect(quick).toBeVisible();
});

test("a skill Claude uses is one line of its own that names it", async ({
  app,
  kbench,
}) => {
  const chat = await openSection(
    app,
    kbench,
    "skill",
    "Tidied it with the made-up skill.",
  );
  await expect(chat.getByRole("button", { name: "Skill /made-up-skill" })).toBeVisible();
});

test("skills, commands, pasted text and notices read as what they are, and the owner's own tags as written", async ({
  app,
  kbench,
}) => {
  const chat = await openSection(app, kbench, "tagged", "Conversation compacted");

  await expect(chat.getByText("/made-up-skill", { exact: true })).toBeVisible();
  await expect(chat.getByText("tidy the made-up list", { exact: true })).toBeVisible();
  await expect(chat).toContainText("/model made-up · Set model to Made-up 5");
  await expect(chat).toContainText("! echo made-up");
  await expect(chat).toContainText("Look at <b>this</b>:");
  await expect(chat).not.toContainText("command-name");
  await expect(chat).not.toContainText("system-reminder");
  await expect(chat.getByRole("button", { name: "Pasted text · 2 lines" })).toBeVisible();
});

test("Claude's questions and plans show in full, with what the owner answered", async ({
  app,
  kbench,
}) => {
  const chat = await openSection(app, kbench, "asked", "Off to Southtown.");
  await expect(chat.getByText("Which made-up city?")).toBeVisible();
  await expect(chat.getByText("Southtown", { exact: true })).toBeVisible();
  await expect(chat.getByRole("heading", { name: "First made-up plan" })).toBeVisible();
  await expect(chat.getByText("Declined", { exact: true })).toBeVisible();
  await expect(chat.getByText("Approved", { exact: true })).toBeVisible();
});
