import type { BrowserContext, Locator, Page } from "@playwright/test";
import { expect, test } from "./harness.ts";

/** Where test Links point: never on the network, since every test routes it (`answerOffline`). */
const SITE = "https://links.k-bench.test";

/** Answers every address under `SITE` in `context`'s browser tabs, so a run never leaves the machine. */
async function answerOffline(context: BrowserContext): Promise<void> {
  await context.route(`${SITE}/**`, (route) =>
    route.fulfill({ contentType: "text/plain", body: "a Link opened" }),
  );
}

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

/**
 * A shell command that prints `text` as a terminal hyperlink (OSC 8) to `address`. Each `''`
 * in the arguments is dropped by the shell, so splitting a word with one keeps the typed
 * command from showing what the Session prints.
 */
function printHyperlink(address: string, text: string): string {
  return `printf '\\033]8;;%s\\033\\\\%s\\033]8;;\\033\\\\\\n' ${address} ${text}`;
}

/** The middle of where `text` is drawn inside `terminal`, in page coordinates. */
async function drawnAt(
  terminal: Locator,
  text: string,
): Promise<{ x: number; y: number }> {
  return terminal.evaluate((root, wanted) => {
    // Through `root.ownerDocument`: the page's DOM globals are not typed in this project.
    const doc = root.ownerDocument;
    const textNodes = doc.createTreeWalker(root, 4); // 4 is NodeFilter.SHOW_TEXT
    for (let node = textNodes.nextNode(); node; node = textNodes.nextNode()) {
      const at = (node.textContent ?? "").indexOf(wanted);
      if (at < 0) continue;
      const range = doc.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + wanted.length);
      const box = range.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    }
    throw new Error(`${wanted} is not drawn in the terminal`);
  }, text);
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

  // Far wider than the terminal, so the hyperlink wraps; its last word is on a later row.
  const path = Array.from({ length: 40 }, (_, i) => `part${i}`).join("-");
  const address = `${SITE}/${path}/wrapped-end`;
  await app.runCommand(
    terminal,
    printHyperlink(`${SITE}/${path}/wrapped''-end`, `${SITE}/${path}/wrapped''-end`),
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
  // Far wider than the terminal, so it wraps and would open cut off.
  const path = Array.from({ length: 40 }, (_, i) => `part${i}`).join("-");
  await app.runCommand(terminal, `echo ${SITE}/edge''-start-${path}`, "part39");

  await clickAt(page, await drawnAt(terminal, "local-file-link"), modifier);
  await clickAt(page, await drawnAt(terminal, "edge-start"), modifier);

  // biome-ignore lint/plugin: proving no browser tab opens needs a wait; nothing else would signal it.
  await page.waitForTimeout(1_000);
  expect(context.pages()).toHaveLength(1);
});
