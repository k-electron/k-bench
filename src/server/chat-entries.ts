import {
  type ChatChange,
  type ChatItem,
  type ChatToolInput,
  type ChatTurn,
  type PromptPart,
  type QueuedMessage,
  withoutReminders,
} from "../shared/chat-protocol.ts";

/*
 * Claude Code's transcript entries, one JSON object per line, turned into k-bench's own Chat
 * items. Claude Code documents where its transcripts live but not their lines, which change
 * between releases, so this knows only the shapes seen. Most lines are bookkeeping, and new
 * kinds of it keep appearing, so a line of a type it doesn't know is hidden unless it carries
 * a message, which then shows raw rather than as an error (ADR-0005).
 */

/** Bookkeeping that carries a message, though never one of the conversation's. */
const HIDDEN_MESSAGES = new Set(["api-request-blob"]);

/** How much of an entry a raw item keeps; the rest is cut. */
const RAW_LIMIT = 4_000;

type Entry = Record<string, unknown>;

/** `value` as a JSON object's fields, or undefined when it is anything else. */
function entryOf(value: unknown): Entry | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Entry)
    : undefined;
}

function parse(line: string): Entry | undefined {
  try {
    return entryOf(JSON.parse(line));
  } catch {
    return undefined;
  }
}

function messageContent(entry: Entry): unknown {
  return entryOf(entry.message)?.content;
}

/** A content block's text, when it is a text block. */
function textOf(block: unknown): string | undefined {
  const { type, text } = entryOf(block) ?? {};
  return type === "text" && typeof text === "string" ? text : undefined;
}

/** What is inside the first `<name>` tag of `text`, trimmed, or undefined without one. */
function tagged(text: string, name: string): string | undefined {
  return new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim();
}

/**
 * Whether `text` is all in the tags `names`, as Claude Code writes its own, rather than a
 * message that mentions one.
 */
function isInTags(text: string, ...names: string[]): boolean {
  const any = names.join("|");
  return (
    new RegExp(`^\\s*<(?:${any})>`).test(text) &&
    new RegExp(`</(?:${any})>\\s*$`).test(text)
  );
}

/** Terminal colours and styles, which a command's output may hold. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: escape sequences start with one
const STYLES = /\x1b\[[0-9;]*m/g;

/** Text Claude Code marked as pasted. Its closing tag repeats the opening one's `id`. */
const PASTED = /<pasted_content\b[^>]*>\n?([\s\S]*?)\n?<\/pasted_content\b[^>]*>/g;

/** A message's text as parts: what Claude Code marked as pasted apart from the rest. */
function partsOf(text: string): PromptPart[] {
  const parts: PromptPart[] = [];
  const addText = (piece: string) => {
    if (piece.trim() !== "") parts.push({ kind: "text", text: piece.trim() });
  };
  let end = 0;
  for (const match of text.matchAll(PASTED)) {
    addText(text.slice(end, match.index));
    parts.push({ kind: "pasted", text: match[1] ?? "" });
    end = match.index + match[0].length;
  }
  addText(text.slice(end));
  return parts;
}

/**
 * What the text of a user entry is. Only `item`s that are the owner's start a turn. An
 * `output` belongs to the command before it, and undefined is text that shows nothing.
 */
type UserText =
  | { startsTurn: boolean; item: ChatItem }
  | { startsTurn: false; output: string }
  | undefined;

const COMMAND_TAGS = ["command-name", "command-message", "command-args"];
const OUTPUT_TAGS = ["local-command-stdout", "local-command-stderr"];
const SHELL_OUTPUT_TAGS = ["bash-stdout", "bash-stderr"];

/** What Claude Code queues for Claude that the owner didn't write. */
const isNotOwners = (text: string) =>
  isInTags(text, "task-notification") || /^\s*<agent-message\b/.test(text);

/** One of Claude Code's own commands or its output, from the tags it writes them in. */
function localCommand(text: string): UserText {
  const name = tagged(text, "command-name");
  if (name !== undefined) {
    const command = [name, tagged(text, "command-args")].filter(Boolean).join(" ");
    return { startsTurn: true, item: { kind: "command", command, output: "" } };
  }
  const printed = OUTPUT_TAGS.map((tag) => tagged(text, tag)).filter(
    (output) => output !== undefined,
  );
  if (printed.length === 0) return undefined;
  const output = printed.join("\n").replace(STYLES, "").trim();
  return { startsTurn: false, output };
}

/**
 * What a user entry's `text` is. Claude Code also records its own injected text (`isMeta`),
 * compaction summaries, commands, and messages from agents and tasks as user entries. What
 * the owner wrote has the origin `human`, so tags in it are their own, except around a skill
 * or custom command; Claude Code's own commands and their output have none.
 */
