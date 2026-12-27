import { showsContextUsed } from "@/contextUsed";
import { cn } from "@/lib/utils";
import type { SessionState, WorkspaceState } from "../../../src/shared/state-protocol.ts";
import { SessionIcon } from "./SessionIcon";
import { GIVES_WAY_FIRST, TopBarContextUsed } from "./TopBarContextUsed";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "./ui/breadcrumb";
import { WorkspaceTile } from "./WorkspaceTile";

/**
 * The desktop's top bar, a `Breadcrumb`: the Open Workspace's tile and name (the page's
 * heading, with its folder as a tooltip), then the Session with the keyboard and its icon,
 * and, for a Claude Session that has reported, its Model and Context used. The Workspace's
 * name is cut first, down to its tile, and then what `TopBarContextUsed` gives up; the
 * Session's name stays whole unless it alone overfills the top bar.
 */
export function DesktopTitle({
  workspace,
  session,
}: {
  workspace: WorkspaceState;
  /** The Session in the Pane that has the keyboard, if that Pane shows one. */
  session: SessionState | undefined;
}) {
  // With a ring after it, the Session's name is cut rather than push the ring out of sight,
  // if it alone overfills the top bar: it leaves the room of its icon (14px), the ring (28px)
  // and the 6px gaps between them, plus, with a Model, that Model's gap and 4px margin. (The
  // cap is the Session's item's width less that room, so it never cuts a name that fits.)
  const nameCap =
    session && showsContextUsed(session)
      ? session.report?.model
        ? "max-w-[calc(100%-4rem)]"
        : "max-w-[calc(100%-3.375rem)]"
      : undefined;
  return (
    <Breadcrumb className="min-w-0 px-1">
      <BreadcrumbList className="flex-nowrap gap-1.5 sm:gap-2">
        <BreadcrumbItem
          className={cn("grid grid-cols-[auto_minmax(0,max-content)]", GIVES_WAY_FIRST)}
        >
          <WorkspaceTile workspace={workspace} />
          <h1
            className="truncate text-sm font-medium text-foreground"
            title={workspace.folder}
          >
            {workspace.name}
          </h1>
        </BreadcrumbItem>
        {session && (
          <>
            <BreadcrumbSeparator />
            <BreadcrumbItem className="min-w-0">
              <SessionIcon session={session} className="size-3.5 shrink-0" />
              <BreadcrumbPage
                className={cn("shrink-0 truncate text-sm text-muted-foreground", nameCap)}
              >
                {session.name}
              </BreadcrumbPage>
              <TopBarContextUsed session={session} tooltip />
            </BreadcrumbItem>
          </>
        )}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
