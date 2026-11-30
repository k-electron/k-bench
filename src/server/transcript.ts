import { type FileHandle, open } from "node:fs/promises";
import type { TranscriptPage } from "../shared/transcript-protocol.ts";
import { isTurnStart, normalise } from "./transcript-entries.ts";
import { readLinesBackward } from "./transcript-pager.ts";

/*
 * The Transcript reader: the one place in k-bench that knows Claude Code's transcript files.
 * Nothing else parses them. It reads a page of turns backwards from the end of the file
 * (`transcript-pager.ts`) and turns Claude Code's entries into k-bench's own items
 * (`transcript-entries.ts`).
 */

/** About how many turns a page holds. */
export const TURNS_PER_PAGE = 20;

/**
 * The latest page of the Transcript in the file at `path`. A file that isn't there is a
 * conversation with no messages yet, since Claude Code writes the file only once the first
 * one is sent. Any other failure to read it answers `unreadable`, never an error.
 */
export async function readTranscriptPage(path: string): Promise<TranscriptPage> {
  let file: FileHandle;
  try {
    file = await open(path, "r");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? { status: "ok", turns: [], before: null }
      : { status: "unreadable" };
  }
  try {
    const { size } = await file.stat();
    const { lines, start } = await readLinesBackward(
      file,
      size,
      isTurnStart,
      TURNS_PER_PAGE,
    );
    return {
      status: "ok",
      turns: normalise(lines),
      before: start > 0 ? String(start) : null,
    };
  } catch {
    return { status: "unreadable" };
  } finally {
    await file.close();
  }
}
