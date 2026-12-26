/**
 * Reads Claude Code's screen, to tell whether it takes typed text now. No hook fires when
 * Claude Code opens a menu or a dialog, so the screen is the only thing that says. Text typed
 * at anything but the prompt box could pick an option or approve a tool, so only a prompt box
 * this knows counts, and anything else, such as one a later Claude Code draws differently,
 * reads as none (ADR-0013).
 */

/** A tmux pane's screen, as the driver reads it (`TmuxDriver.screen`). */
export interface PaneScreen {
  /** Each row's text, with its styles as SGR escape sequences. */
  rows: string[];
  /** Where the program's cursor is, or null while it hides it. */
  cursor: { row: number } | null;
}

/** The box Claude Code takes the owner's messages in, while it has the cursor. */
export interface PromptBox {
  /** Whether it runs what is typed in the shell (`!`) rather than sending it to Claude. */
  shell: boolean;
  /** Whether it holds text the owner hasn't sent. */
  draft: boolean;
  /** Whether Claude Code says it holds more such text, put aside. */
  stashed: boolean;
}

/** The box's first row: its marker and a no-break space, unlike a menu's or a past message's. */
const MARKER = /^[❯!]\u00a0/;
/** The rules above and below the box. The one above can end in a label. */
const RULE = /^───/;
/** The rule above a draft too tall for the box, whose first rows are scrolled off. */
const SCROLLED = /^─── ↑ \d+ more ─/;
/** What the line over the box says while text is put aside. */
const STASHED = /\bdraft stashed\b/;
/** The box's other rows line up under its text. */
const CONTINUED = /^( {2}|\s*$)/;

/** The prompt box on `screen`, or undefined when Claude Code isn't showing one with the cursor. */
export function promptBox({ rows, cursor }: PaneScreen): PromptBox | undefined {
  if (!cursor) return undefined;
  const { plain, typed } = readStyles(rows);
  const row = (at: number) => plain[at] ?? "";
  const end = plain.findIndex((text, at) => at > cursor.row && RULE.test(text));
  if (end < 0) return undefined;
  for (let at = cursor.row; at > 0; at--) {
    if (MARKER.test(row(at))) {
      if (!RULE.test(row(at - 1))) return undefined;
      // What Claude Code suggests in an empty box is faint; the owner's own text never is.
      const text = typed.slice(at, end).join("").slice(2);
      return {
        shell: row(at).startsWith("!"),
        draft: text.trim() !== "",
        stashed: STASHED.test(row(at - 2)),
      };
    }
    // A shell command keeps its marker on the first row in view, so this isn't one.
    if (SCROLLED.test(row(at)))
      return { shell: false, draft: true, stashed: STASHED.test(row(at - 1)) };
    if (!CONTINUED.test(row(at))) return undefined;
  }
  return undefined;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: escape sequences start with one
const ESCAPE = /\x1b(?:\[([\d;:]*)([A-Za-z])|\][^\x07\x1b]*(?:\x07|\x1b\\)|[()].|.)/g;

/**
 * Each row's text without its styles, and the same without its faint text. A style set on one
 * row lasts into the next, as tmux prints them.
 */
function readStyles(rows: readonly string[]): { plain: string[]; typed: string[] } {
  let faint = false;
  const plain: string[] = [];
  const typed: string[] = [];
  for (const row of rows) {
    let all = "";
    let bright = "";
    let end = 0;
    const take = (text: string) => {
      all += text;
      if (!faint) bright += text;
    };
    for (const match of row.matchAll(ESCAPE)) {
      take(row.slice(end, match.index));
      end = match.index + match[0].length;
      if (match[2] === "m") faint = faintAfter(match[1] ?? "", faint);
    }
    take(row.slice(end));
    plain.push(all);
    typed.push(bright);
  }
  return { plain, typed };
}

/** Whether text is faint after the SGR parameters `codes`. */
function faintAfter(codes: string, before: boolean): boolean {
  let faint = before;
  const all = codes.split(";");
  for (let at = 0; at < all.length; at++) {
    const code = Number(all[at]?.split(":")[0]);
    // A colour's own parameters follow it: `38;5;n` or `38;2;r;g;b`.
    if ((code === 38 || code === 48 || code === 58) && !all[at]?.includes(":")) {
      at += all[at + 1] === "5" ? 2 : 4;
    } else if (code === 2) faint = true;
    else if (code === 0 || code === 22) faint = false;
  }
  return faint;
}
