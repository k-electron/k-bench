/**
 * What k-bench types into Claude Code's prompt box for a message sent from a Chat (ADR-0013).
 * Text goes in as pastes, which Claude Code never takes for keys, and one short line at a
 * time: it marks a long paste as pasted text for Claude, which a message isn't.
 */

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
/** Claude Code marks a paste of more than 800 characters, or of a few lines, as pasted. */
const PASTE_LIMIT = 700;

/** Puts the prompt box's text aside; Claude Code brings it back once the next is sent. */
export const STASH = "\x13";
const SUBMIT = "\r";
export const INTERRUPT = "\x1b";

/** The input that types `text`, which `typeable` returned, into the prompt box. */
export function typingOf(text: string): string {
  return text
    .split("\n")
    .map((line) =>
      pieces(line)
        .map((piece) => PASTE_START + piece + PASTE_END)
        .join(""),
    )
    .join("\n");
}

/**
 * The input that types `text` and sends it. Enter after a `\` starts a new line, and after a
 * word starting with `:` picks an emoji, so a space, which Claude Code trims, goes between.
 */
export function sendingOf(text: string): string {
  const takesEnter = /(\\|(^|\s):\S+)$/.test(text);
  return typingOf(takesEnter ? `${text} ` : text) + SUBMIT;
}

/** `line` in pieces short enough to paste, never splitting a character. */
function pieces(line: string): string[] {
  const characters = [...line];
  const all: string[] = [];
  for (let at = 0; at < characters.length; at += PASTE_LIMIT) {
    all.push(characters.slice(at, at + PASTE_LIMIT).join(""));
  }
  return all;
}
