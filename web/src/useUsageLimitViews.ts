import {
  nextUsageLimitChange,
  type UsageLimitView,
  usageLimitViews,
} from "@/usageLimits";
import { useNow } from "@/useNow";
import type { UsageLimits } from "../../src/shared/state-protocol.ts";

/**
 * The Usage limits to show now, kept current with the clock: the minutes to reset and the
 * Pace move every half minute, and a limit goes out of date as soon as its reset time passes,
 * with no new snapshot.
 */
export function useUsageLimitViews(limits: UsageLimits | undefined): UsageLimitView[] {
  const now = useNow(30_000, (at) => nextUsageLimitChange(limits, at));
  return usageLimitViews(limits, now);
}
