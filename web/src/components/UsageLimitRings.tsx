import { cn } from "@/lib/utils";
import type { UsageLimitView } from "@/usageLimits";
import { useUsageLimitViews } from "@/useUsageLimitViews";
import type { UsageLimits } from "../../../src/shared/state-protocol.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { USAGE_LEVEL_COLOURS } from "./usageLimitColours";

/** The ring's size, its radius to the middle of its stroke, and the stroke's width. */
const SIZE = 32;
const RADIUS = 13;
const STROKE = 3;

/**
 * The owner's Usage limits as the collapsed sidebar shows them: a ring each, the 5-hour limit
 * above the Weekly limit, filled to the share used with the rounded share in its centre and
 * a notch across the stroke at Pace, coloured as the expanded rows are and greyed with no
 * notch once out of date. Nothing before any reading. shadcn/ui has no ring, so each is a
 * small SVG on the sidebar's tokens. Each is a meter, named and valued as its row is, and a
 * tooltip on the right gives the detail. The rings aren't clickable, but each takes focus,
 * so the tooltip, the only place the reading's age shows, opens from the keyboard too.
 */
export function UsageLimitRings({ limits }: { limits: UsageLimits | undefined }) {
  const views = useUsageLimitViews(limits);
  if (views.length === 0) return null;
  return (
    <div className="flex flex-col items-center gap-1.5">
      {views.map((limit) => (
        <Tooltip key={limit.key}>
          <TooltipTrigger asChild>
            {/* biome-ignore lint/a11y/useSemanticElements: a native <meter> draws its own bar and can't hold the ring. */}
            <div
              role="meter"
              // biome-ignore lint/a11y/noNoninteractiveTabindex: the ring takes focus so its tooltip, with the reading's age, opens from the keyboard.
              tabIndex={0}
              aria-label={limit.name}
              aria-valuenow={limit.used}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuetext={limit.valueText}
              className="rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <Ring limit={limit} />
            </div>
          </TooltipTrigger>
          <TooltipContent side="right">
            <UsageLimitDetail limit={limit} />
          </TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}

function Ring({ limit }: { limit: UsageLimitView }) {
  const centre = SIZE / 2;
  const colours = USAGE_LEVEL_COLOURS[limit.level];
  return (
    <svg
      aria-hidden
      width={SIZE}
      height={SIZE}
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      className={cn("block", colours.text)}
    >
      <circle
        cx={centre}
        cy={centre}
        r={RADIUS}
        fill="none"
        strokeWidth={STROKE}
        className="stroke-foreground/10"
      />
      <circle
        cx={centre}
        cy={centre}
        r={RADIUS}
        fill="none"
        strokeWidth={STROKE}
        pathLength={100}
        strokeDasharray={`${limit.used} 100`}
        transform={`rotate(-90 ${centre} ${centre})`}
        className={colours.ring}
      />
      {limit.passed !== null && <Notch passed={limit.passed} />}
      <text
        x={centre}
        y={centre}
        textAnchor="middle"
        dominantBaseline="central"
        fill="currentColor"
        className="font-medium text-[10px] tabular-nums"
      >
        {limit.used}
      </text>
    </svg>
  );
}

/** A short line across the ring's stroke where an even Pace would be, clockwise from the top. */
function Notch({ passed }: { passed: number }) {
  const centre = SIZE / 2;
  const angle = (passed / 100) * 2 * Math.PI;
  const at = (radius: number) => ({
    x: centre + radius * Math.sin(angle),
    y: centre - radius * Math.cos(angle),
  });
  const inner = at(RADIUS - STROKE);
  const outer = at(RADIUS + STROKE);
  return (
    <line
      x1={inner.x}
      y1={inner.y}
      x2={outer.x}
      y2={outer.y}
      strokeWidth={1.5}
      strokeLinecap="round"
      className="stroke-foreground"
    />
  );
}

/** The tooltip's detail: name, share used, Pace (or Maxed), time to reset and the reading's age. */
function UsageLimitDetail({ limit }: { limit: UsageLimitView }) {
  return (
    <div className="flex flex-col">
      <div className="font-medium">{limit.name}</div>
      {limit.outOfDate ? (
        <>
          <div>{limit.used}% used</div>
          <div className="opacity-70">Out of date: reset {limit.resetAgo}</div>
        </>
      ) : (
        <>
          <div>
            {limit.used}% used, {limit.maxed ? "Maxed" : limit.paceWords}
          </div>
          <div>Resets in {limit.resetsIn}</div>
          <div className="opacity-70">As of {limit.age}</div>
        </>
      )}
    </div>
  );
}
