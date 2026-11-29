import { useEffect, useState } from "react";

/**
 * The time (milliseconds since the epoch), updated every `intervalMs`, for what changes with
 * the clock rather than with a new snapshot, such as the time left until a Usage limit resets.
 * `nextChange`, given the time, says when what is shown next changes in a way that can't wait
 * for the interval, such as a Usage limit going out of date; the time updates just after it.
 */
export function useNow(
  intervalMs: number,
  nextChange?: (now: number) => number | null,
): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  const wakeAt = nextChange?.(now) ?? null;
  useEffect(() => {
    if (wakeAt === null) return;
    // A little after, so the update lands on the far side of the change; every update
    // reschedules, so one that lands early tries again.
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, wakeAt - now) + 250);
    return () => clearTimeout(timer);
  }, [wakeAt, now]);
  return now;
}
