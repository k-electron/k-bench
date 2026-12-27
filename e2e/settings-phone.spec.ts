import { expect, test } from "./harness.ts";

// Runs on the `phone` project: the gear is in the drawer.

test("the gear in the phone's drawer opens Settings, closing the drawer; choosing a Session in it leaves", async ({
  app,
  kbench,
  page,
}) => {
  await app.openDrawer();
  await app.createWorkspace(kbench.instance.makeFolder("project"), { name: "alpha" });
  await expect(app.workspace("alpha")).toBeVisible();
  await page.reload();
  await expect(app.terminal("Prime")).toContainText("claude-stub ready");

  await app.openDrawer();
  await app.settingsButton.tap();

  await expect(app.drawer).toHaveCount(0);
  await expect(app.settingsTitle).toBeVisible();
  await expect(app.terminal("Prime")).toHaveCount(0);
  await expect(app.contextUsedField("Yellow from")).toHaveValue("150");

  await app.openDrawer();
  await app.session("Prime").tap();
  await expect(app.terminal("Prime")).toBeVisible();
  await expect(app.settingsTitle).toHaveCount(0);
});