function userText(entry: Entry, text: string): UserText {
  if (entry.isMeta === true || entry.isSidechain === true) return undefined;
  if (entry.isCompactSummary === true) {
    const summary = withoutReminders(text).trim();
    return { startsTurn: false, item: { kind: "compacted", summary } };
  }
  const origin = entryOf(entry.origin)?.kind;
  const unsaid = origin === undefined;
  if (origin === "task-notification" || (unsaid && isInTags(text, "task-notification"))) {
    const summary = tagged(text, "summary") ?? "Background task update";
    return { startsTurn: false, item: { kind: "notice", text: summary } };
  }
  if (!unsaid && origin !== "human") return undefined;
  if (/^\[Request interrupted by user[^\]]*\]$/.test(text.trim())) {
    return { startsTurn: false, item: { kind: "interrupted" } };
  }
  if (unsaid) {
    if (isInTags(text, "bash-input")) {
      const command = tagged(text, "bash-input") ?? "";
      return { startsTurn: true, item: { kind: "shell", command, output: "" } };
    }
    if (isInTags(text, ...SHELL_OUTPUT_TAGS)) {
      const output = SHELL_OUTPUT_TAGS.map((tag) => tagged(text, tag))
        .filter(Boolean)
        .join("\n")
        .replace(STYLES, "");
      return { startsTurn: false, output };
    }
    if (isInTags(text, ...COMMAND_TAGS, ...OUTPUT_TAGS, "local-command-caveat")) {
      return localCommand(text);
    }
  }
  const name = isInTags(text, ...COMMAND_TAGS) && tagged(text, "command-name");
  if (name) {
    const parts: PromptPart[] = [
      { kind: "skill", name: name.replace(/^\//, "") },
      ...partsOf(tagged(text, "command-args") ?? ""),
    ];
    return { startsTurn: true, item: { kind: "prompt", parts } };
  }
  const parts = partsOf(withoutReminders(text));
  if (parts.length === 0) return undefined;
  return { startsTurn: true, item: { kind: "prompt", parts } };
}

/** The text of a user entry, or undefined when it holds none, or a tool's result. */
function userEntryText(entry: Entry): string | undefined {
  const content = messageContent(entry);
  if (typeof content === "string") return content;
  // A message with an image is a list of blocks; a tool result never comes with text.
  if (!Array.isArray(content)) return undefined;
  if (content.some((block) => entryOf(block)?.type === "tool_result")) return undefined;
  const texts = content.map(textOf).filter((text) => text !== undefined);
  return texts.length > 0 ? texts.join("\n") : undefined;
}

/** What `entry` is when it is text the owner sent, or Claude Code wrote as if they had. */
function readUserText(entry: Entry): UserText {
  if (entry.type === "system" && entry.subtype === "local_command") {
    return typeof entry.content === "string" ? localCommand(entry.content) : undefined;
  }
  if (entry.type !== "user") return undefined;
  const text = userEntryText(entry);
  return text === undefined ? undefined : userText(entry, text);
}

/** What Claude Code calls `entry`: its ID, or when it was written for one without. */
function idOf(entry: Entry): string | undefined {
  return stringOf(entry.uuid) ?? stringOf(entry.timestamp);
}

/** `item` with the ID of the `entry` it is from, if the owner sent it. */
function identified(item: ChatItem, entry: Entry): ChatItem {
  const id = idOf(entry);
  const sent = item.kind === "prompt" || item.kind === "command" || item.kind === "shell";
  return sent && id !== undefined ? { ...item, id } : item;
}

/** Whether the line is something the owner sent, which starts a turn. */
export function isTurnStart(line: string): boolean {
  const entry = parse(line);
  return entry !== undefined && readUserText(entry)?.startsTurn === true;
}

function raw(line: string): ChatItem {
  return {
    kind: "raw",
    json: line.length > RAW_LIMIT ? `${line.slice(0, RAW_LIMIT)}…` : line,
  };
}

/** How much of a tool's result a Chat keeps; the rest is cut. */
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
function inputOf(name: string, input: Entry): ChatToolInput {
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

/** Questions Claude asks the owner, from its tool call's input, or undefined for none. */
function questionItem(input: Entry): ChatItem | undefined {
  const asked = Array.isArray(input.questions) ? input.questions : [];
  const questions = asked
    .map((question) => stringOf(entryOf(question)?.question))
    .filter((question) => question !== undefined)
    .map((question) => ({ question }));
  return questions.length > 0 ? { kind: "question", questions } : undefined;
}

/** What Claude's call to the tool `name` shows: most as a tool call, some as conversation. */
function callItem(name: string, input: Entry): ChatItem {
  if (name === "AskUserQuestion") {
    const question = questionItem(input);
    if (question) return question;
  }
  const plan = stringOf(input.plan);
  if (name === "ExitPlanMode" && plan) return { kind: "plan", plan };
  return { kind: "tool", name, summary: summaryOf(input), input: inputOf(name, input) };
}

/** What a call shows once its result, `block`, is in. `details` is the entry's own record. */
function answered(call: ChatItem, block: Entry, details: Entry | undefined): ChatItem {
  const isError = block.is_error === true;
  if (call.kind === "question") {
    const answers = entryOf(details?.answers) ?? {};
    return {
      ...call,
      questions: call.questions.map(({ question }) => {
        const answer = stringOf(answers[question]);
        return answer === undefined ? { question } : { question, answer };
      }),
      answered: isError ? "declined" : "answered",
    };
  }
  if (call.kind === "plan") {
    return { ...call, answered: isError ? "declined" : "approved" };
  }
  if (call.kind !== "tool") return call;
  const full = resultText(block.content);
  const result = {
    text: full.slice(0, RESULT_LIMIT),
    isError,
    truncated: full.length > RESULT_LIMIT,
  };
  return { ...call, result };
}

/** Where an item is: the `item`th of the `turn`th turn. */
interface Place {
  turn: number;
  item: number;
}

/**
 * Builds a Chat's turns from a transcript's lines, given in order as they are written. Each
 * turn starts at something the owner sent and holds everything up to the next; what comes
 * before the first forms a turn of its own.
 */
export class ChatBuilder {
  readonly turns: ChatTurn[] = [];
  /** What the last lines say of the Session's turn that no hook does (`takeTurn`). */
  private turn: "started" | "interrupted" | undefined;
  /** What Claude Code holds until it can take it, oldest first, not only the owner's. */
  private queue: QueuedMessage[] = [];
  /** Where each tool call is, by its ID, for its result to fill in. */
  private readonly calls = new Map<string, Place>();
  /** The command whose output is still to come. */
  private command: Place | undefined;
  /** The items added or changed since `takeChanges`, by place. */
  private changed = new Map<string, Place>();

  /** The owner's messages Claude Code holds until it can take them, oldest first. */
  get queued(): QueuedMessage[] {
    return this.queue.filter(({ text }) => !isNotOwners(text));
  }

  /** The items added or changed since the last call, in the order they first were. */
  takeChanges(): ChatChange[] {
    const places = [...this.changed.values()];
    this.changed = new Map();
    return places.flatMap(({ turn, item }) => {
      const value = this.turns[turn]?.items[item];
      return value ? [{ turn, item, value }] : [];
    });
  }

  /**
   * Whether, since the last call, Claude Code `started` a turn on a message it had queued, or
   * the owner `interrupted` one, whichever was last. No hook tells of either.
   */
  takeTurn(): "started" | "interrupted" | undefined {
    const { turn } = this;
    this.turn = undefined;
    return turn;
  }

  add(line: string): void {
    const entry = parse(line);
    // A subagent's own conversation is left out; its call and result are in the main one.
    if (!entry || entry.isSidechain === true) return;
    const said = readUserText(entry);
    const content = messageContent(entry);
    if (entry.type === "queue-operation") this.changeQueue(entry);
    else if (entry.type === "attachment") this.addQueuedMessage(entry);
    else if (said) this.addSaid(said, entry);
    else if (Array.isArray(content) && entry.isMeta !== true) {
      if (entry.type === "assistant") this.addReply(content, line);
      else if (entry.type === "user") {
        // Text that shows nothing comes here too.
        const answers = content.some((block) => isToolResult(entryOf(block) ?? {}));
        if (answers) this.addResults(entry, content, line);
      } else if (
        !HIDDEN_MESSAGES.has(String(entry.type)) &&
        content.some((block) => textOf(block) !== undefined)
      ) {
        this.push(raw(line));
      }
    }
  }

  /** What the owner sent, or Claude Code wrote as if they had. */
  private addSaid(said: NonNullable<UserText>, entry: Entry): void {
    if ("output" in said) {
      this.addOutput(said.output);
      return;
    }
    const { item, startsTurn } = said;
    if (item.kind === "interrupted") this.turn = "interrupted";
    else if (startsTurn && item.kind === "prompt") {
      this.turn = entry.promptSource === "queued" ? "started" : undefined;
      // Claude Code takes what it queued first, so nothing is left, or it was lost with the
      // Claude Code that held it.
      if (entry.promptSource === "typed") this.queue = [];
    }
    const place = this.push(identified(item, entry), { startsTurn });
    const takesOutput = item.kind === "command" || item.kind === "shell";
    this.command = takesOutput ? place : undefined;
  }

  private push(item: ChatItem, { startsTurn = false } = {}): Place {
    if (startsTurn || this.turns.length === 0) this.turns.push({ items: [] });
    const turn = this.turns.length - 1;
    const items = (this.turns[turn] as ChatTurn).items;
    items.push(item);
    const place = { turn, item: items.length - 1 };
    this.changed.set(`${place.turn} ${place.item}`, place);
    return place;
  }

  private replace(place: Place, item: ChatItem): void {
    (this.turns[place.turn] as ChatTurn).items[place.item] = item;
    this.changed.set(`${place.turn} ${place.item}`, place);
  }

  private at(place: Place): ChatItem | undefined {
    return this.turns[place.turn]?.items[place.item];
  }

  private changeQueue(entry: Entry): void {
    const content = stringOf(entry.content);
    if (entry.operation === "enqueue") {
      if (content !== undefined) this.queue.push({ id: idOf(entry), text: content });
    } else if (entry.operation === "dequeue" || entry.operation === "remove") {
      const at =
        content === undefined ? 0 : this.queue.findIndex(({ text }) => text === content);
      if (at >= 0) this.queue.splice(at, 1);
    } else this.queue = [];
  }

  /**
   * A message Claude Code took from its queue partway through a turn, which it records only
   * as an attachment. It stays in that turn, whose tool calls may still be answered.
   */
  private addQueuedMessage(entry: Entry): void {
    const attachment = entryOf(entry.attachment);
    const prompt = attachment?.prompt;
    if (attachment?.type !== "queued_command") return;
    const text = Array.isArray(prompt)
      ? prompt.map(textOf).filter(Boolean).join("\n")
      : stringOf(prompt);
    if (!text) return;
    const said = userText({ origin: attachment.origin }, text);
    if (said && "item" in said) this.push(identified(said.item, entry));
  }

  private addOutput(output: string): void {
    const command = this.command && this.at(this.command);
    if (!this.command || !command || output === "") return;
    if (command.kind !== "command" && command.kind !== "shell") return;
    const all = [command.output, output]
      .filter(Boolean)
      .join("\n")
      .slice(0, RESULT_LIMIT);
    this.replace(this.command, { ...command, output: all });
  }

  /** Claude's message: a line with any block k-bench doesn't know shows raw, whole. */
  private addReply(content: unknown[], line: string): void {
    const blocks = content.map(entryOf);
    if (!blocks.every((block) => block && isKnownBlock(block))) {
      this.push(raw(line));
      return;
    }
    for (const block of blocks as Entry[]) {
      const { type, id } = block;
      if (type === "text") {
        const reply = textOf(block) ?? "";
        if (reply.trim() !== "") this.push({ kind: "reply", text: reply });
      } else if (type === "thinking") {
        // Claude Code keeps no text of most thinking.
        const thought = stringOf(block.thinking) ?? "";
        if (thought.trim() !== "") this.push({ kind: "thinking", text: thought });
      } else if (isToolUse(block)) {
        const place = this.push(callItem(String(block.name), entryOf(block.input) ?? {}));
        if (typeof id === "string") this.calls.set(id, place);
      } else if (isToolResult(block)) this.answer(block, undefined);
    }
  }

  /** The results of Claude's tool calls, each in its call, or raw when a call isn't here. */
  private addResults(entry: Entry, content: unknown[], line: string): void {
    const details = entryOf(entry.toolUseResult);
    const results = content.map((block) => {
      const result = entryOf(block);
      return result && isToolResult(result) && this.answer(result, details);
    });
    const hasText = content.some((block) => textOf(block) !== undefined);
    if (results.includes(false) || (hasText && results.includes(undefined))) {
      this.push(raw(line));
    }
  }

  /** Fills `result` in to the call it answers; false when that isn't among these turns. */
  private answer(result: Entry, details: Entry | undefined): boolean {
    const place = this.calls.get(String(result.tool_use_id));
    const call = place && this.at(place);
    if (!place || !call) return false;
    this.replace(place, answered(call, result, details));
    return true;
  }
}

/** Claude's own call to a tool, or one the API runs itself, such as the advisor. */
function isToolUse({ type, name }: Entry): boolean {
  return (type === "tool_use" || type === "server_tool_use") && typeof name === "string";
}

function isToolResult({ type }: Entry): boolean {
  return typeof type === "string" && type.endsWith("tool_result");
}

function isKnownBlock(block: Entry): boolean {
  const { type } = block;
  return (
    type === "text" ||
    type === "thinking" ||
    type === "redacted_thinking" ||
    isToolUse(block) ||
    isToolResult(block)
  );
}
