import type { UsageLimit, UsageLimits } from "../../src/shared/state-protocol.ts";

/**
 * What the sidebar shows for one Usage limit, worked out from its last reading and the time.
 * This is the one place a reading becomes what is shown, so the expanded rows and the
 * collapsed column agree.
 */
export interface UsageLimitView {
  key: keyof UsageLimits;
  /** Its accessible name, as the glossary names it. */
  name: "5-hour limit" | "Weekly limit";
  /** Its short label in a row. */
  label: string;
  /** The share used, 0 to 100 as a whole number. */
  used: number;
  /** The time left until its window resets, such as "1h 12m". */
  resetsIn: string;
  /** All of it in words, for a screen reader. */
  valueText: string;
}

const LIMITS = [
  { key: "fiveHour", name: "5-hour limit", label: "5-hour" },
  { key: "weekly", name: "Weekly limit", label: "Weekly" },
] as const;

/**
 * The Usage limits to show at `now` (milliseconds), 5-hour limit first; empty until k-bench
 * has had a reading. A limit never read is left out.
 */
export function usageLimitViews(
  limits: UsageLimits | undefined,
  now: number,
): UsageLimitView[] {
  if (!limits) return [];
  return LIMITS.flatMap(({ key, name, label }) => {
    const reading = limits[key];
    return reading ? [view(key, name, label, reading, now)] : [];
  });
}

function view(
  key: keyof UsageLimits,
  name: UsageLimitView["name"],
  label: string,
  reading: UsageLimit,
  now: number,
): UsageLimitView {
  const used = Math.round(Math.min(100, Math.max(0, reading.usedPercentage)));
  const resetsIn = duration(reading.resetsAt - now);
  return {
    key,
    name,
    label,
    used,
    resetsIn,
    valueText: `${used}% used, resets in ${resetsIn}`,
  };
}

/** A time left, to the minute, such as "3d 4h", "1h 12m" or "5m"; "0m" once it has passed. */
function duration(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return `${minutes}m`;
}
