import type { UsageLevel } from "@/usageLimits";

/**
 * The colours of a Usage limit by how full it reads, shared by the expanded rows and the
 * collapsed rings so they always look alike: its share used (`text`), a row's bar fill
 * (`bar`) and a ring's arc (`ring`). Written out in full so Tailwind finds every class.
 */
export const USAGE_LEVEL_COLOURS: Record<
  UsageLevel,
  { text: string; bar: string; ring: string }
> = {
  neutral: { text: "", bar: "*:bg-foreground/60", ring: "stroke-foreground/60" },
  warning: {
    text: "text-status-waiting",
    bar: "*:bg-status-waiting",
    ring: "stroke-status-waiting",
  },
  critical: {
    text: "text-destructive",
    bar: "*:bg-destructive",
    ring: "stroke-destructive",
  },
  outOfDate: {
    text: "text-muted-foreground",
    bar: "*:bg-muted-foreground/40",
    ring: "stroke-muted-foreground/40",
  },
};

/**
 * The colour of Pace text: amber when ahead of Pace by any amount, as its "+" sign says, so it
 * draws the eye, and muted otherwise.
 */
export function paceColour(pace: number): string {
  return pace > 0 ? "text-status-waiting" : "text-muted-foreground";
}
