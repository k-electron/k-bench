import type { Page } from "@playwright/test";
import { expect, test } from "./harness.ts";
import {
  answerOffline,
  drawnAt,
  LONG_PATH,
  printHyperlink,
  SITE,
} from "./link-output.ts";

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

test("Cmd-clicking a hyperlink that wraps, or a plain-text address, opens its whole address in a new browser tab; a plain click opens nothing", async ({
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

  // The hyperlink wraps; its last word is on a later row.
  const address = `${SITE}/${LONG_PATH}/wrapped-end`;
  await app.runCommand(
    terminal,
    printHyperlink(
      `${SITE}/${LONG_PATH}/wrapped''-end`,
      `${SITE}/${LONG_PATH}/wrapped''-end`,
    ),
    "wrapped-end",
  );
  const tail = await drawnAt(terminal, "wrapped-end");

  // A program that doesn't mark its links prints a plain-text address, ending a sentence.
  await app.runCommand(
    terminal,
    `echo see ${SITE}/plain''-text-address.`,
    "plain-text-address.",
  );
  const plainText = await drawnAt(terminal, "plain-text-address");

  // Plain clicks first: had one opened a browser tab, that tab would come before the ones the
  // Cmd-clicks open, so seeing exactly two new tabs shows the plain clicks opened nothing.
  await clickAt(page, tail);
  await clickAt(page, plainText);
  let opened = context.waitForEvent("page");
  await clickAt(page, tail, modifier);
  const hyperlinkTab = await opened;
  await expect(hyperlinkTab).toHaveURL(address);
  expect(await hyperlinkTab.evaluate("window.opener")).toBeNull();

  opened = context.waitForEvent("page");
  await clickAt(page, plainText, modifier);
  const plainTextTab = await opened;
  await expect(plainTextTab).toHaveURL(`${SITE}/plain-text-address`);
  expect(await plainTextTab.evaluate("window.opener")).toBeNull();

  expect(context.pages()).toHaveLength(3);
});

test("Cmd-clicking a file:// hyperlink, or a plain-text address that runs to the right edge, opens nothing", async ({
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
  // It wraps, so it would open cut off.
  await app.runCommand(terminal, `echo ${SITE}/edge''-start-${LONG_PATH}`, "part39");

  await clickAt(page, await drawnAt(terminal, "local-file-link"), modifier);
  await clickAt(page, await drawnAt(terminal, "edge-start"), modifier);

  // biome-ignore lint/plugin: proving no browser tab opens needs a wait; nothing else would signal it.
  await page.waitForTimeout(1_000);
  expect(context.pages()).toHaveLength(1);
});

test("a Cmd-press on a Link released off the terminal opens nothing, even when a later drag ends on that Link", async ({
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
  await app.runCommand(terminal, `echo ${SITE}/pressed''-then-left`, "pressed-then-left");
  const link = await drawnAt(terminal, "pressed-then-left");
  const sidebar = await app.sidebar.boundingBox();
  if (!sidebar) throw new Error("the sidebar is not visible");
  // Below the sidebar's rows, where a press starts nothing.
  const offTerminal = {
    x: sidebar.x + sidebar.width / 2,
    y: sidebar.y + sidebar.height - 20,
  };

  // Pressed on the Link, then dragged off the terminal and released there: no click.
  await page.mouse.move(link.x, link.y);
  await page.keyboard.down(modifier);
  await page.mouse.down();
  await page.mouse.move(offTerminal.x, offTerminal.y, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up(modifier);

  // A plain drag from off the terminal that ends on the Link.
  await page.mouse.down();
  await page.mouse.move(link.x, link.y, { steps: 5 });
  await page.mouse.up();

  // biome-ignore lint/plugin: proving no browser tab opens needs a wait; nothing else would signal it.
  await page.waitForTimeout(1_000);
  expect(context.pages()).toHaveLength(1);
});
