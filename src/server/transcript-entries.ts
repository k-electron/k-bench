import type {
  TranscriptItem,
  TranscriptToolInput,
  TranscriptTurn,
} from "../shared/transcript-protocol.ts";

/*
 * Claude Code's transcript entries, one JSON object per line, turned into k-bench's own
 * Transcript items. Claude Code documents where its transcripts live but not their lines,
 * which change between releases, so this knows only the shapes seen, and anything else
 * becomes a raw item rather than an error (ADR-0005).
 */

/**
 * The entry types Claude Code writes for its own bookkeeping, never part of the
 * conversation: hidden. Any other type the reader doesn't know shows raw.
 */
const BOOKKEEPING = new Set([
  "attachment",
  "system",
  "summary",
  "custom-title",
  "ai-title",
  "agent-name",
  "tag",
  "last-prompt",
  "mode",
  "permission-mode",
  "session-owner",
  "queue-operation",
  "file-history-snapshot",
  "file-history-delta",
  "tools-used",
  "cost-state",
  "derived-from",
  "pr-link",
  "frame-link",
  "atis-latch",
  "api-request",
  "api-request-blob",
  "api-request-shape",
  "data-flow-records",
  "data-flow-incomplete",
  "artifact-autoreact-ledger",
  "artifact-comment-monitor",
]);

/** How much of an entry a raw item keeps; the rest is cut. */
const RAW_LIMIT = 4_000;

type Entry = Record<string, unknown>;

function parse(line: string): Entry | undefined {
  try {
    const entry: unknown = JSON.parse(line);
    return typeof entry === "object" && entry !== null && !Array.isArray(entry)
      ? (entry as Entry)
      : undefined;
  } catch {
    return undefined;
  }
}

function messageContent(entry: Entry): unknown {
  const message = entry.message;
  return typeof message === "object" && message !== null
    ? (message as Entry).content
    : undefined;
}

/** A content block's text, when it is a text block. */
function textOf(block: unknown): string | undefined {
  if (typeof block !== "object" || block === null) return undefined;
  const { type, text } = block as Entry;
  return type === "text" && typeof text === "string" ? text : undefined;
}

/**
 * The text of a message the owner sent, or undefined when `entry` is anything else: Claude
 * Code also records tool results, its own injected text (`isMeta`), compaction summaries and
 * messages from agents and notifications as user entries.
 */
function promptOf(entry: Entry): string | undefined {
  if (entry.type !== "user" || entry.isMeta === true || entry.isSidechain === true) {
    return undefined;
  }
  if (entry.isCompactSummary === true) return undefined;
  const origin = entry.origin as Entry | undefined;
  if (origin?.kind !== undefined && origin.kind !== "human") return undefined;
  const content = messageContent(entry);
  if (typeof content === "string") return content;
  // A message with an image is a list of blocks; a tool result never comes with text.
  if (!Array.isArray(content)) return undefined;
  const texts = content.map(textOf).filter((text) => text !== undefined);
  const others = content.filter((block) => textOf(block) === undefined);
  const hasToolResult = others.some(
    (block) =>
      typeof block === "object" &&
      block !== null &&
      (block as Entry).type === "tool_result",
  );
  return texts.length > 0 && !hasToolResult ? texts.join("\n") : undefined;
}

/** Whether the line is a message the owner sent, which starts a turn. */
export function isTurnStart(line: string): boolean {
  const entry = parse(line);
  return entry !== undefined && promptOf(entry) !== undefined;
}

function raw(line: string): TranscriptItem {
  return {
    kind: "raw",
    json: line.length > RAW_LIMIT ? `${line.slice(0, RAW_LIMIT)}…` : line,
  };
}

/** How much of a tool's result a Transcript keeps; the rest is cut. */
const RESULT_LIMIT = 10_000;

/**
 * The input keys whose value best names what a tool call is about, most telling first: a
 * Bash command, a file, a search, an Agent's task.
 */
const SUMMARY_KEYS = [
  "command",
  "file_path",
  "notebook_path",
  "path",
  "pattern",
  "description",
  "url",
  "query",
  "skill",
];

type ToolItem = Extract<TranscriptItem, { kind: "tool" }>;

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** The first line of the input value that best names the call, or empty. */
function summaryOf(input: Entry): string {
  for (const key of SUMMARY_KEYS) {
    const value = stringOf(input[key])?.trim();
    if (value) return value.split("\n")[0] ?? "";
  }
  return "";
}

