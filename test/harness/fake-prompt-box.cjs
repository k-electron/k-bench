/*
 * The fake Claude Code's prompt box (see `fake-claude.sh`, whose `prompt-box` command turns
 * it on): draws the box Claude Code 2.1 takes messages in, takes keys as it does, and prints
 * what was sent on stdout. It understands pastes, a newline (LF), Backspace, Up (to the first
 * row, until the next key), Ctrl+S (puts the text aside, and back) and Enter, after `\` too. An Esc on its own is printed as
 * `interrupt`. Text put aside is kept in the file named by the first argument and comes
 * back once a message is sent.
 */
const { existsSync, readFileSync, unlinkSync, writeFileSync, writeSync, openSync } =
  require("node:fs");

const stashed = process.argv[2];
const screen = openSync("/dev/tty", "w");
const MARKER = "\u276f\u00a0";
let text = "";
/** How many rows of the drawing are above the cursor. */
let above = 0;
let onFirstRow = false;

if (existsSync(stashed)) {
  text = readFileSync(stashed, "utf8");
  unlinkSync(stashed);
}

/** Leaves the cursor at the top of the box, with the box gone. */
function erase() {
  writeSync(screen, `${above > 0 ? `\x1b[${above}A` : ""}\r\x1b[J`);
  above = 0;
}

function draw() {
  erase();
  const rule = "\u2500".repeat(Math.max(3, Math.min(process.stderr.columns ?? 40, 40)));
  const shell = text.startsWith("!");
  const rows = (shell ? text.slice(1) : text).split("\n");
  const marker = shell ? "!\u00a0" : MARKER;
  const box = rows.map((row, index) => (index === 0 ? marker : "  ") + row);
  if (text === "") box[0] += '\x1b[2mTry "a made-up suggestion"\x1b[0m';
  const aside = existsSync(stashed) ? "  made-up effort \u00b7 draft stashed\r\n" : "";
  writeSync(
    screen,
    `${aside}${rule}\r\n${box.join("\r\n")}\r\n${rule}\r\n  made-up mode on`,
  );
  const at = onFirstRow ? 0 : rows.length - 1;
  const column = 2 + [...(rows[at] ?? "")].length;
  writeSync(screen, `\x1b[${rows.length + 1 - at}A\r\x1b[${column}C`);
  above = at + 1 + (aside === "" ? 0 : 1);
}

function finish(message) {
  erase();
  process.stdout.write(message);
  process.exit(0);
}

function take(input) {
  let rest = input;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching terminal input
  onFirstRow = /^\x1b[[O]A$/.test(input);
  while (rest !== "") {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: matching terminal input
    const paste = /^\x1b\[200~([\s\S]*?)\x1b\[201~/.exec(rest);
    if (paste) {
      text += paste[1];
      rest = rest.slice(paste[0].length);
      continue;
    }
    // biome-ignore lint/suspicious/noControlCharactersInRegex: matching terminal input
    const other = /^\x1b[[O][\d;?<]*[A-Za-z~]/.exec(rest);
    if (other) {
      rest = rest.slice(other[0].length);
      continue;
    }
    const key = [...rest][0];
    rest = rest.slice(key.length);
    if (key === "\x1b") finish("interrupt");
    else if (key === "\x7f") text = text.slice(0, -1);
    else if (key === "\n") text += "\n";
    else if (key === "\x13") {
      const before = existsSync(stashed) ? readFileSync(stashed, "utf8") : "";
      if (text !== "") writeFileSync(stashed, text);
      else if (before !== "") unlinkSync(stashed);
      text = text !== "" ? "" : before;
    } else if (key === "\r") {
      if (text.endsWith("\\")) text = `${text.slice(0, -1)}\n`;
      else if (text.trim() !== "" && text !== "!") finish(text.trimEnd());
    } else if (key >= " ") text += key;
  }
  draw();
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", take);
// A smaller window loses the rows under the cursor.
process.on("SIGWINCH", draw);
draw();
