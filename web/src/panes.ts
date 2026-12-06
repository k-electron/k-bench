import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { sessionsByRole } from "../../src/shared/session-roles.ts";
import type {
  RightPaneState,
  SessionState,
  State,
  WorkspaceState,
} from "../../src/shared/state-protocol.ts";
import {
  type Divider,
  HALF_AND_HALF,
  isDivider,
  isSide,
  moveDivider,
  NO_RIGHT_PANE,
  otherSide,
  type Side,
  workspacePanes,
} from "./paneLayout";
import { type PaneTranscript, usePaneTranscript } from "./paneTranscript";
import { loadPerWorkspace, savePerWorkspace } from "./perWorkspaceStorage";
import { forgetSmartTypingOfMissing } from "./smartTyping";
import type { Actions } from "./useAppState";
import { findOpenWorkspace, type HintMarker, hintMarker } from "./workspaces";

export type { Divider, Side } from "./paneLayout";
export type { PaneTranscript } from "./paneTranscript";

/**
 * What a Pane shows in place of its Session's terminal, or the terminal itself:
 * - `terminal`: its Session is running.
 * - `rail`: the Pane is shut. Nothing of it is attached, so its Session can ring its Bell.
 * - `waiting`: the Open Workspace is being opened, which starts its Stopped Prime and
 *   Worker, so their terminals are on their way and Restart isn't offered.
 * - `restart`: its Session is Stopped.
 * - `missing`: its Session is Stopped in a Missing Workspace, which can't start it.
 * - `none`: no Session, or the Pane isn't drawn in this layout.
 */
export type PaneShows = "terminal" | "rail" | "waiting" | "restart" | "missing" | "none";

/** What one Pane shows right now. */
export interface PaneView {
  /** The Session the Pane is for, also while it is shut to its Rail. */
  session: SessionState | undefined;
  shows: PaneShows;
  /**
   * Its terminal lets go of the Session: an open Transcript covers it, and reading the
   * Transcript isn't viewing the Session, so its Bell can be raised.
   */
  paused: boolean;
  /** Its terminal should have the keyboard. An open Transcript has it instead. */
  keyboard: boolean;
  /**
   * Its terminal also takes keyboard focus when it gets the keyboard. The Phone layout's
   * doesn't: its Extra keys type into it, but the on-screen keyboard waits for a tap.
   */
  takesFocus: boolean;
  transcript: PaneTranscript;
}

/**
 * What every Pane shows, in both layouts: the desktop's left and right Pane, and the Phone
 * layout's one Pane. The views, the app shell and the Extra keys render what it says.
 */
export interface Panes {
  /** The Open Workspace, which the main view belongs to. */
  workspace: WorkspaceState | undefined;
  /** The left Pane: always the Prime. Shows nothing in the Phone layout. */
  left: PaneView;
  /** The right Pane: the Worker, or the Other Session the owner opened there. */
  right: PaneView;
  /**
   * The Phone layout's one Pane: the Session last shown in the Open Workspace on this
   * Device, or its Prime. Shows nothing on the desktop.
   */
  phone: PaneView;
  /** The Open Workspace's Worker, whose Tab comes first in the right Pane. */
  worker: SessionState | undefined;
  /** The Other Sessions opened in the right Pane, as its Tabs after the Worker's, in order. */
  tabs: SessionState[];
  /** Where the divider sits. */
  divider: Divider;
  /** The Sessions on screen in an open Pane, for the Sidebar's highlight. */
  shown: ReadonlySet<string>;
  /** The Session the top bar names: the one with the keyboard, or the Phone layout's. */
  topBarSession: SessionState | undefined;
  /** Some Session of the Open Workspace other than the Phone layout's has a Bell. */
  bellHere: boolean;
  /** The hint for the Sessions of every other Workspace, as a folded Workspace's tile has. */
  hintElsewhere: HintMarker | null;
  /**
   * Opens a Workspace, as choosing it by name or loading the page does: makes it the Open
   * Workspace on the Host, which starts its Stopped Prime and Worker, and changes nothing
   * about what it shows.
   */
  open(id: string): void;
  /**
   * Shows a Session of the Open Workspace where it belongs: in the Phone layout the one
   * Pane, on the desktop the Prime's Pane, the Worker's, or a Tab in the right Pane. Showing
   * it in a shut Pane reopens that Pane, and it gets the keyboard.
   */
  show(workspaceId: string, sessionId: string): void;
  /** Shows the Worker in the right Pane. */
  showWorker(): void;
  /**
   * Removes an Other Session's Tab from the right Pane; the Session keeps running. Closing
   * the Tab shown brings back the Worker.
   */
  closeTab(sessionId: string): void;
  /** The owner clicked into a Pane's terminal. */
  focusPane(side: Side): void;
  /**
   * Moves the divider. Within `SHUT_EDGE` of an edge it shuts that Pane, which reopens at
   * `reopenAt`: where the divider was before the drag that shut it. It defaults to the
   * current ratio, which is right for anything but a drag.
   */
  setRatio(ratio: number, reopenAt?: number): void;
  /** Reopens a shut Pane where the divider was before it was shut. */
  reopen(side: Side): void;
}

