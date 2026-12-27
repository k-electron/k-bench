import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The ring's drawing size, its radius to the middle of its stroke, and the stroke's width. */
export const RING_SIZE = 32;
export const RING_RADIUS = 13;
export const RING_STROKE = 3;

/**
 * A meter's picture as a ring: a faint track, filled clockwise from the top to `used` (0–100)
 * in the `arc` colour, with `number` in its centre when given. shadcn/ui has no ring, so it is
 * a small SVG, hidden from assistive tech: the meter around it carries the name and value. It
 * draws on a 32-unit grid and is `size` pixels across, 32 unless given, and the number scales
 * with it. `children` draw on the same grid, over the arc, such as the Usage limits' Pace
 * notch.
 */
export function MeterRing({
  used,
  arc,
  number,
  size = RING_SIZE,
  className,
  children,
}: {
  used: number;
  /** The arc's stroke colour class, such as `stroke-destructive`. */
  arc: string;
  /** What the centre shows; nothing when omitted. Four digits are drawn smaller, to fit. */
  number?: number;
  /** How many pixels across the ring is. */
  size?: number;
  /** Colours the number through `text-*`. */
  className?: string;
  children?: ReactNode;
}) {
  const centre = RING_SIZE / 2;
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
      className={cn("block shrink-0", className)}
    >
      <circle
        cx={centre}
        cy={centre}
        r={RING_RADIUS}
        fill="none"
        strokeWidth={RING_STROKE}
        className="stroke-foreground/10"
      />
      <circle
        cx={centre}
        cy={centre}
        r={RING_RADIUS}
        fill="none"
        strokeWidth={RING_STROKE}
        pathLength={100}
        strokeDasharray={`${used} 100`}
        transform={`rotate(-90 ${centre} ${centre})`}
        className={arc}
      />
      {children}
      {number != null && (
        <text
          x={centre}
          y={centre}
          textAnchor="middle"
          dominantBaseline="central"
          fill="currentColor"
          className={cn(
            "font-medium tabular-nums",
            number >= 1000 ? "text-[8px]" : "text-[10px]",
          )}
        >
          {number}
        </text>
      )}
    </svg>
  );
}
