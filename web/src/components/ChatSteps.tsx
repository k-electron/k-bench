import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { cn } from "@/lib/utils";
import { type ChatStep, currentStep, nowDoing, summaryOf } from "../chatSteps";
import { ChatTool } from "./ChatTool";
import { CodeBlock } from "./CodeBlock";
import { LinkedText } from "./LinkedText";
import { Badge } from "./ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible";
import { Spinner } from "./ui/spinner";

/** An entry as it was in the file: indented when it is JSON, else as it was. */
function rawText(json: string): string {
  try {
    return JSON.stringify(JSON.parse(json), null, 2);
  } catch {
    return json;
  }
}

/** A step's line. */
function StepTitle({ step }: { step: ChatStep }) {
  if (step.kind === "thinking") return "Thinking";
  if (step.kind === "raw") return "Unrecognised message";
  if (step.kind === "notice") return step.text;
  if (step.name === "Skill") {
    return (
      <>
        Skill <SkillChip name={step.summary} />
      </>
    );
  }
  return (
    <>
      <span className="font-medium text-foreground/80">{step.name}</span>
      {step.summary && ` · ${step.summary}`}
    </>
  );
}

function StepDetail({ step }: { step: ChatStep }) {
  switch (step.kind) {
    case "tool":
      return <ChatTool item={step} />;
    case "raw":
      return <CodeBlock code={rawText(step.json)} />;
    default:
      return (
        <div className="whitespace-pre-wrap break-words text-muted-foreground">
          <LinkedText pieces={[{ text: step.text }]} />
        </div>
      );
  }
}

/** The name of a skill or custom command. */
export function SkillChip({ name }: { name: string }) {
  return (
    <Badge
      variant="outline"
      className="border-primary/40 bg-primary/15 align-baseline font-mono text-[0.85em] text-foreground"
    >
      /{name}
    </Badge>
  );
}

/** A line that a click or tap opens, and folds again. */
export function Fold({
  title,
  open,
  onOpenChange,
  className,
  children,
}: {
  title: ReactNode;
  /** Left out, it keeps this itself, folded at first. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Collapsible
      role="group"
      open={open}
      onOpenChange={onOpenChange}
      className={cn("min-w-0 text-xs", className)}
    >
      <CollapsibleTrigger className="-mx-1.5 flex max-w-[calc(100%+0.75rem)] cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-muted-foreground outline-none select-none hover:bg-accent/60 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:py-2 [&[data-state=open]>svg:first-child]:rotate-90">
        <ChevronRightIcon className="size-3 shrink-0 transition-transform" />
        {title}
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-2 pt-1 pb-2 pl-4.5">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

const failed = (step: ChatStep) => step.kind === "tool" && step.result?.isError === true;

function StepLine({ step }: { step: ChatStep }) {
  return (
    <>
      <span className="min-w-0 truncate">
        <StepTitle step={step} />
      </span>
      {failed(step) && <span className="shrink-0 text-destructive">failed</span>}
    </>
  );
}

/**
 * Everything Claude did between two pieces of conversation, folded to one line that sums it
 * up. It opens to a tree with a line for each step, and each of those to its detail. A lone
 * step is its own line. While `live`, the line is the step Claude is on.
 */
export function ChatSteps({ steps, live }: { steps: ChatStep[]; live: boolean }) {
  // Which steps are open, by place, and whether the block is. A lone step opened stays open
  // in the block it grows into.
  const [openSteps, setOpenSteps] = useState<ReadonlySet<number>>(new Set());
  const [open, setOpen] = useState(false);
  const setStepOpen = (at: number, on: boolean) => {
    const next = new Set(openSteps);
    if (on) next.add(at);
    else next.delete(at);
    setOpenSteps(next);
  };

  const current = live ? currentStep(steps) : undefined;
  const now = current && (
    <>
      <Spinner className="size-3" aria-label="Working" />
      <span className="chat-shimmer min-w-0 truncate">{nowDoing(current)}</span>
    </>
  );

  const [only] = steps;
  if (steps.length === 1 && only) {
    // A notice is all there is to it.
    if (only.kind === "notice") {
      return (
        <p className="py-1 text-xs text-muted-foreground">
          <LinkedText pieces={[{ text: only.text }]} />
        </p>
      );
    }
    return (
      <Fold
        title={now ?? <StepLine step={only} />}
        open={openSteps.has(0)}
        onOpenChange={(on) => {
          setStepOpen(0, on);
          setOpen(on);
        }}
      >
        <StepDetail step={only} />
      </Fold>
    );
  }

  const summary = summaryOf(steps);
  return (
    <Fold
      open={open}
      onOpenChange={setOpen}
      title={
        now ?? (
          <>
            <span className="min-w-0 truncate">{summary.text}</span>
            {summary.failed > 0 && (
              <span className="shrink-0 text-destructive">· {summary.failed} failed</span>
            )}
          </>
        )
      }
    >
      <ul className="-ml-3 flex flex-col border-l pl-3" aria-label="Steps">
        {steps.map((step, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: steps are only ever added after
          <li key={at} className="min-w-0">
            {step.kind === "notice" ? (
              <p className="py-1 text-muted-foreground">
                <LinkedText pieces={[{ text: step.text }]} />
              </p>
            ) : (
              <Fold
                title={<StepLine step={step} />}
                open={openSteps.has(at)}
                onOpenChange={(on) => setStepOpen(at, on)}
              >
                <StepDetail step={step} />
              </Fold>
            )}
          </li>
        ))}
      </ul>
    </Fold>
  );
}