/**
 * Where the browser keeps each Workspace's divider, which of its Panes has the keyboard and
 * the Session the Phone layout shows. They stay on this Device: a laptop and an iPad can each
 * be set up their own way.
 */
const DIVIDERS_KEY = "k-bench.dividers";
const KEYBOARD_PANES_KEY = "k-bench.keyboard-panes";
const PHONE_SESSIONS_KEY = "k-bench.phone-sessions";

/**
 * Where the browser kept the Pane layout before Workspaces owned the main view, and where the
 * Phone layout kept its one Session before it showed the Open Workspace. They are deleted on
 * load, which throws old layouts away on upgrade.
 */
const RETIRED_KEYS = ["k-bench.layout", "k-bench.phone-session"];

/** Whether the Pane shows a terminal, or what stands in for it, for a Session. */
function whatShows(
  session: SessionState,
  workspace: WorkspaceState,
  starting: boolean,
): PaneShows {
  if (session.status === "running") return "terminal";
  if (starting && session.role !== null) return "waiting";
  return workspace.missing ? "missing" : "restart";
}

/**
 * What each Pane of the Open Workspace shows: the Prime in the desktop's left Pane, and the
 * Worker or one Other Session in its right, or the Phone layout's one Session. `phone` says
 * which layout is in use; both layouts' choices are kept whatever the size.
 *
 * The Open Workspace, and what each Workspace's right Pane shows and its Tabs, come from
 * the state on the Host, so every Device follows them. The divider, which Pane is shut, which
 * Pane has the keyboard and the Phone layout's Session are kept per Workspace in this
 * browser's storage.
 *
 * It owns each Pane's Transcript, and the rules that tie the Panes together. A shut Pane
 * shows its Rail. An open Transcript pauses its terminal and takes the keyboard. A Pane that
 * shows another Session or none, is shut, or isn't drawn in this layout closes its
 * Transcript at once.
 *
 * It also does what any Device does on load, whatever its size: it opens the Open Workspace
 * once, deletes the retired saved layouts, and forgets Smart typing choices of Sessions that
 * no longer exist.
 */
