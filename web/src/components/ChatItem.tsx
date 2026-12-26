import {
  ArrowDownToLineIcon,
  ClipboardListIcon,
  MessageCircleQuestionIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  type ChatItem,
  type PromptPart,
  promptText,
} from "../../../src/shared/chat-protocol.ts";
import type { ChatBlock } from "../chatSteps";
import { Fold, SkillChip } from "./ChatSteps";
import { CodeBlock } from "./CodeBlock";
import { CopyButton } from "./CopyButton";
import { LazyMarkdown } from "./LazyMarkdown";
import { LinkedText } from "./LinkedText";
import { Bubble, BubbleContent } from "./ui/bubble";
import { Marker, MarkerContent, MarkerIcon } from "./ui/marker";
import { Message, MessageContent, MessageFooter } from "./ui/message";

/** A copy button that keeps out of the way until the message has the pointer, if there is one. */
const QUIET =
  "opacity-0 transition-opacity group-hover/message:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100";

/** The owner's message, on their side, with `note` under it when there is more to say. */
export function OwnerMessage({
  parts,
  note,
  faded = false,
}: {
  parts: PromptPart[];
  note?: ReactNode;
  /** Claude Code hasn't recorded it yet. */
  faded?: boolean;
}) {
  return (
    <Message align="end">
      <MessageContent className="gap-1">
        <Bubble
          variant="secondary"
          align="end"
          className={cn("max-w-[85%]", faded && "opacity-60")}
        >
          <BubbleContent className="flex flex-col gap-1.5 rounded-2xl rounded-br-md px-3.5">
            {parts.map((part, at) => {
              // biome-ignore-start lint/suspicious/noArrayIndexKey: a message's parts never move
              if (part.kind === "skill") {
                return (
                  <div key={at}>
                    <SkillChip name={part.name} />
                  </div>
                );
              }
              // Markdown would join the lines the owner broke.
              if (part.kind === "text") {
                return (
                  <div key={at} className="[&_p]:whitespace-pre-line">
                    <LazyMarkdown text={part.text} />
                  </div>
                );
              }
              const lines = part.text.split("\n").length;
              return (
                <Fold
                  key={at}
                  title={`Pasted text · ${lines} ${lines === 1 ? "line" : "lines"}`}
                >
                  <CodeBlock code={part.text} />
                </Fold>
              );
              // biome-ignore-end lint/suspicious/noArrayIndexKey: a message's parts never move
            })}
          </BubbleContent>
          {/* Beside it, where there is always room. Touch selects the text instead. */}
          <CopyButton
            text={promptText(parts)}
            label="Copy message"
            className={cn(
              QUIET,
              "absolute top-1.5 right-full mr-1 pointer-coarse:hidden",
            )}
          />
        </Bubble>
        {note && <MessageFooter className="gap-1.5 px-1">{note}</MessageFooter>}
      </MessageContent>
    </Message>
  );
}

/** Something Claude put to the owner, in a frame, with what came of it. */
function Card({
  icon,
  title,
  outcome,
  children,
}: {
  icon: ReactNode;
  title: string;
  outcome: string;
  children: ReactNode;
}) {
  return (
    <Message>
      <MessageContent>
        <Bubble variant="outline" className="w-full max-w-full">
          <BubbleContent className="flex w-full flex-col gap-3 bg-card p-3.5">
            <Marker className="text-xs font-medium">
              <MarkerIcon>{icon}</MarkerIcon>
              <MarkerContent>{title}</MarkerContent>
              <span className="ml-auto shrink-0">{outcome}</span>
            </Marker>
            {children}
          </BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
  );
}

const ANSWERED = {
  answered: "Answered",
  declined: "Declined",
  approved: "Approved",
} as const;

function Question({ item }: { item: Extract<ChatItem, { kind: "question" }> }) {
  return (
    <Card
      icon={<MessageCircleQuestionIcon />}
      title="Claude asked"
      outcome={item.answered ? ANSWERED[item.answered] : "Waiting for you"}
    >
      {item.questions.map(({ question, answer }) => (
        <div key={question} className="flex flex-col gap-1.5">
          <LazyMarkdown text={question} />
          {answer !== undefined && (
            <Bubble variant="secondary" align="end">
              <BubbleContent className="rounded-2xl rounded-br-md px-3.5">
                <LinkedText pieces={[{ text: answer }]} />
              </BubbleContent>
            </Bubble>
          )}
        </div>
      ))}
    </Card>
  );
}

/** One of Claude Code's own commands, on a quiet line, with what it printed. */
function Command({ command, output }: { command: string; output: string }) {
  const [first = "", ...rest] = output.split("\n");
  return (
    <div className="flex min-w-0 flex-col gap-1 py-1 text-xs text-muted-foreground">
      <Marker className="text-xs">
        <MarkerContent>
          <code className="font-mono text-foreground/80">{command}</code>
          {first !== "" && rest.length === 0 && (
            <>
              {" · "}
              <LinkedText pieces={[{ text: first }]} />
            </>
          )}
        </MarkerContent>
      </Marker>
      {rest.length > 0 && (
        <Fold title="Output">
          <CodeBlock code={output} />
        </Fold>
      )}
    </div>
  );
}

/** One piece of the conversation: what the owner and Claude said, in full. */
export function ChatItemView({
  item,
}: {
  item: Extract<ChatBlock, { kind: "item" }>["item"];
}) {
  switch (item.kind) {
    case "prompt":
      return <OwnerMessage parts={item.parts} />;
    case "reply":
      return (
        <Message>
          <MessageContent className="gap-0.5">
            <Bubble variant="ghost">
              <BubbleContent>
                <LazyMarkdown text={item.text} />
              </BubbleContent>
            </Bubble>
            <CopyButton
              text={item.text}
              label="Copy reply"
              className={cn("-ml-1.5", QUIET)}
            />
          </MessageContent>
        </Message>
      );
    case "question":
      return <Question item={item} />;
    case "plan":
      return (
        <Card
          icon={<ClipboardListIcon />}
          title="Claude's plan"
          outcome={item.answered ? ANSWERED[item.answered] : "Waiting for you"}
        >
          <LazyMarkdown text={item.plan} />
        </Card>
      );
    case "command":
      return <Command command={item.command} output={item.output} />;
    case "shell":
      return (
        <div className="flex flex-col gap-1">
          <CodeBlock code={`! ${item.command}`} />
          {item.output !== "" && <CodeBlock code={item.output} />}
        </div>
      );
    case "interrupted":
      return (
        <Marker className="text-xs">
          <MarkerContent>You interrupted Claude</MarkerContent>
        </Marker>
      );
    case "compacted":
      return (
        <div className="flex flex-col gap-1">
          <Marker variant="separator" className="text-xs">
            <MarkerIcon>
              <ArrowDownToLineIcon />
            </MarkerIcon>
            <MarkerContent>Conversation compacted</MarkerContent>
          </Marker>
          <Fold title="Summary">
            <LazyMarkdown text={item.summary} />
          </Fold>
        </div>
      );
  }
}
