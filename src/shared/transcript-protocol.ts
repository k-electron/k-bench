/**
 * A Transcript as the server sends it (`GET /api/sessions/:id/transcript`): k-bench's own
 * shape of a Claude conversation, so the browser never sees Claude Code's transcript format,
 * which only the server's Transcript reader (`src/server/transcript.ts`) knows.
 *
 * Imported by the browser too, so this file has no imports and no Node APIs.
 */

/** How a tool call's input is shown. */
export type TranscriptToolInput =
  /** A shell command, shown as code. */
  | { form: "command"; command: string }
  /** A change to a file, shown as a diff of `before` and `after` (empty for a new file). */
  | { form: "edit"; path: string; before: string; after: string }
  /** Any other input, as indented JSON. */
  | { form: "json"; json: string };

/** What a tool call answered. */
export interface TranscriptToolResult {
  text: string;
  isError: boolean;
  /** The text was cut to a fixed size. */
  truncated: boolean;
}

/** One thing in a turn, in the order it happened. */
export type TranscriptItem =
  /** A message the owner sent. */
  | { kind: "prompt"; text: string }
  /** Claude's text, as Markdown. */
  | { kind: "reply"; text: string }
  /** Claude's thinking, when the transcript holds its text. Shown folded. */
  | { kind: "thinking"; text: string }
  /**
   * A tool call and its result, shown folded to one line: the tool's `name` and a `summary`,
   * such as a Bash command's first line or a file's path, or empty.
   */
  | {
      kind: "tool";
      name: string;
      summary: string;
      input: TranscriptToolInput;
      /** Absent until the tool answered. */
      result?: TranscriptToolResult;
    }
  /** An entry the reader doesn't recognise, or a line that isn't JSON, as it was. Shown folded. */
  | { kind: "raw"; json: string };

/** A tool call item. */
export type TranscriptToolItem = Extract<TranscriptItem, { kind: "tool" }>;

/**
 * A message the owner sent and everything up to their next one. A page's first turn may
 * start with no prompt, when the conversation's file starts with something else.
 */
export interface TranscriptTurn {
  items: TranscriptItem[];
}

/**
 * One page of a Transcript, or why there is none:
 * - `ok`: the turns, oldest first, and `before`, an opaque cursor for the page before them,
 *   null at the conversation's start. A conversation with no messages yet, whose file Claude
 *   Code hasn't written, has no turns.
 * - `shell`: the Session is a shell, which has no Transcript.
 * - `restart`: Claude Code hasn't reported the conversation's file, as one started before
 *   k-bench followed transcripts never does; a restart reports it.
 * - `unreadable`: the file is there but can't be read.
 * - `changed`: the cursor no longer reaches into the conversation's file; reopen it.
 */
export type TranscriptPage =
  | { status: "ok"; turns: TranscriptTurn[]; before: string | null }
  | { status: "shell" | "restart" | "unreadable" | "changed" };

/** The path that asks for a Session's Transcript: its latest page, or the page `before`. */
export function transcriptPath(sessionId: string, before?: string): string {
  const path = `/api/sessions/${encodeURIComponent(sessionId)}/transcript`;
  return before === undefined ? path : `${path}?before=${encodeURIComponent(before)}`;
}
