import type { ReactNode } from "react";
import type {
  TranscriptItem,
  TranscriptToolInput,
} from "../../../src/shared/transcript-protocol.ts";
import { CodeBlock } from "./CodeBlock";
import { CopyButton } from "./CopyButton";
import { Markdown } from "./LazyMarkdown";

/** A block folded to one summary line, which a click or tap opens and folds again. */
function Folded({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  return (
    <details className="group rounded-md border border-border/60 text-xs">
      <summary className="cursor-pointer truncate px-2 py-1 text-muted-foreground select-none hover:text-foreground">
        {summary}
      </summary>
      <div className="flex flex-col gap-2 px-2 pb-2">{children}</div>
    </details>
  );
}

/** A tool call's input, as plain text. */
function inputText(input: TranscriptToolInput): string {
  switch (input.form) {
    case "command":
      return input.command;
    case "edit":
      return `${input.path}\n--- before\n${input.before}\n+++ after\n${input.after}`;
    case "json":
      return input.json;
  }
}

/** An entry as it was in the file: indented when it is JSON, else as it was. */
function rawText(json: string): string {
  try {
    return JSON.stringify(JSON.parse(json), null, 2);
  } catch {
    return json;
  }
}

/** One item of a Transcript turn: the owner's message and Claude's replies in full, the rest folded. */
export function TranscriptItemView({ item }: { item: TranscriptItem }) {
  switch (item.kind) {
    case "prompt":
      return (
        <div className="flex max-w-full flex-col items-end gap-0.5 self-end">
          <Markdown text={item.text} className="rounded-lg bg-muted px-3 py-2" />
          <CopyButton text={item.text} label="Copy message" />
        </div>
      );
    case "reply":
      return (
        <div className="flex flex-col items-start gap-0.5">
          <Markdown text={item.text} className="w-full" />
          <CopyButton text={item.text} label="Copy reply" />
        </div>
      );
    case "thinking":
      return (
        <Folded summary="Thinking">
          <div className="whitespace-pre-wrap break-words">{item.text}</div>
        </Folded>
      );
    case "tool":
      return (
        <Folded summary={[item.name, item.summary].filter(Boolean).join(" · ")}>
          <CodeBlock code={inputText(item.input)} />
          {item.result && <CodeBlock code={item.result.text} />}
        </Folded>
      );
    case "raw":
      return (
        <Folded summary="Unrecognised entry">
          <CodeBlock code={rawText(item.json)} />
        </Folded>
      );
  }
}
