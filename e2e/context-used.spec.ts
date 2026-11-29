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
  // Its name shows, with nothing reported yet beside it.
  await expect(app.headerSession).toBeVisible();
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

  // However long the Session's name, the ring stays whole and in sight.
  const name = "a Claude Session with a name long enough to fill the whole top bar";
  await app.createClaudeSession("project", { name });
  await expect(app.marker("sidebar", name, "idle")).toBeVisible();
  await app.terminalIn("right", name).click();
  await expect(app.headerSession).toHaveText(name);
  kbench.tellClaude(
    name,
    `statusline ${claudeReport({ model: "Opus 5.5", used: 12, tokens: 24_000, window: 200_000 })}`,
  );
  await page.setViewportSize({ width: 800, height: 600 });
  await expect(meter).toHaveText("12");
  await expect(meter).toBeInViewport({ ratio: 1 });
});

test("each Pane's label bar shows a Context used ring for the Session its Pane shows, following the right Pane's Tab, and none on a Rail", async ({
  app,
  kbench,
  page,
}) => {
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.workspace("project").getByRole("button", { name: "project" }).click();
  await expect(app.marker("sidebar", "Prime", "idle")).toBeVisible();
  await expect(app.marker("sidebar", "Worker", "idle")).toBeVisible();
  await expect(app.terminalIn("right", "Worker")).toBeVisible();
  kbench.tellClaude(
    "Prime",
    `statusline ${claudeReport({ model: "Opus 5.5", used: 41.6, tokens: 84_000, window: 200_000 })}`,
  );
  kbench.tellClaude(
    "Worker",
    `statusline ${claudeReport({ model: "Sonnet 5.5", used: 12.4, tokens: 24_800, window: 200_000 })}`,
  );

  // A ring with the bare number inside, for each Pane's own Session.
  await expect(app.paneContextUsed("left")).toHaveText("42");
  await expect(app.paneContextUsed("left")).toHaveAttribute(
    "aria-valuetext",
    "42% used, Opus 5.5",
  );
  await expect(app.paneContextUsed("right")).toHaveText("12");
  await expect(app.paneContextUsed("right")).toHaveAttribute(
    "aria-valuetext",
    "12% used, Sonnet 5.5",
  );
  // No Model text in a label bar: the tooltip carries it, with the tokens.
  await expect(app.pane("left").getByText("Opus 5.5", { exact: true })).toHaveCount(0);
  await expect(app.pane("right").getByText("Sonnet 5.5", { exact: true })).toHaveCount(0);
  await app.paneContextUsed("right").focus();
  await expect(page.getByRole("tooltip")).toHaveText("Sonnet 5.5 · 25k of 200k tokens");

  // A shell in the right Pane shows none; back on the Worker's Tab, the Worker's ring returns.
  await app.createSession("project");
  await expect(app.terminalIn("right", "session 1")).toBeVisible();
  await expect(app.paneContextUsed("right")).toHaveCount(0);
  await expect(app.paneContextUsed("left")).toHaveText("42");
  await app.rightTab("Worker").click();
  await expect(app.terminalIn("right", "Worker")).toBeVisible();
  await expect(app.paneContextUsed("right")).toHaveText("12");

  // A shut Pane's Rail has no ring.
  await app.shutPane("left");
  await expect(app.rail("left", "Prime")).toBeVisible();
  await expect(app.paneContextUsed("left")).toHaveCount(0);
  await expect(app.paneContextUsed("right")).toHaveText("12");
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
  await expect(page.getByRole("tooltip")).toHaveText(
    "42% used · Opus 5.5 · 84k of 200k tokens",
  );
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
