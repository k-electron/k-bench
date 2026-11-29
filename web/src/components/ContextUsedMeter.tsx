import {
  type ContextUsedLevel,
  type ContextUsedView,
  contextUsedView,
} from "@/contextUsed";
import { cn } from "@/lib/utils";
import type { UsageLevel } from "@/usageLimits";
import type { SessionState } from "../../../src/shared/state-protocol.ts";
import { Progress } from "./ui/progress";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { USAGE_LEVEL_COLOURS } from "./usageLimitColours";

/** How a meter draws Context used: a bar with the share beside it. */
export type ContextUsedVariant = "bar";

/** The Usage limits' colours each level takes, so the two look alike; Stopped greys as out of date does. */
const LEVEL_COLOURS: Record<ContextUsedLevel, UsageLevel> = {
  neutral: "neutral",
  warning: "warning",
  critical: "critical",
  stopped: "outOfDate",
};

/**
 * A Claude Session's Context used, drawn as `variant`, coloured by how full it reads and
 * greyed while the Session is Stopped. Nothing for a shell, or before Claude Code has reported
 * its share. It is a meter named "Context used" whose value text includes the Model; shadcn's
 * `Progress` is a progress bar, a task under way, so it is only the picture. With `tooltip`
 * (on desktop) it takes focus and shows the Model and tokens in a tooltip, so the detail opens
 * from the keyboard too; it is never clickable. Which variant fits is the caller's choice.
 */
export function ContextUsedMeter({
  session,
  variant,
  tooltip,
  className,
}: {
  session: SessionState;
  variant: ContextUsedVariant;
  /** Show the Model and tokens in a tooltip on hover and focus (desktop only). */
  tooltip: boolean;
  className?: string;
}) {
  const view = contextUsedView(session);
  if (!view) return null;
  const meter = (
    // biome-ignore lint/a11y/useSemanticElements: a native <meter> draws its own bar and can't hold the share beside it.
    <div
      role="meter"
      tabIndex={tooltip ? 0 : undefined}
      aria-label="Context used"
      aria-valuenow={view.used}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuetext={view.valueText}
      className={cn(
        "flex shrink-0 items-center rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
        className,
      )}
    >
      {variant === "bar" && <Bar view={view} />}
    </div>
  );
  if (!tooltip) return meter;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{meter}</TooltipTrigger>
      <TooltipContent side="bottom">{view.detail}</TooltipContent>
    </Tooltip>
  );
}

function Bar({ view }: { view: ContextUsedView }) {
  const colours = USAGE_LEVEL_COLOURS[LEVEL_COLOURS[view.level]];
  return (
    <div className="flex items-center gap-1.5 text-xs">
      <Progress
        value={view.used}
        aria-hidden
        className={cn("h-1.5 w-12 bg-foreground/10", colours.bar)}
      />
      <span
        className={cn(
          "font-medium tabular-nums",
          view.level === "neutral" ? "text-muted-foreground" : colours.text,
        )}
      >
        {view.used}%
      </span>
    </div>
  );
}

/**
 * A Claude Session's Model, as Claude Code last reported it, greyed while it is Stopped.
 * Nothing for a shell or before Claude Code has reported one.
 */
export function ModelName({
  session,
  className,
}: {
  session: SessionState;
  className?: string;
}) {
  const model = session.kind === "claude" ? session.report?.model : null;
  if (!model) return null;
  return (
    <span
      className={cn(
        "shrink-0 truncate text-xs",
        session.status === "stopped"
          ? "text-muted-foreground/60"
          : "text-muted-foreground",
        className,
      )}
    >
      {model}
    </span>
  );
}
