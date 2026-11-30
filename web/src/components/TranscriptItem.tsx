import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { TranscriptItem } from "../../../src/shared/transcript-protocol.ts";
import { CodeBlock } from "./CodeBlock";
import { CopyButton } from "./CopyButton";
import { LazyMarkdown } from "./LazyMarkdown";
import { LinkedText } from "./LinkedText";
import { TranscriptTool } from "./TranscriptTool";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible";

/** A block folded to one summary line, which a click or tap opens and folds again. */
function Folded({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  return (
    <Collapsible role="group" className="rounded-md border border-border/60 text-xs">
      <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-1 px-2 py-1 text-left text-muted-foreground select-none hover:text-foreground [&[data-state=open]>svg]:rotate-90">
        <ChevronRightIcon className="size-3 shrink-0 transition-transform" />
        <span className="truncate">{summary}</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-2 px-2 pb-2">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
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
          <LazyMarkdown text={item.text} className="rounded-lg bg-muted px-3 py-2" />
          <CopyButton text={item.text} label="Copy message" />
        </div>
      );
    case "reply":
      return (
        <div className="flex flex-col items-start gap-0.5">
          <LazyMarkdown text={item.text} className="w-full" />
          <CopyButton text={item.text} label="Copy reply" />
        </div>
      );
    case "thinking":
      return (
        <Folded summary="Thinking">
          <div className="whitespace-pre-wrap break-words">
            <LinkedText pieces={[{ text: item.text }]} />
          </div>
        </Folded>
      );
    case "tool":
      return (
        <Folded summary={[item.name, item.summary].filter(Boolean).join(" · ")}>
          <TranscriptTool item={item} />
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
