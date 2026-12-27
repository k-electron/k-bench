import type { ContextUsedSetting } from "../../src/shared/settings.ts";
import type { SessionState } from "../../src/shared/state-protocol.ts";
import { roundHalfEven } from "./usageLimits";

/**
 * How long Context used reads: neutral, warning (amber) from the owner's yellow token count,
 * critical (red) from their red one, and stopped (grey) while its Session is Stopped, however
 * long. The level says how long the conversation is, so it goes by the tokens, not by the
 * share that fills the meter.
 */
export type ContextUsedLevel = "neutral" | "warning" | "critical" | "stopped";

/** What every Context used meter shows for a Claude Session, so they all agree. */
export interface ContextUsedView {
  /**
   * The share used, rounded to a whole percent as the Usage limits' share is: how full the
   * meter is drawn, full being Claude Code's auto-compact window.
   */
  used: number;
  /** The tokens in thousands, the number the meter shows; null while they aren't known. */
  thousands: number | null;
  level: ContextUsedLevel;
  /** What assistive tech reads, such as "184k tokens, 46% used, yellow, Opus 5.6". */
  valueText: string;
  /** The tooltip, such as "Opus 5.6 · 184k tokens". */
  detail: string;
}

/**
 * The report a Session's Context used meters are drawn from: none for a shell, or for a
 * Claude Session until Claude Code has reported its share used.
 */
function reportOf(session: SessionState) {
  const report = session.kind === "claude" ? session.report : null;
  return report?.contextUsed == null
    ? null
    : { ...report, contextUsed: report.contextUsed };
}

/** Whether a Session has Context used meters. */
export function showsContextUsed(session: SessionState): boolean {
  return reportOf(session) !== null;
}

/** The Context used a Session's meters show, or null when they show none. */
export function contextUsedView(
  session: SessionState,
  setting: ContextUsedSetting,
): ContextUsedView | null {
  const report = reportOf(session);
  if (!report) return null;
  const used = roundHalfEven(report.contextUsed);
  const stopped = session.status === "stopped";
  const thousands =
    report.tokensUsed == null ? null : Math.round(report.tokensUsed / 1000);
  const level = stopped ? "stopped" : contextUsedLevel(thousands, setting);
  const tokens = thousands === null ? null : `${thousands}k tokens`;
  return {
    used,
    thousands,
    level,
    valueText: [
      tokens,
      `${used}% used`,
      LEVEL_SAYS[level],
      report.model,
      stopped && "Stopped",
    ]
      .filter(Boolean)
      .join(", "),
    detail: [report.model, tokens].filter(Boolean).join(" · ") || `${used}% used`,
  };
}

/** What a level adds to the value text: the colour, where there is one to tell. */
const LEVEL_SAYS: Partial<Record<ContextUsedLevel, string>> = {
  warning: "yellow",
  critical: "red",
};

/**
 * A running Session's level, from the thousands its meters show, so the number and the colour
 * never disagree. Neutral while they aren't known.
 */
function contextUsedLevel(
  thousands: number | null,
  { yellowFrom, redFrom }: ContextUsedSetting,
): Exclude<ContextUsedLevel, "stopped"> {
  if (thousands === null) return "neutral";
  if (thousands * 1000 >= redFrom) return "critical";
  if (thousands * 1000 >= yellowFrom) return "warning";
  return "neutral";
}
