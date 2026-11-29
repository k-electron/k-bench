import { expect, test } from "./harness.ts";
import { usageReading } from "./usage-readings.ts";

test("the Usage limits show in the sidebar once a Claude Session reports them, on every device", async ({
  app,
  otherDevice,
  kbench,
}) => {
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.workspace("project").getByRole("button", { name: "project" }).click();
  await expect(app.marker("sidebar", "Prime", "idle")).toBeVisible();
  await expect(app.usageLimits).toHaveCount(0);

  kbench.tellClaude("Prime", `statusline ${usageReading({ fiveHour: 42, weekly: 7 })}`);

  for (const device of [app, otherDevice]) {
    await expect(device.usageLimit("5-hour limit")).toHaveAttribute(
      "aria-valuenow",
      "42",
    );
    await expect(device.usageLimit("5-hour limit")).toContainText("42%");
    await expect(device.usageLimit("Weekly limit")).toHaveAttribute("aria-valuenow", "7");
    await expect(device.usageLimit("Weekly limit")).toContainText("7%");
  }
});
