import { type FileHandle, open } from "node:fs/promises";
import { basename } from "node:path";
import type { ChatPage } from "../shared/chat-protocol.ts";
import { ChatBuilder, isTurnStart } from "./chat-entries.ts";
import { readLinesBackward } from "./transcript-pager.ts";

/*
 * Reads a Chat from Claude Code's transcript file. With `chat-entries.ts`, which turns its
 * lines into k-bench's own items, it is the one place in k-bench that knows those files. A
 * page is read backwards from the end of the file, or from a cursor (`transcript-pager.ts`),
 * and a follower then reads on from the latest page as Claude Code writes.
 */

/** The conversation a transcript file at `path` holds: Claude Code names it for it. */
function conversationOf(path: string): string {
  return basename(path, ".jsonl");
}

/** About how many turns a page holds. */
const TURNS_PER_PAGE = 20;

/**
 * A cursor is where a page starts in its conversation's file, which Claude Code only ever
 * appends to, so it keeps pointing at the same turn. It names the conversation too, so a
 * cursor from before a `/clear` is never read against the new conversation's file.
 */
function cursorFor(path: string, offset: number): string {
  return `${conversationOf(path)}:${offset}`;
}

/** The offset a cursor holds for the file at `path`, or undefined if it isn't one for it. */
function offsetOf(path: string, cursor: string): number | undefined {
  const at = cursor.lastIndexOf(":");
  if (cursor.slice(0, at) !== conversationOf(path)) return undefined;
  const offset = Number(cursor.slice(at + 1));
  return Number.isSafeInteger(offset) && offset >= 0 ? offset : undefined;
}

/**
 * The page of the Chat in the file at `path` that ends at `before`, a cursor a page answered.
 * A cursor the file no longer reaches (it shrank, was replaced, or the conversation is
 * another one) answers `changed`, and any other failure to read it `unreadable`, never an
 * error.
 */
export async function readPageBefore(path: string, before: string): Promise<ChatPage> {
  const end = offsetOf(path, before);
  if (end === undefined) return { status: "changed" };
  let file: FileHandle;
  try {
    file = await open(path, "r");
  } catch {
    return { status: "changed" };
  }
  try {
    const { size } = await file.stat();
    if (!(await startsALine(file, end, size))) return { status: "changed" };
    const { lines, start } = await readLinesBackward(
      file,
      end,
      isTurnStart,
      TURNS_PER_PAGE,
    );
    const builder = new ChatBuilder();
    for (const line of lines) builder.add(line);
    return pageOf(path, builder, start);
  } catch {
    return { status: "unreadable" };
  } finally {
    await file.close();
  }
}

function pageOf(path: string, builder: ChatBuilder, start: number): ChatPage {
  return {
    status: "ok",
    turns: builder.turns,
    start: cursorFor(path, start),
    before: start > 0 ? cursorFor(path, start) : null,
  };
}

/** What a follower's read found. */
export type Followed =
  /** The latest page, to replace what came before; `resumed` when it starts at `from`. */
  | { kind: "page"; page: ChatPage; resumed: boolean }
  /**
   * Lines were added since, which changed the builder's turns or queue. `turn` is what they
   * say of the Session's turn that no hook does.
   */
  | { kind: "added"; turn: "started" | "interrupted" | undefined }
  | { kind: "nothing" };

/**
 * Follows the conversation in the file at `path`: its latest page first, or the one starting
 * at the cursor `from` if that still reaches into it, then each line as Claude Code writes
 * it. A file that isn't there is a conversation with no messages yet, since Claude Code
 * writes it only once the first one is sent. A file that shrank is read afresh. Reads may
 * overlap: each waits for the one before, so a line is only ever added once.
 */
export class ConversationFollower {
  /** The turns since the page's start, once a page has been read. */
  builder = new ChatBuilder();
  readonly path: string;
  private from: string | undefined;
  /** How far the file has been read, to the end of a whole line; undefined before the page. */
  private end: number | undefined;
  private unreadable = false;
  /** The last read asked for, settled once it is done. */
  private reading: Promise<unknown> = Promise.resolve();

  constructor(path: string, from?: string) {
    this.path = path;
    this.from = from;
  }

  /** Follows only what is written after `offset`, with no page first. */
  static after(path: string, offset: number): ConversationFollower {
    const follower = new ConversationFollower(path);
    follower.end = offset;
    return follower;
  }

  read(): Promise<Followed> {
    const read = this.reading.then(() => this.readOn());
    this.reading = read.catch(() => undefined);
    return read;
  }

  private async readOn(): Promise<Followed> {
    let file: FileHandle;
    try {
      file = await open(this.path, "r");
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
      if (!missing) return this.cannotRead();
      if (this.end === 0) return { kind: "nothing" };
      this.builder = new ChatBuilder();
      this.end = 0;
      this.unreadable = false;
      return { kind: "page", page: pageOf(this.path, this.builder, 0), resumed: false };
    }
    try {
      const { size } = await file.stat();
      if (this.end === undefined || size < this.end)
        return await this.readPage(file, size);
      if (size === this.end) return { kind: "nothing" };
      return (await this.addLines(file, this.end, size))
        ? { kind: "added", turn: this.builder.takeTurn() }
        : { kind: "nothing" };
    } catch {
      return this.cannotRead();
    } finally {
      await file.close();
    }
  }

  /** Says so once, then reads the page afresh when the file can be read again. */
  private cannotRead(): Followed {
    this.end = undefined;
    if (this.unreadable) return { kind: "nothing" };
    this.unreadable = true;
    return { kind: "page", page: { status: "unreadable" }, resumed: false };
  }

  private async readPage(file: FileHandle, size: number): Promise<Followed> {
    this.unreadable = false;
    this.builder = new ChatBuilder();
    const from = this.from === undefined ? undefined : offsetOf(this.path, this.from);
    this.from = undefined;
    const resumed = from !== undefined && (await startsALine(file, from, size));
    const start = resumed
      ? from
      : (await readLinesBackward(file, size, isTurnStart, TURNS_PER_PAGE)).start;
    this.end = start;
    await this.addLines(file, start, size);
    // Those are in the page, and a turn it tells of is an old one.
    this.builder.takeChanges();
    this.builder.takeTurn();
    return { kind: "page", page: pageOf(this.path, this.builder, start), resumed };
  }

  /** Adds the whole lines between two offsets; the rest is one still being written. */
  private async addLines(
    file: FileHandle,
    start: number,
    size: number,
  ): Promise<boolean> {
    const bytes = Buffer.alloc(size - start);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, start);
    const whole = bytes.subarray(0, bytesRead).lastIndexOf(NEWLINE) + 1;
    for (const line of bytes.subarray(0, whole).toString("utf8").split("\n")) {
      if (line.trim() !== "") this.builder.add(line);
    }
    this.end = start + whole;
    return whole > 0;
  }
}

const NEWLINE = 0x0a;

/** Whether a line of a file of `size` bytes starts at `offset`. */
async function startsALine(
  file: FileHandle,
  offset: number,
  size: number,
): Promise<boolean> {
  if (offset > size) return false;
  if (offset === 0) return true;
  const byte = Buffer.alloc(1);
  await file.read(byte, 0, 1, offset - 1);
  return byte[0] === NEWLINE;
}
