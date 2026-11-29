import { expect, test } from "./harness.ts";
import { claudeReport } from "./usage-readings.ts";

// Runs on the `phone` project: the Model and Context used show in the title.

test("the phone's title shows the Session's Model and Context used, as a ring, once it reports", async ({
  app,
  kbench,
  page,
}) => {
  await app.openDrawer();
  await app.createWorkspace(kbench.instance.makeFolder("project"), { name: "alpha" });
  await expect(app.workspace("alpha")).toBeVisible();
  // Loading k-bench opens the Open Workspace, starting its Prime.
  await page.reload();
  await expect(app.terminal("Prime")).toContainText("claude-stub ready");
  await expect(app.contextUsed("title")).toHaveCount(0);

  kbench.tellClaude(
    "Prime",
    `statusline ${claudeReport({ model: "Opus 5.5", used: 30, tokens: 60_000, window: 200_000 })}`,
  );

  const meter = app.contextUsed("title");
  await expect(meter).toHaveAttribute("aria-valuenow", "30");
  await expect(meter).toHaveAttribute("aria-valuetext", "30% used, Opus 5.5");
  // The phone's title is short of room, so a ring with the bare number in its centre.
  await expect(meter).toHaveText("30");
  await expect(app.phoneTitle.getByText("Opus 5.5", { exact: true })).toBeVisible();
});
