/**
 * A short status line input carrying the Usage limits, each `used %` with its window
 * resetting in an hour, for the fake Claude Code's `statusline` command.
 */
export function usageReading(used: { fiveHour: number; weekly: number }): string {
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  return JSON.stringify({
    rate_limits: {
      five_hour: { used_percentage: used.fiveHour, resets_at: resetsAt },
      seven_day: { used_percentage: used.weekly, resets_at: resetsAt },
    },
  });
}
