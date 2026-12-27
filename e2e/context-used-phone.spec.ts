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
  await expect(meter).toHaveAttribute("aria-valuetext", "60k tokens, 30% used, Opus 5.5");
  // The phone's title is short of room, so a ring with the bare number in its centre.
  await expect(meter).toHaveText("60");
  await expect(app.phoneTitle.getByText("Opus 5.5", { exact: true })).toBeVisible();
});

test("the drawer shows a ring with the number inside on each reporting Claude Session's row, and the Sessions sheet shows none", async ({
  app,
  kbench,
  page,
}) => {
  await app.openDrawer();
  await app.createWorkspace(kbench.instance.makeFolder("project"), { name: "alpha" });
  await expect(app.workspace("alpha")).toBeVisible();
  await page.reload();
  await expect(app.terminal("Prime")).toContainText("claude-stub ready");

  kbench.tellClaude(
    "Prime",
    `statusline ${claudeReport({ model: "Opus 5.5", used: 30, tokens: 60_000, window: 200_000 })}`,
  );
  await expect(app.contextUsed("title")).toHaveText("60");

  await app.openDrawer();
  const ring = app.sessionContextUsed("Prime");
  await expect(ring).toHaveText("60");
  await expect(ring).toHaveAttribute("aria-valuetext", "60k tokens, 30% used, Opus 5.5");
  // A Claude Session that hasn't reported yet shows none.
  await expect(app.sessionContextUsed("Worker")).toHaveCount(0);
  // The ring has no tap of its own: a tap on it goes to its row, which opens its Session and
  // closes the drawer. Forced, since the row underneath is what takes it.
  await ring.tap({ force: true });
  await expect(app.drawer).toHaveCount(0);

  await app.openSessionsSheet();
  await expect(app.sheetRow("Prime")).toBeVisible();
  await expect(
    app.sessionsSheet.getByRole("meter", { name: "Context used", exact: true }),
  ).toHaveCount(0);
});
