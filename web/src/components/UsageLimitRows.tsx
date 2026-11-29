import { usageLimitViews } from "@/usageLimits";
import { useNow } from "@/useNow";
import type { UsageLimits } from "../../../src/shared/state-protocol.ts";
import { Progress } from "./ui/progress";

/**
 * The owner's Usage limits as the expanded sidebar (and the phone's drawer) shows them: a row
 * each, its label, share used and time to reset over a thin bar. Nothing before any reading.
 * Each row is a meter for a screen reader, named for its limit; shadcn's `Progress` is a
 * progress bar, a task under way, so it is only the row's picture. The rows aren't clickable.
 */
export function UsageLimitRows({ limits }: { limits: UsageLimits | undefined }) {
  // To the minute, like the time to reset it shows.
  const now = useNow(30_000);
  const views = usageLimitViews(limits, now);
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
            <span className="font-medium tabular-nums">{limit.used}%</span>
            <span className="ml-auto text-muted-foreground tabular-nums">
              {limit.resetsIn}
            </span>
          </div>
          <Progress value={limit.used} aria-hidden className="h-1" />
        </div>
      ))}
    </div>
  );
}