export function usePanes(
  state: State | undefined,
  actions: Actions,
  phone: boolean,
): Panes {
  const [dividers, setDividers] = useState(() =>
    loadPerWorkspace(DIVIDERS_KEY, isDivider),
  );
  const [keyboardPanes, setKeyboardPanes] = useState(() =>
    loadPerWorkspace(KEYBOARD_PANES_KEY, isSide),
  );
  const [phoneSessions, setPhoneSessions] = useState(() =>
    loadPerWorkspace(PHONE_SESSIONS_KEY, (id): id is string => typeof id === "string"),
  );
  // How many open requests are in flight.
  const [opening, setOpening] = useState(0);
  const open = useCallback(
    (id: string) => {
      setOpening((n) => n + 1);
      void actions.openWorkspace(id).finally(() => setOpening((n) => n - 1));
    },
    [actions],
  );

  const workspace = findOpenWorkspace(state);
  const sessions = workspace?.sessions ?? [];
  const { left, right, worker, tabs } = workspacePanes(workspace);
  // The latest state, for changes made after an await (a new Session opening once it is
  // in state) or before the next render, so they build on the right Pane as it is now.
  const latest = useRef(state);
  latest.current = state;

  const openedOnLoad = useOpenOnLoad(state, open);
  const starting = !openedOnLoad || opening > 0;
  useLoadChores(state, workspace);

  useEffect(() => savePerWorkspace(DIVIDERS_KEY, dividers), [dividers]);
  useEffect(() => savePerWorkspace(KEYBOARD_PANES_KEY, keyboardPanes), [keyboardPanes]);
  // Saved before the browser paints, so what is on screen is always what is stored.
  useLayoutEffect(
    () => savePerWorkspace(PHONE_SESSIONS_KEY, phoneSessions),
    [phoneSessions],
  );

  const openId = workspace?.id;
  const divider = (openId && dividers[openId]) || HALF_AND_HALF;
  const focused = (openId && keyboardPanes[openId]) || "left";
  const focusedSide = focused === divider.shut ? otherSide(focused) : focused;

  const phoneSession =
    sessions.find((s) => s.id === (workspace && phoneSessions[workspace.id])) ??
    sessionsByRole(sessions).prime;

  // The Session each Pane draws: none for a Pane that is shut or not drawn in this layout.
  const drawnLeft = !phone && divider.shut !== "left" ? left : undefined;
  const drawnRight = !phone && divider.shut !== "right" ? right : undefined;
  const drawnPhone = phone ? phoneSession : undefined;
  const leftTranscript = usePaneTranscript(drawnLeft?.id);
  const rightTranscript = usePaneTranscript(drawnRight?.id);
  const phoneTranscript = usePaneTranscript(drawnPhone?.id);

  const paneView = (
    session: SessionState | undefined,
    drawn: SessionState | undefined,
    transcript: PaneTranscript,
    hasKeyboard: boolean,
    takesFocus: boolean,
  ): PaneView => {
    const shows: PaneShows = !session
      ? "none"
      : !drawn
        ? "rail"
        : workspace
          ? whatShows(session, workspace, starting)
          : "none";
    return {
      session,
      shows,
      paused: transcript.open,
      // An open Transcript has the keyboard; the terminal takes it back, and its Session, as
      // soon as it closes, while the Transcript is still sliding away.
      keyboard: hasKeyboard && !transcript.open,
      takesFocus,
      transcript,
    };
  };

  const shown = new Set<string>();
  for (const session of [drawnLeft, drawnRight, drawnPhone]) {
    if (session) shown.add(session.id);
  }

  const focusedSession = focusedSide === "left" ? left : right;

  /** Gives the keyboard to a Workspace's Pane. */
  const setFocused = useCallback((workspaceId: string, side: Side) => {
    setKeyboardPanes((current) =>
      current[workspaceId] === side ? current : { ...current, [workspaceId]: side },
    );
  }, []);

  /** Reopens a Workspace's Pane if it is shut, where the divider was before. */
  const reopen = useCallback((workspaceId: string, side: Side) => {
    setDividers((current) => {
      const was = current[workspaceId];
      if (was?.shut !== side) return current;
      return { ...current, [workspaceId]: { ratio: was.ratio, shut: null } };
    });
  }, []);

  /** Changes a Workspace's right Pane, building on what it holds now. */
  const changeRightPane = useCallback(
    (workspaceId: string, change: (current: RightPaneState) => RightPaneState) => {
      const current =
        latest.current?.workspaces.find((w) => w.id === workspaceId)?.rightPane ??
        NO_RIGHT_PANE;
      void actions.setRightPane(workspaceId, change(current));
    },
    [actions],
  );
  const showOnRight = (workspaceId: string, shownId: string | null) => {
    changeRightPane(workspaceId, ({ tabs }) => ({
      shown: shownId,
      tabs: shownId === null || tabs.includes(shownId) ? tabs : [...tabs, shownId],
    }));
    setFocused(workspaceId, "right");
    reopen(workspaceId, "right");
  };

  return {
    workspace,
    left: paneView(
      phone ? undefined : left,
      drawnLeft,
      leftTranscript,
      focusedSide === "left",
      true,
    ),
    right: paneView(
      phone ? undefined : right,
      drawnRight,
      rightTranscript,
      focusedSide === "right",
      true,
    ),
    phone: paneView(drawnPhone, drawnPhone, phoneTranscript, true, false),
    worker,
    tabs,
    divider,
    shown,
    topBarSession: phone ? phoneSession : focusedSession,
    bellHere: sessions.some((s) => s.bell && s.id !== phoneSession?.id),
    hintElsewhere: hintMarker(
      (state?.workspaces ?? []).filter((w) => w !== workspace).flatMap((w) => w.sessions),
    ),
    open,
    show: (workspaceId, sessionId) => {
      if (phone) {
        setPhoneSessions((current) => ({ ...current, [workspaceId]: sessionId }));
        return;
      }
      const session = latest.current?.workspaces
        .find((w) => w.id === workspaceId)
        ?.sessions.find((s) => s.id === sessionId);
      if (session?.role === "worker") showOnRight(workspaceId, null);
      else if (session?.role === "prime") {
        setFocused(workspaceId, "left");
        reopen(workspaceId, "left");
      } else showOnRight(workspaceId, sessionId);
    },
    showWorker: () => {
      if (openId) showOnRight(openId, null);
    },
    closeTab: (sessionId) => {
      if (!openId) return;
      changeRightPane(openId, ({ shown: shownId, tabs }) => ({
        shown: shownId === sessionId ? null : shownId,
        tabs: tabs.filter((id) => id !== sessionId),
      }));
    },
    focusPane: (side) => {
      if (openId) setFocused(openId, side);
    },
    setRatio: (ratio, reopenAt = divider.ratio) => {
      if (!openId) return;
      setDividers((current) => ({ ...current, [openId]: moveDivider(ratio, reopenAt) }));
    },
    reopen: (side) => {
      if (openId) reopen(openId, side);
    },
  };
}

