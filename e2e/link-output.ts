import type { BrowserContext, Locator } from "@playwright/test";

/** Where test Links point: never on the network, since every test routes it (`answerOffline`). */
export const SITE = "https://links.k-bench.test";

/** A path far wider than any terminal, so an address with it wraps. */
export const LONG_PATH = Array.from({ length: 40 }, (_, i) => `part${i}`).join("-");

/** Answers every address under `SITE` in `context`'s browser tabs, so a run never leaves the machine. */
export async function answerOffline(context: BrowserContext): Promise<void> {
  await context.route(`${SITE}/**`, (route) =>
    route.fulfill({ contentType: "text/plain", body: "a Link opened" }),
  );
}

/**
 * A shell command that prints `text` as a terminal hyperlink (OSC 8) to `address`. Each `''`
 * in the arguments is dropped by the shell, so splitting a word with one keeps the typed
 * command from showing what the Session prints.
 */
export function printHyperlink(address: string, text: string): string {
  return `printf '\\033]8;;%s\\033\\\\%s\\033]8;;\\033\\\\\\n' ${address} ${text}`;
}

/** The middle of where `text` is drawn inside `terminal`, in page coordinates. */
export async function drawnAt(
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
