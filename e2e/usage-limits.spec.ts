import { type AppPage, expect, type Kbench, test } from "./harness.ts";
import { usageReading } from "./usage-readings.ts";

test("the Usage limits show in the sidebar once a Claude Session reports them, on every device", async ({
  app,
  otherDevice,
  kbench,
}) => {
  await openPrime(app, kbench);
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

test("a limit ahead of Pace shows its Pace as signed text, and one behind shows a minus", async ({
  app,
  kbench,
}) => {
  await openPrime(app, kbench);

  // 60% used with 4 of its 5 hours left is 40 ahead; 7% with an hour of the week left is 92 behind.
  kbench.tellClaude(
    "Prime",
    `statusline ${usageReading({ fiveHour: { used: 60, resetsIn: 4 * 3600 }, weekly: 7 })}`,
  );

  await expect(app.usageLimit("5-hour limit")).toContainText("+40");
  await expect(app.usageLimit("Weekly limit")).toContainText("−92");
});

test("a maxed limit reads Maxed with its time to reset", async ({ app, kbench }) => {
  await openPrime(app, kbench);

  kbench.tellClaude(
    "Prime",
    `statusline ${usageReading({ fiveHour: { used: 100, resetsIn: 2.5 * 3600 + 30 }, weekly: 7 })}`,
  );

  await expect(app.usageLimit("5-hour limit")).toContainText("Maxed");
  await expect(app.usageLimit("5-hour limit")).toContainText("2h 30m");
});

test("a limit whose reset time passes is announced as out of date with its last value, and the other is not", async ({
  app,
  kbench,
}) => {
  await openPrime(app, kbench);

  // The 5-hour limit resets a few seconds after this reading, and no newer reading follows.
  kbench.tellClaude(
    "Prime",
    `statusline ${usageReading({ fiveHour: { used: 42, resetsIn: 6 }, weekly: 7 })}`,
  );
  const fiveHour = app.usageLimit("5-hour limit");
  await expect(fiveHour).toHaveAttribute("aria-valuenow", "42");
  await expect(fiveHour).not.toHaveAttribute("aria-valuetext", /out of date/);

  await expect(fiveHour).toHaveAttribute("aria-valuetext", /out of date/, {
    timeout: 15_000,
  });
  await expect(fiveHour).toHaveAttribute("aria-valuetext", /42%/);
  const weekly = app.usageLimit("Weekly limit");
  await expect(weekly).toHaveAttribute("aria-valuetext", /7%/);
  await expect(weekly).not.toHaveAttribute("aria-valuetext", /out of date/);
});

test("the collapsed sidebar shows both Usage limits by name with their values", async ({
  app,
  kbench,
}) => {
  await openPrime(app, kbench);
  await app.collapseSidebar();
  await expect(app.expandSidebarButton).toBeVisible();

  kbench.tellClaude("Prime", `statusline ${usageReading({ fiveHour: 42, weekly: 7 })}`);

  await expect(app.usageLimit("5-hour limit")).toHaveAttribute("aria-valuenow", "42");
  await expect(app.usageLimit("5-hour limit")).toContainText("42");
  await expect(app.usageLimit("Weekly limit")).toHaveAttribute("aria-valuenow", "7");
  await expect(app.usageLimit("Weekly limit")).toContainText("7");
});

test("the collapsed sidebar announces a limit whose reset time passes as out of date", async ({
  app,
  kbench,
}) => {
  await openPrime(app, kbench);
  await app.collapseSidebar();
  await expect(app.expandSidebarButton).toBeVisible();

  kbench.tellClaude(
    "Prime",
    `statusline ${usageReading({ fiveHour: { used: 42, resetsIn: 6 }, weekly: 7 })}`,
  );
  const fiveHour = app.usageLimit("5-hour limit");
  await expect(fiveHour).toHaveAttribute("aria-valuenow", "42");
  await expect(fiveHour).not.toHaveAttribute("aria-valuetext", /out of date/);

  await expect(fiveHour).toHaveAttribute("aria-valuetext", /out of date/, {
    timeout: 15_000,
  });
  await expect(app.usageLimit("Weekly limit")).not.toHaveAttribute(
    "aria-valuetext",
    /out of date/,
  );
});

/** Opens a new Workspace, so its Prime runs and can report Usage limits. */
async function openPrime(app: AppPage, kbench: Kbench) {
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.workspace("project").getByRole("button", { name: "project" }).click();
  await expect(app.marker("sidebar", "Prime", "idle")).toBeVisible();
}
