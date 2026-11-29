import { expect, test } from "./harness.ts";
import { usageReading } from "./usage-readings.ts";

// Runs on the `phone` project: the Usage limits show in the drawer.

test("the phone's drawer shows the Usage limits once a Claude Session reports them", async ({
  app,
  kbench,
  page,
}) => {
  await app.openDrawer();
  await app.createWorkspace(kbench.instance.makeFolder("project"), { name: "alpha" });
  await expect(app.workspace("alpha")).toBeVisible();
  await expect(app.usageLimits).toHaveCount(0);
  // Loading k-bench opens the Open Workspace, starting its Prime.
  await page.reload();
  await expect(app.terminal("Prime")).toContainText("claude-stub ready");

  kbench.tellClaude("Prime", `statusline ${usageReading({ fiveHour: 42, weekly: 7 })}`);
  await app.openDrawer();

  await expect(app.usageLimit("5-hour limit")).toHaveAttribute("aria-valuenow", "42");
  await expect(app.usageLimit("5-hour limit")).toContainText("42%");
  await expect(app.usageLimit("Weekly limit")).toHaveAttribute("aria-valuenow", "7");
  await expect(app.usageLimit("Weekly limit")).toContainText("7%");
});
