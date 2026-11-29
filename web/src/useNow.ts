import { useEffect, useState } from "react";

/**
 * The time (milliseconds since the epoch), updated every `intervalMs`, for what changes with
 * the clock rather than with a new snapshot, such as the time left until a Usage limit resets.
 */
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
