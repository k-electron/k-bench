import { type ReactNode, useEffect } from "react";
import { DesktopTitle } from "@/components/DesktopTitle";
import { PhoneMenuButton, PhoneTitle, PhoneView } from "@/components/PhoneView";
import { SettingsPage } from "@/components/SettingsPage";
import { Sidebar } from "@/components/Sidebar";
import { TOP_BAR_CONTAINER } from "@/components/TopBarContextUsed";
import { SidebarInset, SidebarProvider, useSidebar } from "@/components/ui/sidebar";
import { WorkspaceView } from "@/components/WorkspaceView";
import { cn } from "@/lib/utils";
import { DEFAULT_SETTINGS, type Settings } from "../../src/shared/settings.ts";
import { usePanes } from "./panes";
import { type Actions, ActionsProvider, useAppState } from "./useAppState";
import { useIsPhone } from "./useIsPhone";
import { useKeyboardUp } from "./useKeyboardUp";
import { SettingsProvider } from "./useSettings";
import { useSettingsRoute } from "./useSettingsRoute";
import { useSidebarCollapsed } from "./useSidebarCollapsed";

/**
 * The app, inside shadcn's `SidebarProvider`, which holds whether the sidebar is collapsed
 * (kept on this Device) and whether the phone's drawer is open.
 */
export function App() {
  const [collapsed, setCollapsed] = useSidebarCollapsed();
  return (
    <SidebarProvider
      open={!collapsed}
      onOpenChange={(open) => setCollapsed(!open)}
      className="h-full min-h-0"
    >
      <Shell />
    </SidebarProvider>
  );
}

/** No Session is on screen. */
const NONE_SHOWN: ReadonlySet<string> = new Set();

/**
 * The app shell. On a desktop or tablet, the sidebar beside the Open Workspace's two Panes.
 * On a phone, one Session of the Open Workspace filling the screen, under a
 * `Workspace › Session` title, with the sidebar in the Sidebar's own drawer.
 *
 * The Settings page takes the main view's place. The Panes aren't drawn under it, so their
 * terminals are detached: no Session counts as viewed, and a Bell rung meanwhile stays.
 * Whatever the owner chooses to open from the sidebar leaves it.
 */
function Shell() {
  const { state, actions, error } = useAppState();
  const phone = useIsPhone();
  // With the on-screen keyboard up the app fits the space above it, minus the header and
  // the Extra keys row, which a compact overlay on the terminal replaces.
  const keyboardUp = useKeyboardUp(phone);
  const panes = usePanes(state, actions, phone);
  const { setOpenMobile } = useSidebar();
  const closeDrawer = () => setOpenMobile(false);
  const { onSettings, openSettings, leaveSettings } = useSettingsRoute();

  const title = onSettings
    ? "Settings — k-bench"
    : panes.workspace
      ? `${panes.workspace.name} — k-bench`
      : "k-bench";
  useEffect(() => {
    document.title = title;
  }, [title]);

  /** Opens a Workspace the owner chose. */
  const openWorkspace = (workspaceId: string) => {
    leaveSettings();
    panes.open(workspaceId);
  };

  /** Shows a new Session, once it is in state. */
  const openCreated = (workspaceId: string, id: string | undefined) => {
    if (id === undefined) return;
    leaveSettings();
    panes.show(workspaceId, id);
    closeDrawer();
  };

  return (
    <Providers actions={actions} settings={state?.settings ?? DEFAULT_SETTINGS}>
      <Sidebar
        state={state}
        shown={onSettings ? NONE_SHOWN : panes.shown}
        onSettings={onSettings}
        onOpenSettings={() => {
          openSettings();
          closeDrawer();
        }}
        onOpenSession={(workspaceId, session) => {
          leaveSettings();
          panes.show(workspaceId, session.id);
          closeDrawer();
        }}
        onOpenWorkspace={(workspaceId) => {
          openWorkspace(workspaceId);
          closeDrawer();
        }}
        // The drawer stays open, as after any create, so the owner sees why.
        onCreateWorkspace={(input) => actions.createWorkspace(input, openWorkspace)}
        onCreateSession={async (workspaceId) => {
          openCreated(workspaceId, await actions.createSession(workspaceId));
        }}
        onCreateClaudeSession={async (workspaceId, input) => {
          // A refusal rejects, so the dialog can show it; it stays open.
          openCreated(workspaceId, await actions.createClaudeSession(workspaceId, input));
        }}
        error={error}
      />
      <SidebarInset
        className={cn(
          "min-w-0",
          keyboardUp && "fixed inset-x-0 top-(--app-top) h-(--app-height)",
        )}
      >
        {!keyboardUp && (
          <header
            className={cn(
              "flex h-11 shrink-0 items-center gap-1 border-b px-2",
              TOP_BAR_CONTAINER,
            )}
          >
            {phone && (
              <PhoneMenuButton
                panes={panes}
                onSettings={onSettings}
                onOpen={() => setOpenMobile(true)}
              />
            )}
            {onSettings ? (
              <h1 className="px-2 text-sm font-medium">Settings</h1>
            ) : phone ? (
              <PhoneTitle panes={panes} />
            ) : (
              panes.workspace && (
                <DesktopTitle workspace={panes.workspace} session={panes.topBarSession} />
              )
            )}
          </header>
        )}
        <div className="relative flex min-h-0 flex-1 flex-col">
          {state &&
            (onSettings ? (
              <SettingsPage />
            ) : phone ? (
              <PhoneView
                panes={panes}
                workspaces={state.workspaces}
                keyboardUp={keyboardUp}
              />
            ) : (
              <WorkspaceView panes={panes} workspaces={state.workspaces} />
            ))}
        </div>
      </SidebarInset>
    </Providers>
  );
}

/** What every component of the shell can ask for: the owner's actions and Settings. */
function Providers({
  actions,
  settings,
  children,
}: {
  actions: Actions;
  settings: Settings;
  children: ReactNode;
}) {
  return (
    <ActionsProvider value={actions}>
      <SettingsProvider value={settings}>{children}</SettingsProvider>
    </ActionsProvider>
  );
}
