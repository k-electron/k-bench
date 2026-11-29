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
              {/* Whole, unless it alone is too long for the top bar: then cut, short of the
                  room its icon and ring need, so the ring stays in sight. */}
              <BreadcrumbPage className="max-w-[calc(100%-4rem)] shrink-0 truncate text-sm text-muted-foreground">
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
