import { showsContextUsed } from "@/contextUsed";
import { cn } from "@/lib/utils";
import type { SessionState } from "../../../src/shared/state-protocol.ts";
import { ContextUsedMeter } from "./ContextUsedMeter";

/**
 * The top bar's container: a top bar narrower than 36rem, a phone's or a narrow desktop
 * window's, always shows Context used as a ring, whatever the layout.
 */
export const TOP_BAR_CONTAINER = "@container/topbar";

/**
 * Makes an element of the top bar's title the first to give way: it takes only the room the
 * rest leaves, up to its own width, and the rest starts to shrink only once it is down to its
 * floor. An element given it is a grid whose shrinking part sits in a `minmax(0,max-content)`
 * column, so that part does not count towards the floor.
 */
export const GIVES_WAY_FIRST = "grow basis-0 max-w-max";

/**
 * A Claude Session's Model and Context used as the top bar shows them, after the Session's
 * name and among its siblings in one flex row. As the row narrows, the caller's
 * `GIVES_WAY_FIRST` element (the Workspace name) is cut first; then the bar gives way to a
 * ring with the number in its centre; then the Model is cut, down to nothing. The bar needs
 * more room than the ring, so its slot asks for the bar's width but takes only what the row
 * leaves it, and shows the bar only while that is the bar's whole width. The Session's name,
 * which the caller keeps whole, and the ring are never cut.
 */
export function TopBarContextUsed({
  session,
  tooltip,
}: {
  session: SessionState;
  tooltip: boolean;
}) {
  return (
    <>
      <ModelName session={session} />
      {showsContextUsed(session) && (
        <div
          className={cn(
            // The slot: from the ring's width up to the bar's, and the ring's alone in a
            // narrow top bar. Its width is set here, never by what it holds, so the meters
            // inside can tell which fits.
            "@container/meter flex min-w-7 max-w-24 grow basis-0 [contain-intrinsic-inline-size:6rem]",
            "@max-[36rem]/topbar:max-w-7 @max-[36rem]/topbar:[contain-intrinsic-inline-size:1.75rem]",
          )}
        >
          <ContextUsedMeter
            session={session}
            variant="bar"
            tooltip={tooltip}
            className="@max-[6rem]/meter:hidden"
          />
          <ContextUsedMeter
            session={session}
            variant="ring"
            tooltip={tooltip}
            ringSize={28}
            className="hidden @max-[6rem]/meter:flex"
          />
        </div>
      )}
    </>
  );
}

/**
 * A Claude Session's Model, as Claude Code last reported it, greyed while it is Stopped, and
 * cut when the top bar is short of room. Nothing for a shell or before Claude Code has
 * reported one.
 */
function ModelName({ session }: { session: SessionState }) {
  const model = session.kind === "claude" ? session.report?.model : null;
  if (!model) return null;
  return (
    <span
      className={cn(
        "ml-1 min-w-0 truncate text-xs",
        session.status === "stopped"
          ? "text-muted-foreground/60"
          : "text-muted-foreground",
      )}
    >
      {model}
    </span>
  );
}
