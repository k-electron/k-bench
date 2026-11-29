import {
  FolderInputIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  SparklesIcon,
  TerminalIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { contextUsedView } from "@/contextUsed";
import { cn } from "@/lib/utils";
import { useActions } from "@/useAppState";
import { workspaceMarker } from "@/workspaces";
import { sessionsByRole } from "../../../src/shared/session-roles.ts";
import type { SessionState, WorkspaceState } from "../../../src/shared/state-protocol.ts";
import { ContextUsedMeter } from "./ContextUsedMeter";
import type { WorkspaceEdit } from "./EditWorkspaceDialog";
import { IconButton } from "./IconButton";
import { LIFTED, Reorderable, type SortableRow, useSortableRow } from "./Reorderable";
import { SessionIcon } from "./SessionIcon";
import { SessionMarker } from "./SessionMarker";
import { Alert, AlertDescription } from "./ui/alert";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { Separator } from "./ui/separator";
import {
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "./ui/sidebar";
import { WorkspaceTile } from "./WorkspaceTile";

// The expanded sidebar's tree: a Workspace's row, and the Open Workspace's Session rows.
// A row's button is named explicitly, so what else sits inside it never joins its name.

/**
 * Where the tree is shown: beside the Panes on a desktop or tablet, where it can collapse
 * to a column of tiles, or in the phone's drawer, where it is always expanded and rows are
 * taller for touch.
 */
export type SidebarMode = "sidebar" | "drawer";

export type SessionAction = "rename" | "delete";

/**
 * One Workspace: its tile and name, which opens it and is what a drag picks up, and, for
 * the Open Workspace only, its ＋ and ⋯ menus and its Sessions (`children`) underneath.
 */
export function WorkspaceItem({
  workspace,
  isOpen,
  mode,
  onOpen,
  onNewShell,
  onNewClaude,
  onAction,
  children,
}: {
  workspace: WorkspaceState;
  isOpen: boolean;
  mode: SidebarMode;
  onOpen: () => void;
  onNewShell: () => void;
  /** New Claude…, which asks for its details first. */
  onNewClaude: () => void;
  onAction: (action: WorkspaceEdit | "delete") => void;
  children: ReactNode;
}) {
  const { row, handle, isDragging } = useSortableRow(workspace.id);

  return (
    <SidebarMenuItem {...row} className={cn("rounded-md", isDragging && LIFTED)}>
      <h2 className="text-sm font-normal" title={workspace.folder}>
        {/* Opening it starts its Stopped Prime and Worker and shows it as last left on this Device. */}
        <SidebarMenuButton
          {...handle}
          aria-label={workspace.name}
          onClick={onOpen}
          className={cn(mode === "drawer" && "h-10", isOpen && "pr-16 font-semibold")}
        >
          {/* A folded Workspace's tile carries its Sessions' Waiting, then their Bells. */}
          <WorkspaceTile
            workspace={workspace}
            marker={isOpen ? null : workspaceMarker(workspace)}
          />
          <span>{workspace.name}</span>
        </SidebarMenuButton>
      </h2>
      {isOpen && (
        <div
          className={cn(
            "absolute right-1 flex items-center",
            mode === "drawer" ? "top-2" : "top-0.5",
          )}
        >
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton label={`New session in ${workspace.name}`}>
                <PlusIcon />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={onNewShell}>
                <TerminalIcon />
                New shell
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onNewClaude}>
                <SparklesIcon />
                New Claude…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton label={`Actions for ${workspace.name}`}>
                <MoreHorizontalIcon />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => onAction("rename")}>
                <PencilIcon />
                Rename
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onAction("folder")}>
                <FolderInputIcon />
                Change folder
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onSelect={() => onAction("delete")}>
                <Trash2Icon />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
      {isOpen && workspace.missing && (
        // A note, not an alert: it describes the Workspace rather than announcing a change.
        <Alert variant="destructive" role="note" className="mx-1 mt-1 w-auto px-3 py-2">
          <TriangleAlertIcon />
          <AlertDescription className="text-xs">
            <p>
              Missing: its folder is gone, so Sessions can't start. Running ones carry on.{" "}
              <Button
                variant="link"
                onClick={() => onAction("folder")}
                className="h-auto p-0 text-current text-xs underline underline-offset-2"
              >
                Change folder
              </Button>
            </p>
          </AlertDescription>
        </Alert>
      )}
      {isOpen && children}
    </SidebarMenuItem>
  );
}

/** The Open Workspace's Sessions: Prime, Worker, a divider, then its Other Sessions. */
export function SessionList({
  workspace,
  shown,
  mode,
  onOpen,
  onAction,
  onReorder,
}: {
  workspace: WorkspaceState;
  shown: ReadonlySet<string>;
  mode: SidebarMode;
  onOpen: (session: SessionState) => void;
  onAction: (session: SessionState, action: SessionAction) => void;
  /** Every Other Session's id, in the order one was dragged into. */
  onReorder: (ids: string[]) => Promise<void>;
}) {
  const { prime, worker, others } = sessionsByRole(workspace.sessions);
  const props = (session: SessionState) => ({
    session,
    isShown: shown.has(session.id),
    mode,
    onOpen: () => onOpen(session),
    onAction: (action: SessionAction) => onAction(session, action),
  });
  // Only the Other Sessions reorder; the Prime and Worker sit above them, out of reach.
  return (
    <SidebarMenuSub className="mr-0 pr-0">
      {prime && <SessionItem key={prime.id} {...props(prime)} />}
      {worker && <SessionItem key={worker.id} {...props(worker)} />}
      {others.length > 0 && (
        <li aria-hidden="true" className="py-1">
          <Separator className="bg-sidebar-border" />
        </li>
      )}
      <Reorderable ids={others.map((s) => s.id)} onReorder={onReorder}>
        {others.map((session) => (
          <SortableSessionItem key={session.id} {...props(session)} />
        ))}
      </Reorderable>
    </SidebarMenuSub>
  );
}

/** An Other Session's row, which reorders by dragging it. */
function SortableSessionItem(props: Omit<ComponentProps<typeof SessionItem>, "drag">) {
  return <SessionItem {...props} drag={useSortableRow(props.session.id)} />;
}

/**
 * One Session: its icon and name, a "stopped" badge when it is, its Context used ring, its
 * marker, and a ⋯ menu. The Prime and Worker can't be renamed or deleted, so theirs appears
 * only when Stopped, to restart. The ring sits beside the button, never in it, so it is read
 * on its own; in the sidebar its row is too short for a number, so its tooltip gives it, and in
 * the drawer it shows the number and a tap on it falls through to the row.
 */
function SessionItem({
  session,
  isShown,
  mode,
  onOpen,
  onAction,
  drag,
}: {
  session: SessionState;
  /** It is on screen, in a Pane. */
  isShown: boolean;
  mode: SidebarMode;
  onOpen: () => void;
  onAction: (action: SessionAction) => void;
  /** How an Other Session's row is dragged; the Prime and Worker have none. */
  drag?: SortableRow;
}) {
  const actions = useActions();
  const stopped = session.status === "stopped";
  const fixed = session.role !== null;
  const hasMenu = !fixed || stopped;
  const drawer = mode === "drawer";
  // Room on the right for what sits over the button there, 4px apart: the ⋯ (24px), the
  // marker (14px) and the ring (16px, or 28px in the drawer).
  const ring = contextUsedView(session) === null ? 0 : drawer ? 32 : 20;
  const rightPadding = (hasMenu ? 48 : 28) + ring;
  return (
    <SidebarMenuSubItem
      {...drag?.row}
      className={cn("rounded-md", drag?.isDragging && LIFTED)}
    >
      <SidebarMenuSubButton
        asChild
        isActive={isShown}
        style={{ paddingRight: rightPadding }}
        className={cn(
          "w-full",
          drawer ? "h-9" : "h-7",
          stopped && "text-muted-foreground",
          "data-[active=true]:shadow-[inset_2px_0_0_var(--primary)]",
        )}
      >
        <button
          type="button"
          {...drag?.handle}
          aria-label={session.name}
          aria-current={isShown ? "true" : undefined}
          onClick={onOpen}
        >
          <span
            role="img"
            aria-label={
              session.kind === "claude"
                ? `${session.name} is a Claude Session`
                : `${session.name} is a shell`
            }
            className={cn("flex", stopped && "opacity-50")}
          >
            <SessionIcon session={session} className="size-4" />
          </span>
          <span className="truncate">{session.name}</span>
          {stopped && (
            <Badge
              variant="outline"
              className="h-4 px-1.5 text-[10px] font-normal tracking-wide text-muted-foreground uppercase"
            >
              stopped
            </Badge>
          )}
        </button>
      </SidebarMenuSubButton>
      <span className="pointer-events-none absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-1">
        {drawer ? (
          <ContextUsedMeter
            session={session}
            variant="ring"
            tooltip={false}
            ringClassName="size-7"
          />
        ) : (
          <ContextUsedMeter
            session={session}
            variant="ring"
            tooltip
            showNumber={false}
            ringClassName="size-4"
            className="pointer-events-auto"
          />
        )}
        <SessionMarker session={session} />
        {hasMenu && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                label={`Actions for ${session.name}`}
                className="pointer-events-auto size-6"
              >
                <MoreHorizontalIcon />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {stopped && (
                <DropdownMenuItem
                  onSelect={() => void actions.restartSession(session.id)}
                >
                  <RotateCcwIcon />
                  Restart
                </DropdownMenuItem>
              )}
              {!fixed && (
                <>
                  <DropdownMenuItem onSelect={() => onAction("rename")}>
                    <PencilIcon />
                    Rename
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={() => onAction("delete")}
                  >
                    <Trash2Icon />
                    Delete
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </span>
    </SidebarMenuSubItem>
  );
}
