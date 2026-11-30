import type { FileHandle } from "node:fs/promises";

/** How much of a transcript file is read at a time, backwards. */
const CHUNK_BYTES = 64 * 1024;

const NEWLINE = 0x0a;

/** Whole lines read back from a point in a transcript file. */
export interface PagedLines {
  /** The lines, oldest first, without their newlines. Blank lines are left out. */
  lines: string[];
  /** Where the first of them starts in the file, in bytes: 0 when they reach its start. */
  start: number;
}

/**
 * Reads whole lines of `file` backwards from the byte offset `end` (just after a newline, or
 * the file's size) until they hold `turnsWanted` turn starts (lines `isTurnStart` accepts),
 * or the file's start. The lines start at the last turn start found, or at the file's start.
 *
 * It reads `CHUNK_BYTES` at a time, so a long conversation costs what a short one does to
 * open, and a line longer than a chunk, as some of Claude Code's bookkeeping lines are, is
 * joined across chunks. A last line with no newline is one Claude Code is still writing, and
 * is left out.
 */
export async function readLinesBackward(
  file: FileHandle,
  end: number,
  isTurnStart: (line: string) => boolean,
  turnsWanted: number,
): Promise<PagedLines> {
  const lines: string[] = [];
  let turns = 0;
  /** Takes the line in `bytes` (with its newline); true once there are enough turns. */
  const take = (bytes: Buffer): boolean => {
    const line = bytes.toString("utf8").replace(/\n$/, "");
    if (line.trim() === "") return false;
    lines.push(line);
    return isTurnStart(line) && ++turns >= turnsWanted;
  };
  const done = (start: number): PagedLines => ({ lines: lines.reverse(), start });

  // The bytes read but not yet taken, which end at the end of the line being joined: the
  // rest of each chunk read so far, oldest first.
  let pending: Buffer[] = [];
  // Whether a newline has been seen, so `pending` ends a whole line, not one being written.
  let whole = false;
  let position = end;
  while (position > 0) {
    const size = Math.min(CHUNK_BYTES, position);
    position -= size;
    const chunk = Buffer.alloc(size);
    await file.read(chunk, 0, size, position);
    // chunk[0, unread) is not yet part of a line taken or dropped.
    let unread = size;
    for (let i = size - 1; i >= 0; i--) {
      if (chunk[i] !== NEWLINE) continue;
      // The newline at i ends the line before; the line after it starts at i + 1.
      if (whole && take(Buffer.concat([chunk.subarray(i + 1, unread), ...pending]))) {
        return done(position + i + 1);
      }
      whole = true;
      pending = [];
      unread = i + 1;
    }
    if (whole) pending.unshift(chunk.subarray(0, unread));
  }
  if (whole && pending.length > 0) take(Buffer.concat(pending));
  return done(0);
}
