import {
  type ContextUsedLevel,
  type ContextUsedView,
  contextUsedView,
} from "@/contextUsed";
import { cn } from "@/lib/utils";
import type { UsageLevel } from "@/usageLimits";
import type { SessionState } from "../../../src/shared/state-protocol.ts";
import { MeterRing } from "./MeterRing";
import { Progress } from "./ui/progress";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { USAGE_LEVEL_COLOURS } from "./usageLimitColours";

/**
 * How a meter draws Context used: a bar with the share beside it, or, where space is short, a
 * ring like the Usage limits' with the share in its centre.
 */
export type ContextUsedVariant = "bar" | "ring";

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
 * from the keyboard too; it is never clickable. Which variant fits is the caller's choice: a
 * caller that switches with its width renders one of each and hides the other with CSS
 * (`hidden`), so only the one in sight is a meter to assistive tech.
 */
export function ContextUsedMeter({
  session,
  variant,
  tooltip,
  showNumber = true,
  ringClassName,
  className,
}: {
  session: SessionState;
  variant: ContextUsedVariant;
  /** Show the Model and tokens in a tooltip on hover and focus (desktop only). */
  tooltip: boolean;
  /**
   * Whether a ring shows the share in its centre; turn it off where the ring is too small to
   * read, and its tooltip gives the share instead.
   */
  showNumber?: boolean;
  /** Sizes a ring, such as `size-6`; it is otherwise 32px, as the Usage limit rings are. */
  ringClassName?: string;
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
        "flex shrink-0 items-center outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
        variant === "ring" ? "rounded-full" : "rounded-sm",
        className,
      )}
    >
      {variant === "bar" ? (
        <Bar view={view} />
      ) : (
        <Ring view={view} showNumber={showNumber} className={ringClassName} />
      )}
    </div>
  );
  if (!tooltip) return meter;
  // A ring without its number gives the share in its tooltip instead, unless the detail is
  // already only the share.
  const share = `${view.used}% used`;
  const detail =
    variant === "ring" && !showNumber && view.detail !== share
      ? `${share} · ${view.detail}`
      : view.detail;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{meter}</TooltipTrigger>
      <TooltipContent side="bottom">{detail}</TooltipContent>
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

function Ring({
  view,
  showNumber,
  className,
}: {
  view: ContextUsedView;
  showNumber: boolean;
  className?: string;
}) {
  const colours = USAGE_LEVEL_COLOURS[LEVEL_COLOURS[view.level]];
  return (
    <MeterRing
      used={view.used}
      arc={colours.ring}
      number={showNumber ? view.used : undefined}
      className={cn(
        view.level === "neutral" ? "text-muted-foreground" : colours.text,
        className,
      )}
    />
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

/**
 * The top bar's container, which `TopBarContextUsed` sizes itself by: the top bar's own width,
 * so a narrow desktop window gets what the phone gets, whatever the layout.
 */
export const TOP_BAR_CONTAINER = "@container/topbar";

/**
 * A Claude Session's Model and Context used as the top bar shows them, after the Session's
 * name, inside `TOP_BAR_CONTAINER`. As the top bar narrows, the Workspace name is cut first (the
 * caller lets only it shrink), then below 36rem the bar gives way to a ring with the share in
 * its centre, then below 20rem the Model hides. The Session's name and the ring stay whole.
 */
export function TopBarContextUsed({
  session,
  tooltip,
}: {
  session: SessionState;
  tooltip: boolean;
}) {
  return (
    <>
      <ModelName session={session} className="ml-1 @max-[20rem]/topbar:hidden" />
      <ContextUsedMeter
        session={session}
        variant="bar"
        tooltip={tooltip}
        className="@max-[36rem]/topbar:hidden"
      />
      <ContextUsedMeter
        session={session}
        variant="ring"
        tooltip={tooltip}
        ringClassName="size-7"
        className="hidden @max-[36rem]/topbar:flex"
      />
    </>
  );
}
