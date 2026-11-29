import type { UsageLimit, UsageLimits } from "../../src/shared/state-protocol.ts";

/**
 * The rules that turn a Usage limit's reading and the time into what the sidebar shows: its
 * Pace, its colour level, Maxed and out of date. The expanded rows and the collapsed rings
 * both show what this works out, so they always agree, with each other and with the owner's
 * own status line, whose Pace this matches. Every time is in milliseconds since the epoch.
 */

/** Each Usage limit's window. */
export const USAGE_LIMIT_WINDOW_MS: Record<keyof UsageLimits, number> = {
  fiveHour: 5 * 3_600_000,
  weekly: 7 * 86_400_000,
};

/**
 * How full a limit reads: neutral below 75% used, warning (amber) from 75, critical (red)
 * from 90, and outOfDate (grey) once its reset time has passed, whatever its share.
 */
export type UsageLevel = "neutral" | "warning" | "critical" | "outOfDate";

/** What the sidebar shows for one Usage limit. */
export interface UsageLimitView {
  key: keyof UsageLimits;
  /** Its accessible name, as the glossary names it. */
  name: "5-hour limit" | "Weekly limit";
  /** Its short label in a row. */
  label: string;
  /** The share used, 0 to 100 as a whole number: the last one read, even once out of date. */
  used: number;
  level: UsageLevel;
  /** Whether its reset time has passed with no newer reading. */
  outOfDate: boolean;
  /** Whether it is used up (and not out of date): "Maxed" shows in place of the Pace. */
  maxed: boolean;
  /** The share of its window that has passed, 0 to 100, where the Pace mark sits; null once out of date. */
  passed: number | null;
  /** Pace: the share used less the share passed; positive is ahead. Null once out of date. */
  pace: number | null;
  /** The Pace as signed text, such as "+12", "−8" or "±0"; null once out of date. */
  paceText: string | null;
  /** The Pace in words, such as "12 ahead of Pace" or "on Pace"; null once out of date. */
  paceWords: string | null;
  /** The time left until its window resets, such as "1h 12m"; null once out of date. */
  resetsIn: string | null;
  /** How long ago its window reset, such as "3m ago" or "just now"; null until it has. */
  resetAgo: string | null;
  /** How long ago the reading was received, such as "3m ago" or "just now". */
  age: string;
  /** All of it in words, for a screen reader. */
  valueText: string;
}

const LIMITS = [
  { key: "fiveHour", name: "5-hour limit", label: "5-hour" },
  { key: "weekly", name: "Weekly limit", label: "Weekly" },
] as const;

/**
 * The Usage limits to show at `now`, 5-hour limit first; empty until k-bench has had a
 * reading. A limit never read is left out.
 */
export function usageLimitViews(
  limits: UsageLimits | undefined,
  now: number,
): UsageLimitView[] {
  if (!limits) return [];
  return LIMITS.flatMap(({ key, name, label }) => {
    const reading = limits[key];
    return reading ? [{ key, name, label, ...usageLimitView(key, reading, now) }] : [];
  });
}

/** Whether a limit's reset time has passed: its reading no longer says how much is used. */
export function isOutOfDate(reading: UsageLimit, now: number): boolean {
  return now >= reading.resetsAt;
}

/** Whether a limit is used up. */
export function isMaxed(reading: UsageLimit): boolean {
  return reading.usedPercentage >= 100;
}

/** The share of a limit's window that has passed at `now`, 0 to 100. */
export function windowPassed(
  key: keyof UsageLimits,
  reading: UsageLimit,
  now: number,
): number {
  const share = (1 - (reading.resetsAt - now) / USAGE_LIMIT_WINDOW_MS[key]) * 100;
  return Math.min(100, Math.max(0, share));
}

/** Pace at `now`: the share used less the share of the window passed; positive is ahead. */
export function pace(key: keyof UsageLimits, reading: UsageLimit, now: number): number {
  return reading.usedPercentage - windowPassed(key, reading, now);
}

/** Pace as signed text, as the owner's status line writes it: "+12", "−8", or "±0" on it. */
export function paceText(pace: number): string {
  const points = Math.round(pace);
  const sign = points > 0 ? "+" : points < 0 ? "−" : "±";
  return `${sign}${Math.abs(points)}`;
}

/** Pace in words, for a screen reader and the tooltip: "12 ahead of Pace", "8 behind Pace" or "on Pace". */
export function paceWords(pace: number): string {
  const points = Math.round(pace);
  if (points > 0) return `${points} ahead of Pace`;
  if (points < 0) return `${-points} behind Pace`;
  return "on Pace";
}

/** How full a share used reads, for a limit still in date. */
export function usageLevel(usedPercentage: number): Exclude<UsageLevel, "outOfDate"> {
  if (usedPercentage >= 90) return "critical";
  if (usedPercentage >= 75) return "warning";
  return "neutral";
}

/**
 * When what `usageLimitViews` shows next changes on its own, with no new reading: the first
 * reset time still to come, or null when none is. Between these, only the minutes move.
 */
export function nextUsageLimitChange(
  limits: UsageLimits | undefined,
  now: number,
): number | null {
  const resets = [limits?.fiveHour, limits?.weekly]
    .map((reading) => reading?.resetsAt)
    .filter((at): at is number => at !== undefined && at > now);
  return resets.length > 0 ? Math.min(...resets) : null;
}

function usageLimitView(
  key: keyof UsageLimits,
  reading: UsageLimit,
  now: number,
): Omit<UsageLimitView, "key" | "name" | "label"> {
  const used = Math.round(Math.min(100, Math.max(0, reading.usedPercentage)));
  const age = ago(now - reading.receivedAt);
  if (isOutOfDate(reading, now)) {
    const resetAgo = ago(now - reading.resetsAt);
    return {
      used,
      level: "outOfDate",
      outOfDate: true,
      maxed: false,
      passed: null,
      pace: null,
      paceText: null,
      paceWords: null,
      resetsIn: null,
      resetAgo,
      age,
      valueText: `${used}% used, out of date: reset ${resetAgo}`,
    };
  }
  const maxed = isMaxed(reading);
  const limitPace = pace(key, reading, now);
  const resetsIn = duration(reading.resetsAt - now);
  const words = paceWords(limitPace);
  return {
    used,
    level: usageLevel(reading.usedPercentage),
    outOfDate: false,
    maxed,
    passed: windowPassed(key, reading, now),
    pace: limitPace,
    paceText: paceText(limitPace),
    paceWords: words,
    resetsIn,
    resetAgo: null,
    age,
    valueText: maxed
      ? `${used}% used, maxed, resets in ${resetsIn}`
      : `${used}% used, ${words}, resets in ${resetsIn}`,
  };
}

/** How long ago, from a span of time: "3m ago" or "1h 12m ago", and "just now" under a minute. */
function ago(ms: number): string {
  return ms < 60_000 ? "just now" : `${duration(ms)} ago`;
}

/** A span of time, to the minute, such as "3d 4h", "1h 12m" or "5m"; "0m" when not positive. */
function duration(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return `${minutes}m`;
}
