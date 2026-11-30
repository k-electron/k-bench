import { type AppPage, expect, type Kbench, test } from "./harness.ts";

// In a Transcript, Claude's thinking and each tool call fold to one summary line, so a turn
// is easy to skim, and open on a click to show the call and what it answered.

async function openToolsTranscript(app: AppPage, kbench: Kbench) {
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.openWorkspace("project");
  await expect(app.marker("sidebar", "Prime", "idle")).toBeVisible();
  kbench.tellClaude("Prime", "transcript tools");
  await expect(app.terminal("Prime")).toContainText("claude-stub wrote transcript tools");
  await app.transcriptToggle("left").click();
  const transcript = app.transcript("Prime");
  await expect(transcript).toContainText("Checked the made-up project.");
  return transcript;
}

test("thinking and tool calls start folded to their summaries, and a click opens and folds each", async ({
  app,
  kbench,
}) => {
  const transcript = await openToolsTranscript(app, kbench);
  const folded = (summary: string) =>
    transcript.getByRole("group").filter({ hasText: summary });

  for (const summary of [
    "Thinking",
    "Bash · git status",
    "Read · /project/missing.txt",
    "Edit · /project/notes.txt",
    "Agent · Look around the made-up project",
    "Bash · cat made-up.log",
  ]) {
    await expect(transcript.getByText(summary, { exact: true })).toBeVisible();
  }
  const thinking = transcript.getByText("Made-up thinking about the project.");
  await expect(thinking).toBeHidden();
  await transcript.getByText("Thinking", { exact: true }).click();
  await expect(thinking).toBeVisible();
  await transcript.getByText("Thinking", { exact: true }).click();
  await expect(thinking).toBeHidden();

  // A Bash call shows its command as code, and its output.
  const bash = folded("Bash · git status");
  await expect(bash.getByText("nothing to commit")).toBeHidden();
  await bash.getByText("Bash · git status").click();
  await expect(bash.getByRole("code").filter({ hasText: "git log -1" })).toBeVisible();
  await expect(bash.getByText("nothing to commit")).toBeVisible();
  await expect(bash.getByText("Error", { exact: true })).toHaveCount(0);

  // A failing tool's result is marked as an error.
  const read = folded("Read · /project/missing.txt");
  await read.getByText("Read · /project/missing.txt").click();
  await expect(read.getByText("File does not exist.")).toBeVisible();
  await expect(read.getByText("Error", { exact: true })).toBeVisible();

  // An Edit shows as a diff: only the lines it changed are removed and added.
  const edit = folded("Edit · /project/notes.txt");
  await edit.getByText("Edit · /project/notes.txt").click();
  await expect(edit.getByRole("deletion")).toHaveText(["old line"]);
  await expect(edit.getByRole("insertion")).toHaveText(["new line"]);
  await expect(edit.getByText("first line")).toBeVisible();

  // A very long result is cut, and says so.
  const long = folded("Bash · cat made-up.log");
  await long.getByText("Bash · cat made-up.log").click();
  await expect(long).toContainText("made-up log line 1");
  await expect(long).not.toContainText("made-up log line 3000");
  await expect(long.getByText(/cut short/)).toBeVisible();

  // What opened lasts only while the Transcript is open.
  await app.closeTranscript("Prime");
  await app.transcriptToggle("left").click();
  await expect(transcript.getByText("Bash · git status")).toBeVisible();
  await expect(transcript.getByText("nothing to commit")).toBeHidden();
});
