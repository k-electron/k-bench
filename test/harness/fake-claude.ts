import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { pollUntil } from "./poll.ts";
import type { TerminalClient } from "./terminal.ts";

const STUB = join(import.meta.dirname, "fake-claude.sh");
const PROMPT_BOX = join(import.meta.dirname, "fake-prompt-box.cjs");

/**
 * Puts the fake Claude Code (`fake-claude.sh`) in a folder of `root` and returns its path,
 * for the instance config's Claude Code program. The conversations it saves live beside it,
 * so each test instance has its own.
 */
export function installFakeClaude(root: string): string {
  // Hidden, so it does not show up when a test lists the folders of the instance's root.
  const folder = join(root, ".fake-claude");
  mkdirSync(folder, { recursive: true });
  const program = join(folder, "claude");
  copyFileSync(STUB, program);
  chmodSync(program, 0o755);
  const box = join(folder, "fake-prompt-box");
  writeFileSync(box, `#!${process.execPath}\n${readFileSync(PROMPT_BOX, "utf8")}`);
  chmodSync(box, 0o755);
  return program;
}

/**
 * Makes the fake Claude Code at `program` take messages in a prompt box, as Claude Code does,
 * from its next start on. Without it, it reads plain lines and k-bench can't send to it.
 */
export function showPromptBox(program: string): void {
  writeFileSync(join(dirname(program), "prompt-box"), "");
}

/**
 * Makes the fake Claude Code at `program` ignore `--settings` from its next start on, as
 * Claude Code does when hooks can't run (an untrusted folder, or `disableAllHooks`).
 */
export function ignoreClaudeSettings(program: string): void {
  writeFileSync(join(dirname(program), "ignore-settings"), "");
}

/** What the fake Claude Code printed for the attempt that started (see `fakeClaudeArgs`). */
async function lastStart(terminal: TerminalClient): Promise<string> {
  await terminal.waitForOutput("claude-stub ready");
  const starts = terminal.output.split("claude-stub cwd:");
  return starts[starts.length - 1] ?? "";
}

/**
 * The arguments the fake Claude Code printed, in order, once it has started, leaving out
 * `--settings` and its value (see `fakeClaudeSettings`). A restart may try twice (resume,
 * then a fresh start), and the screen shows both: this is the attempt that started, the last
 * one.
 */
export async function fakeClaudeArgs(terminal: TerminalClient): Promise<string[]> {
  const last = await lastStart(terminal);
  return [...last.matchAll(/claude-stub arg: ([^\r\n]+)/g)].map(
    (match) => match[1] as string,
  );
}

/**
 * The `--settings` the fake Claude Code started with, without their hooks, or undefined when
 * it had none. Like `fakeClaudeArgs`, it is the attempt that started.
 */
export async function fakeClaudeSettings(
  terminal: TerminalClient,
): Promise<Record<string, unknown> | undefined> {
  const line = /claude-stub settings: ([^\r\n]+)/.exec(await lastStart(terminal));
  return line ? JSON.parse(line[1] as string) : undefined;
}

/**
 * The status line setting the fake Claude Code started with, without its command (k-bench's
 * wrapper), or "none" when the settings set no status line. Like `fakeClaudeArgs`, it is the
 * attempt that started.
 */
export async function fakeClaudeStatusLineSetting(
  terminal: TerminalClient,
): Promise<Record<string, unknown> | "none"> {
  const line = /claude-stub status line setting: ([^\r\n]+)/.exec(
    await lastStart(terminal),
  );
  if (!line) throw new Error("the fake Claude Code printed no status line setting");
  return line[1] === "none" ? "none" : JSON.parse(line[1] as string);
}

const STATUS_LINE_OUTPUT = /claude-stub statusline: ([^\r\n]*)\r?\n/g;

/**
 * Runs the status line in the fake Claude Code with `input` (JSON, kept short: it is typed
 * as one line) on stdin, as Claude Code does, and returns what it printed.
 */
export async function runFakeStatusLine(
  terminal: TerminalClient,
  input: string,
): Promise<string> {
  const before = [...terminal.output.matchAll(STATUS_LINE_OUTPUT)].length;
  terminal.run(`statusline ${input}`);
  const run = await pollUntil(
    () => {
      const runs = [...terminal.output.matchAll(STATUS_LINE_OUTPUT)];
      return runs.length > before ? runs.at(-1) : undefined;
    },
    { description: `the status line to run on ${input}` },
  );
  return run[1] as string;
}

/**
 * The conversation the fake Claude Code is on, as of its latest start or `clear`. It reports
 * one only once its SessionStart hooks have run.
 */
export function fakeClaudeConversation(terminal: TerminalClient): string | undefined {
  const reports = [
    ...terminal.output.matchAll(/claude-stub conversation: ([0-9a-f-]+)/g),
  ];
  return reports[reports.length - 1]?.[1];
}

/**
 * The conversations the fake Claude Code at `program` has saved, those it can resume: each
 * has a transcript file named after it.
 */
export function fakeClaudeSavedConversations(program: string): string[] {
  try {
    return readdirSync(join(dirname(program), "conversations"))
      .filter((file) => file.endsWith(".jsonl"))
      .map((file) => file.slice(0, -".jsonl".length));
  } catch {
    return [];
  }
}

/**
 * Makes the fake Claude Code at `program` leave `transcript_path` out of SessionStart from
 * its next start or `clear` on, as Claude Code did before it reported one, or, with `omit`
 * false, report it again.
 */
export function omitTranscriptPath(program: string, omit = true): void {
  const knob = join(dirname(program), "no-transcript-path");
  if (omit) writeFileSync(knob, "");
  else rmSync(knob, { force: true });
}

/**
 * Makes the fake Claude Code at `program` report a `transcript_path` not named for the
 * conversation from its next start or `clear` on.
 */
export function misnameTranscriptPath(program: string): void {
  writeFileSync(join(dirname(program), "misnamed-transcript-path"), "");
}

/**
 * Has the fake Claude Code in `terminal` append one section of its made-up ready-made
 * transcript (such as "basic", see `fake-claude.sh`) to its conversation's file.
 */
export async function writeReadyMadeTranscript(
  terminal: TerminalClient,
  section: string,
): Promise<void> {
  terminal.run(`transcript ${section}`);
  await terminal.waitForOutput(`claude-stub wrote transcript ${section}`);
}
