import type { SessionState } from "../../src/shared/state-protocol.ts";
import { roundHalfEven } from "./usageLimits";

/**
 * How full Context used reads: neutral below 25%, warning (amber) from 25, critical (red) from
 * 50, and stopped (grey) while its Session is Stopped, whatever its share. The levels are far
 * lower than the Usage limits', so a filling conversation catches the eye well before Claude
 * Code compacts it.
 */
export type ContextUsedLevel = "neutral" | "warning" | "critical" | "stopped";

/** What every Context used meter shows for a Claude Session, so they all agree. */
export interface ContextUsedView {
  /** The share used, rounded to a whole percent as the Usage limits' share is. */
  used: number;
  level: ContextUsedLevel;
  /** The Model, or null before Claude Code has reported one. */
  model: string | null;
  /** What assistive tech reads, such as "42% used, Opus 5.5" (", Stopped" while Stopped). */
  valueText: string;
  /** The tooltip's detail, such as "Opus 5.5 · 84k of 200k tokens". */
  detail: string;
}

/**
 * The Context used a Session's meters show, or null when they show none: for a shell, and for
 * a Claude Session until Claude Code has reported its share used.
 */
export function contextUsedView(session: SessionState): ContextUsedView | null {
  const report = session.kind === "claude" ? session.report : null;
  if (report?.contextUsed == null) return null;
  const used = roundHalfEven(report.contextUsed);
  const stopped = session.status === "stopped";
  const tokens =
    report.tokensUsed != null && report.contextWindow != null
      ? `${tokenCount(report.tokensUsed)} of ${tokenCount(report.contextWindow)} tokens`
      : null;
  return {
    used,
    level: stopped ? "stopped" : contextUsedLevel(used),
    model: report.model,
    valueText: [`${used}% used`, report.model, stopped && "Stopped"]
      .filter(Boolean)
      .join(", "),
    detail: [report.model, tokens].filter(Boolean).join(" · ") || `${used}% used`,
  };
}

/** How full a running Session's Context used reads, from the share it shows. */
function contextUsedLevel(used: number): Exclude<ContextUsedLevel, "stopped"> {
  if (used >= 50) return "critical";
  if (used >= 25) return "warning";
  return "neutral";
}

/** A token count as a person reads it: 950, 84k, 200k, 1M, 1.5M. */
function tokenCount(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  const thousands = Math.round(tokens / 1000);
  if (thousands < 1000) return `${thousands}k`;
  return `${Math.round(tokens / 100_000) / 10}M`;
}
