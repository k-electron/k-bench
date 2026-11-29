import { expect, test } from "./harness.ts";
import { claudeReport } from "./usage-readings.ts";

test("the top bar shows the Session's Model and Context used once it reports, on every device, and keeps them while it is Stopped", async ({
  app,
  otherDevice,
  kbench,
  page,
}) => {
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.workspace("project").getByRole("button", { name: "project" }).click();
  await expect(app.marker("sidebar", "Prime", "idle")).toBeVisible();
  await expect(app.headerSession).toHaveText("Prime");
  await expect(app.contextUsed("top bar")).toHaveCount(0);

  kbench.tellClaude(
    "Prime",
    `statusline ${claudeReport({ model: "Opus 5.5", used: 41.6, tokens: 84_000, window: 200_000 })}`,
  );

  for (const device of [app, otherDevice]) {
    const meter = device.contextUsed("top bar");
    await expect(meter).toHaveAttribute("aria-valuenow", "42");
    await expect(meter).toHaveAttribute("aria-valuetext", "42% used, Opus 5.5");
    await expect(meter).toContainText("42%");
  }
  const breadcrumb = page
    .getByRole("main")
    .getByRole("navigation", { name: "breadcrumb", exact: true });
  await expect(breadcrumb.getByText("Opus 5.5", { exact: true })).toBeVisible();

  await app.contextUsed("top bar").focus();
  await expect(page.getByRole("tooltip")).toHaveText("Opus 5.5 · 84k of 200k tokens");

  kbench.tellClaude("Prime", "exit 0");
  const meter = app.contextUsed("top bar");
  await expect(meter).toHaveAttribute("aria-valuetext", "42% used, Opus 5.5, Stopped");
  await expect(meter).toHaveAttribute("aria-valuenow", "42");
});

test("the top bar's Context used turns from a bar into a ring when the window narrows, keeping its Model and tooltip", async ({
  app,
  kbench,
  page,
}) => {
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.workspace("project").getByRole("button", { name: "project" }).click();
  await expect(app.marker("sidebar", "Prime", "idle")).toBeVisible();
  kbench.tellClaude(
    "Prime",
    `statusline ${claudeReport({ model: "Opus 5.5", used: 61.2, tokens: 122_000, window: 200_000 })}`,
  );

  // Wide: a bar, with the share and its percent sign beside it.
  const meter = app.contextUsed("top bar");
  await expect(meter).toHaveText("61%");

  // Still the desktop layout, with the sidebar expanded, but the top bar is short of room:
  // a ring with the bare number in its centre.
  await page.setViewportSize({ width: 800, height: 600 });
  await expect(meter).toHaveText("61");
  await expect(meter).toHaveAttribute("aria-valuetext", "61% used, Opus 5.5");
  const breadcrumb = page
    .getByRole("main")
    .getByRole("navigation", { name: "breadcrumb", exact: true });
  await expect(breadcrumb.getByText("Opus 5.5", { exact: true })).toBeVisible();
  await expect(breadcrumb.getByText("Prime", { exact: true })).toBeVisible();
  await meter.focus();
  await expect(page.getByRole("tooltip")).toHaveText("Opus 5.5 · 122k of 200k tokens");

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(meter).toHaveText("61%");
});

test("the expanded sidebar shows a ring without a number on each reporting Claude Session's row, with the detail in its tooltip, and none when collapsed", async ({
  app,
  kbench,
  page,
}) => {
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.workspace("project").getByRole("button", { name: "project" }).click();
  await expect(app.marker("sidebar", "Prime", "idle")).toBeVisible();
  await app.createSessions("project", 1);

  kbench.tellClaude(
    "Prime",
    `statusline ${claudeReport({ model: "Opus 5.5", used: 41.6, tokens: 84_000, window: 200_000 })}`,
  );

  const ring = app.sessionContextUsed("Prime");
  await expect(ring).toHaveAttribute("aria-valuenow", "42");
  await expect(ring).toHaveAttribute("aria-valuetext", "42% used, Opus 5.5");
  // The row is too short to read a number in its ring; the tooltip gives it instead.
  await expect(ring).not.toHaveText(/\d/);
  await ring.hover();
  await expect(page.getByRole("tooltip")).toHaveText("Opus 5.5 · 84k of 200k tokens");
  // A Claude Session that hasn't reported yet, and a shell, show none.
  await expect(app.sessionContextUsed("Worker")).toHaveCount(0);
  await expect(app.sessionContextUsed("session 1")).toHaveCount(0);

  kbench.tellClaude("Prime", "exit 0");
  await expect(ring).toHaveAttribute("aria-valuetext", "42% used, Opus 5.5, Stopped");
  // Its ⋯ menu still works beside the ring.
  await app.sessionMenu("Prime", "Restart");
  await expect(ring).toHaveAttribute("aria-valuetext", "42% used, Opus 5.5");

  await app.collapseSidebar();
  await expect(app.expandSidebarButton).toBeVisible();
  await expect(
    app.sidebar.getByRole("meter", { name: "Context used", exact: true }),
  ).toHaveCount(0);
});
