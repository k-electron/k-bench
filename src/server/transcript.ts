import { type FileHandle, open } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import type { TranscriptPage } from "../shared/transcript-protocol.ts";
import { isTurnStart, turnsOf } from "./transcript-entries.ts";
import { readLinesBackward } from "./transcript-pager.ts";

/*
 * The Transcript reader: the one place in k-bench that knows Claude Code's transcript files.
 * Nothing else parses them. It reads a page of turns backwards from the end of the file, or
 * from a cursor (`transcript-pager.ts`), and turns Claude Code's entries into k-bench's own
 * items (`transcript-entries.ts`).
 */

/** The conversation a transcript file at `path` holds: Claude Code names it for it. */
function conversationOf(path: string): string {
  return basename(path, ".jsonl");
}

/**
 * The transcript file a hook reported for `conversation`, or null unless it is an absolute
 * path to a file named for the conversation, `<conversation>.jsonl` (ADR-0005: anything else
 * is ignored, never guessed at). k-bench never builds the path itself.
 */
export function transcriptFileOf(conversation: string, reported: string): string | null {
  return isAbsolute(reported) && basename(reported) === `${conversation}.jsonl`
    ? reported
    : null;
}

/** About how many turns a page holds. */
export const TURNS_PER_PAGE = 20;

/**
 * A cursor is where a page starts in its conversation's file, which Claude Code only ever
 * appends to, so it keeps pointing at the same turn. It names the conversation too, so a cursor from before a `/clear` is never read
 * against the new conversation's file.
 */
function cursorFor(path: string, offset: number): string {
  return `${conversationOf(path)}:${offset}`;
}

/** The offset a cursor holds for the file at `path`, or undefined if it isn't one for it. */
function offsetOf(path: string, cursor: string): number | undefined {
  const at = cursor.lastIndexOf(":");
  if (cursor.slice(0, at) !== conversationOf(path)) return undefined;
  const offset = Number(cursor.slice(at + 1));
  return Number.isSafeInteger(offset) && offset > 0 ? offset : undefined;
}

/**
 * A page of the Transcript in the file at `path`: the latest, or with `before`, a cursor a
 * page answered, the one before that page. A file that isn't there is a conversation with no
 * messages yet, since Claude Code writes the file only once the first one is sent. A cursor
 * the file no longer reaches (it shrank, was replaced, or the conversation is another one)
 * answers `changed`, and any other failure to read it `unreadable`, never an error.
 */
export async function readTranscriptPage(
  path: string,
  before?: string,
): Promise<TranscriptPage> {
  const end = before === undefined ? undefined : offsetOf(path, before);
  if (before !== undefined && end === undefined) return { status: "changed" };
  let file: FileHandle;
  try {
    file = await open(path, "r");
  } catch (error) {
    if (end !== undefined) return { status: "changed" };
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? { status: "ok", turns: [], before: null }
      : { status: "unreadable" };
  }
  try {
    const { size } = await file.stat();
    if (end !== undefined && !(await endsALine(file, end, size))) {
      return { status: "changed" };
    }
    const { lines, start } = await readLinesBackward(
      file,
      end ?? size,
      isTurnStart,
      TURNS_PER_PAGE,
    );
    return {
      status: "ok",
      turns: turnsOf(lines),
      before: start > 0 ? cursorFor(path, start) : null,
    };
  } catch {
    return { status: "unreadable" };
  } finally {
    await file.close();
  }
}

/** Whether `offset` is in a file of `size` bytes, just after one of its newlines. */
async function endsALine(
  file: FileHandle,
  offset: number,
  size: number,
): Promise<boolean> {
  if (offset > size) return false;
  const byte = Buffer.alloc(1);
  await file.read(byte, 0, 1, offset - 1);
  return byte[0] === 0x0a;
}
