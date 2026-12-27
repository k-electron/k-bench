/** One Usage limit in a reading: the share used, and its window's reset in seconds from now. */
export interface WindowReading {
  used: number;
  /** Seconds from now until the window resets, negative once it has passed; an hour if left out. */
  resetsIn?: number;
}

/**
 * A short status line input carrying the Usage limits, for the fake Claude Code's
 * `statusline` command. Build it just before sending it, since reset times count from now.
 */
export function usageReading(limits: {
  fiveHour: number | WindowReading;
  weekly: number | WindowReading;
}): string {
  const now = Math.floor(Date.now() / 1000);
  const window = (limit: number | WindowReading) => {
    const { used, resetsIn = 3600 } = typeof limit === "number" ? { used: limit } : limit;
    return { used_percentage: used, resets_at: now + resetsIn };
  };
  return JSON.stringify({
    rate_limits: {
      five_hour: window(limits.fiveHour),
      seven_day: window(limits.weekly),
    },
  });
}

/**
 * A short status line input carrying a Claude Session's Model and context window, and no
 * Usage limits, for the fake Claude Code's `statusline` command.
 */
export function claudeReport(report: {
  model: string;
  /** Context used, 0 to 100. */
  used: number;
  /** The tokens it counts; left out of the input when not given. */
  tokens?: number;
  window: number;
}): string {
  return JSON.stringify({
    model: { display_name: report.model },
    context_window: {
      used_percentage: report.used,
      total_input_tokens: report.tokens,
      context_window_size: report.window,
    },
  });
}