/**
 * What runs once per page load, or as the state changes, at any size: deletes the retired
 * saved layouts, forgets Smart typing choices of Sessions that no longer exist, and keeps
 * the browser tab's title.
 */
function useLoadChores(state: State | undefined, workspace: WorkspaceState | undefined) {
  useEffect(() => {
    try {
      for (const key of RETIRED_KEYS) localStorage.removeItem(key);
    } catch {
      // Storage unavailable: there is nothing saved to throw away either.
    }
  }, []);

  useEffect(() => {
    if (!state) return;
    forgetSmartTypingOfMissing(
      new Set(state.workspaces.flatMap((w) => w.sessions.map((s) => s.id))),
    );
  }, [state]);

  const title = workspace ? `${workspace.name} — k-bench` : "k-bench";
  useEffect(() => {
    document.title = title;
  }, [title]);
}

/**
 * Opens the Open Workspace once, when the first state arrives, so every Device lands on
 * it with its Prime and Worker started, and says whether it has. Only once per load: a
 * Prime the owner quits stays Stopped until they open the Workspace again, so a reconnect
 * must not reopen it.
 */
function useOpenOnLoad(state: State | undefined, open: (id: string) => void): boolean {
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (!state || opened) return;
    setOpened(true);
    if (state.openWorkspaceId) open(state.openWorkspaceId);
  }, [state, open, opened]);
  return opened;
}
