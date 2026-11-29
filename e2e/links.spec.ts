import type { Page } from "@playwright/test";
import { expect, test } from "./harness.ts";
import { answerOffline, drawnAt, printHyperlink, SITE } from "./link-output.ts";

/** Fails the test if any dialog, such as a confirm box, shows on `page`. */
function refuseDialogs(page: Page): void {
  page.on("dialog", (dialog) => {
    throw new Error(`a dialog showed: ${dialog.message()}`);
  });
}

/** The modifier that opens a Link: Cmd on a Mac, Ctrl elsewhere, as the page sees it. */
async function linkModifier(page: Page): Promise<"Meta" | "Control"> {
  const platform = await page.evaluate<string>("navigator.platform");
  return /Mac/.test(platform) ? "Meta" : "Control";
}

/** Clicks at `point`, holding `modifier` if given. */
async function clickAt(
  page: Page,
  point: { x: number; y: number },
  modifier?: "Meta" | "Control",
): Promise<void> {
  // Hover first, as a hand does: a Link is found under the pointer as it moves.
  await page.mouse.move(point.x, point.y);
  if (modifier) await page.keyboard.down(modifier);
  await page.mouse.down();
  await page.mouse.up();
  if (modifier) await page.keyboard.up(modifier);
}

test("Cmd-clicking a hyperlink that wraps opens its whole address in a new browser tab; a plain click opens nothing", async ({
  app,
  kbench,
  page,
  context,
}) => {
  await answerOffline(context);
  refuseDialogs(page);
  const modifier = await linkModifier(page);
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.createSession("project");
  const terminal = app.terminal("session 1");

  // The Session starts with FORCE_HYPERLINK=1, so Claude Code sends hyperlinks inside tmux.
  await app.runCommand(
    terminal,
    "echo force-hyperlink-$FORCE_HYPERLINK",
    "force-hyperlink-1",
  );

  // Far wider than the terminal, so the hyperlink wraps; its last word is on a later row.
  const path = Array.from({ length: 40 }, (_, i) => `part${i}`).join("-");
  const address = `${SITE}/${path}/wrapped-end`;
  await app.runCommand(
    terminal,
    printHyperlink(`${SITE}/${path}/wrapped''-end`, `${SITE}/${path}/wrapped''-end`),
    "wrapped-end",
  );
  const tail = await drawnAt(terminal, "wrapped-end");

  // A plain click first: had it opened a browser tab, that tab would come before the one the
  // Cmd-click opens, so seeing exactly one new tab shows the plain click opened nothing.
  await clickAt(page, tail);
  const opened = context.waitForEvent("page");
  await clickAt(page, tail, modifier);
  const tab = await opened;

  await expect(tab).toHaveURL(address);
  expect(await tab.evaluate("window.opener")).toBeNull();
  expect(context.pages()).toHaveLength(2);
});

test("Cmd-clicking a file:// hyperlink opens nothing", async ({
  app,
  kbench,
  page,
  context,
}) => {
  await answerOffline(context);
  const modifier = await linkModifier(page);
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.createSession("project");
  const terminal = app.terminal("session 1");
  await app.runCommand(
    terminal,
    printHyperlink("file:///etc/hosts", "local-file''-link"),
    "local-file-link",
  );

  await clickAt(page, await drawnAt(terminal, "local-file-link"), modifier);

  // biome-ignore lint/plugin: proving no browser tab opens needs a wait; nothing else would signal it.
  await page.waitForTimeout(1_000);
  expect(context.pages()).toHaveLength(1);
});
