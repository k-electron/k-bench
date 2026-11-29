import { cn } from "@/lib/utils";
import { useUsageLimitViews } from "@/useUsageLimitViews";
import type { UsageLimits } from "../../../src/shared/state-protocol.ts";
import { Progress } from "./ui/progress";
import { paceColour, USAGE_LEVEL_COLOURS } from "./usageLimitColours";

/**
 * The owner's Usage limits as the expanded sidebar (and the phone's drawer) shows them: a row
 * each, its label, share used, Pace and time to reset over a thin bar with a tick at Pace,
 * coloured by how full it is and greyed once out of date. Nothing before any reading. Each
 * row is a meter for a screen reader, named for its limit; shadcn's `Progress` is a progress
 * bar, a task under way, so it is only the row's picture. The rows aren't clickable.
 */
export function UsageLimitRows({ limits }: { limits: UsageLimits | undefined }) {
  const views = useUsageLimitViews(limits);
  if (views.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 px-2 py-1">
      {views.map((limit) => (
        // biome-ignore lint/a11y/useSemanticElements: a native <meter> draws its own bar and can't hold the row's text.
        <div
          key={limit.key}
          role="meter"
          aria-label={limit.name}
          aria-valuenow={limit.used}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuetext={limit.valueText}
          className="flex flex-col gap-1 text-xs"
        >
          <div className="flex items-baseline gap-2">
            <span className="text-muted-foreground">{limit.label}</span>
            <span
              className={cn(
                "font-medium tabular-nums",
                USAGE_LEVEL_COLOURS[limit.level].text,
              )}
            >
              {limit.used}%
            </span>
            {limit.maxed ? (
              <span className="font-medium text-destructive">Maxed</span>
            ) : limit.paceText !== null && limit.pace !== null ? (
              <span className={cn("tabular-nums", paceColour(limit.pace))}>
                {limit.paceText}
              </span>
            ) : null}
            <span className="ml-auto text-muted-foreground tabular-nums">
              {limit.resetsIn ?? `reset ${limit.resetAgo}`}
            </span>
          </div>
          <div className="relative">
            <Progress
              value={limit.used}
              aria-hidden
              className={cn("h-1 bg-foreground/10", USAGE_LEVEL_COLOURS[limit.level].bar)}
            />
            {limit.passed !== null && (
              <div
                aria-hidden
                className="absolute top-1/2 h-2.5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground"
                style={{ left: `${limit.passed}%` }}
              />
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
