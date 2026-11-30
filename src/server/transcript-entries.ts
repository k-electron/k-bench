import type { TranscriptItem, TranscriptTurn } from "../shared/transcript-protocol.ts";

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

/** What an entry that doesn't start a turn adds to it: nothing when it is hidden. */
function itemsOf(entry: Entry, line: string): TranscriptItem[] {
  if (typeof entry.type === "string" && BOOKKEEPING.has(entry.type)) return [];
  // A subagent's own conversation; its call and result are in the main one.
  if (entry.isSidechain === true) return [];
  if (entry.type === "user" && entry.isMeta === true) return [];
  if (entry.type === "assistant") {
    const content = messageContent(entry);
    const texts = Array.isArray(content) ? content.map(textOf) : [];
    if (texts.length > 0 && texts.every((text) => text !== undefined)) {
      return texts
        .filter((text) => text.trim() !== "")
        .map((text) => ({ kind: "reply", text }));
    }
  }
  return [raw(line)];
}

/**
 * The turns `lines` hold, oldest first. Each starts at a message the owner sent and holds
 * everything up to the next; lines before the first such message form a turn of their own.
 */
export function normalise(lines: string[]): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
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
    else add(itemsOf(entry, line));
  }
  return turns;
}
