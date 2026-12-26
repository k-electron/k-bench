import type { ChatItem, ChatToolItem } from "../../src/shared/chat-protocol.ts";

/*
 * How a turn is drawn: what the owner and Claude said to each other in full, and everything
 * Claude did in between as one folded block of steps.
 */

/** Something Claude did, or that happened, between two pieces of conversation. */
export type ChatStep = Extract<
  ChatItem,
  { kind: "tool" | "thinking" | "notice" | "raw" }
>;

/** A piece of a turn, `at` its first item's place in the turn. */
export type ChatBlock =
  | { kind: "item"; at: number; item: Exclude<ChatItem, ChatStep> }
  | { kind: "steps"; at: number; steps: ChatStep[] };

function isStep(item: ChatItem): item is ChatStep {
  return (
    item.kind === "tool" ||
    item.kind === "thinking" ||
    item.kind === "notice" ||
    item.kind === "raw"
  );
}

/** A turn's items as blocks: steps in a row are one. */
export function blocksOf(items: readonly ChatItem[]): ChatBlock[] {
  const blocks: ChatBlock[] = [];
  items.forEach((item, at) => {
    const last = blocks.at(-1);
    if (!isStep(item)) blocks.push({ kind: "item", at, item });
    else if (last?.kind === "steps") last.steps.push(item);
    else blocks.push({ kind: "steps", at, steps: [item] });
  });
  return blocks;
}

/** The step Claude is on: the last call not answered yet, since it can make several at once. */
export function currentStep(steps: readonly ChatStep[]): ChatToolItem | undefined {
  return steps.findLast((step) => step.kind === "tool" && !step.result) as
    | ChatToolItem
    | undefined;
}

/** What a kind of tool does, done to `n` things and while it does it. */
interface Doing {
  done: (n: number) => string;
  now: string;
  /** It counts the things, each once, rather than the calls. */
  things?: true;
}

const some = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const COMMANDS: Doing = { done: (n) => `ran ${some(n, "command")}`, now: "Running" };
const READS: Doing = {
  done: (n) => `read ${some(n, "file")}`,
  now: "Reading",
  things: true,
};
const EDITS: Doing = {
  done: (n) => `edited ${some(n, "file")}`,
  now: "Editing",
  things: true,
};
const SEARCHES: Doing = { done: (n) => `searched ${some(n, "time")}`, now: "Searching" };
const PAGES: Doing = { done: (n) => `looked up ${some(n, "page")}`, now: "Looking up" };
const AGENTS: Doing = { done: (n) => `ran ${some(n, "subagent")}`, now: "Subagent" };
const SKILLS: Doing = { done: (n) => `used ${some(n, "skill")}`, now: "Skill" };
const TOOLS: Doing = { done: (n) => `used ${some(n, "other tool")}`, now: "Using" };

const BY_TOOL: Record<string, Doing> = {
  Bash: COMMANDS,
  BashOutput: COMMANDS,
  Read: READS,
  Edit: EDITS,
  MultiEdit: EDITS,
  NotebookEdit: EDITS,
  Write: EDITS,
  Glob: SEARCHES,
  Grep: SEARCHES,
  WebSearch: SEARCHES,
  WebFetch: PAGES,
  Agent: AGENTS,
  Task: AGENTS,
  Skill: SKILLS,
};

function doing(tool: ChatToolItem): Doing {
  return BY_TOOL[tool.name] ?? TOOLS;
}

/** What `tool` is doing now, such as "Running · pnpm test". */
export function nowDoing(tool: ChatToolItem): string {
  const { now } = doing(tool);
  return [now, tool.summary || tool.name].join(" · ");
}

/** A block's steps in one line, such as "Ran 12 commands, read 4 files", and how many failed. */
export function summaryOf(steps: readonly ChatStep[]): { text: string; failed: number } {
  const tools = steps.filter((step) => step.kind === "tool");
  const kinds = new Map<Doing, ChatToolItem[]>();
  for (const tool of tools) {
    const kind = doing(tool);
    kinds.set(kind, [...(kinds.get(kind) ?? []), tool]);
  }
  const parts = [...kinds].map(([kind, calls]) =>
    kind.done(kind.things ? new Set(calls.map((c) => c.summary)).size : calls.length),
  );
  const count = (kind: ChatStep["kind"]) => steps.filter((s) => s.kind === kind).length;
  if (count("notice") > 0) parts.push(some(count("notice"), "notice"));
  if (count("raw") > 0) parts.push(some(count("raw"), "other message"));
  if (parts.length === 0) parts.push("thinking");
  const text = parts.join(", ");
  return {
    text: text.charAt(0).toUpperCase() + text.slice(1),
    failed: tools.filter((tool) => tool.result?.isError).length,
  };
}

/** Why Claude Code is Waiting on the owner, as far as the conversation's last items say. */
export function waitingFor(items: readonly ChatItem[]): string {
  const open = items.findLast(
    (item) =>
      (item.kind === "tool" && !item.result) ||
      ((item.kind === "question" || item.kind === "plan") && !item.answered),
  );
  if (open?.kind === "question") return "Claude asked a question";
  if (open?.kind === "plan") return "Claude has a plan for you to approve";
  if (open) return "Claude needs your permission";
  return "Claude is waiting for you";
}