/** A tool's input in the form it shows in: a command, a change to a file, or JSON. */
function inputOf(name: string, input: Entry): TranscriptToolInput {
  const command = stringOf(input.command);
  if (name === "Bash" && command !== undefined) return { form: "command", command };
  const path = stringOf(input.file_path) ?? stringOf(input.path);
  if (name === "Edit" && path !== undefined) {
    const before = stringOf(input.old_string);
    const after = stringOf(input.new_string);
    if (before !== undefined && after !== undefined) {
      return { form: "edit", path, before, after };
    }
  }
  if (name === "Write" && path !== undefined) {
    const after = stringOf(input.content) ?? stringOf(input.file_text);
    if (after !== undefined) return { form: "edit", path, before: "", after };
  }
  return { form: "json", json: JSON.stringify(input, null, 2) };
}

/** A tool result's content as text: its text blocks, with anything else, such as an image, named. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map(
      (block) => textOf(block) ?? `[${stringOf((block as Entry | null)?.type) ?? "?"}]`,
    )
    .join("\n");
}

/**
 * What one block of Claude's message adds: undefined for one that shows nothing, such as
 * thinking Claude Code kept no text of, and null for a block k-bench doesn't know, such as a
 * tool the API runs itself, which makes the whole line show raw.
 */
function assistantItem(block: unknown): TranscriptItem | undefined | null {
  if (typeof block !== "object" || block === null) return null;
  const { type, thinking, name, input } = block as Entry;
  if (type === "text") {
    const reply = textOf(block) ?? "";
    return reply.trim() === "" ? undefined : { kind: "reply", text: reply };
  }
  if (type === "thinking") {
    const thought = stringOf(thinking) ?? "";
    return thought.trim() === "" ? undefined : { kind: "thinking", text: thought };
  }
  if (type === "redacted_thinking") return undefined;
  if (type === "tool_use" && typeof name === "string") {
    const fields =
      typeof input === "object" && input !== null && !Array.isArray(input)
        ? (input as Entry)
        : {};
    return {
      kind: "tool",
      name,
      summary: summaryOf(fields),
      input: inputOf(name, fields),
    };
  }
  return null;
}

/**
 * What an entry that doesn't start a turn adds to it: nothing when it is hidden. A tool
 * result adds nothing either: it fills in its call, found in `calls` by the call's ID, so it
 * stays in the turn of the call it answers.
 */
function itemsOf(
  entry: Entry,
  line: string,
  calls: Map<string, ToolItem>,
): TranscriptItem[] {
  if (typeof entry.type === "string" && BOOKKEEPING.has(entry.type)) return [];
  // A subagent's own conversation; its call and result are in the main one.
  if (entry.isSidechain === true) return [];
  if (entry.type === "user" && entry.isMeta === true) return [];
  const content = messageContent(entry);
  if (!Array.isArray(content) || content.length === 0) return [raw(line)];
  if (entry.type === "assistant") {
    const items = content.map(assistantItem);
    if (items.some((item) => item === null)) return [raw(line)];
    const shown: TranscriptItem[] = [];
    for (const [index, item] of items.entries()) {
      if (!item) continue;
      const id = (content[index] as Entry).id;
      if (item.kind === "tool" && typeof id === "string") calls.set(id, item);
      shown.push(item);
    }
    return shown;
  }
  if (entry.type === "user") {
    const answers = content.map((block) => {
      const { type, tool_use_id: id } = (block ?? {}) as Entry;
      return type === "tool_result" && typeof id === "string" ? calls.get(id) : undefined;
    });
    // A result whose call isn't on the page shows raw.
    if (answers.some((call) => call === undefined)) return [raw(line)];
    for (const [index, call] of answers.entries()) {
      const block = content[index] as Entry;
      const full = resultText(block.content);
      (call as ToolItem).result = {
        text: full.slice(0, RESULT_LIMIT),
        isError: block.is_error === true,
        truncated: full.length > RESULT_LIMIT,
      };
    }
    return [];
  }
  return [raw(line)];
}

/**
 * The turns `lines` hold, oldest first. Each starts at a message the owner sent and holds
 * everything up to the next; lines before the first such message form a turn of their own.
 */
export function normalise(lines: string[]): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
  const calls = new Map<string, ToolItem>();
  const add = (items: TranscriptItem[]) => {
    if (items.length === 0) return;
    const last = turns.at(-1);
    if (last) last.items.push(...items);
    else turns.push({ items });
  };
  for (const line of lines) {
    const entry = parse(line);
    if (!entry) {
      add([raw(line)]);
      continue;
    }
    const prompt = promptOf(entry);
    if (prompt !== undefined) turns.push({ items: [{ kind: "prompt", text: prompt }] });
    else add(itemsOf(entry, line, calls));
  }
  return turns;
}
