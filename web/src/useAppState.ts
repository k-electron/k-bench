import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { LaunchOptions } from "../../src/shared/launch-options.ts";
import type { ContextUsedSetting } from "../../src/shared/settings.ts";
import {
  EVENTS_PATH,
  type RightPaneState,
  type State,
} from "../../src/shared/state-protocol.ts";
import { ApiError, api, type Change } from "./api";
import {
  createStateClient,
  reorderingSessions,
  reorderingWorkspaces,
  type StateClient,
  settingRightPane,
} from "./stateClient";

/** The events WebSocket URL: the server pushes a full state snapshot on every change. */
function eventsUrl(): string {
  const url = new URL(EVENTS_PATH, window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

/**
 * The owner's actions. Each one finishes once its change is in `state`, so whatever runs
 * after it (closing a dialog, opening a new Session in a Pane) sees the result.
 *
 * An action whose form can show why it was refused rejects with an `ApiError`. Opening a
 * Workspace, and creating and restarting a Session, have no form: their refusal goes in
 * `error` instead.
 */
export interface Actions {
  /**
   * When the folder already has a Workspace, opens that one instead with `openExisting` (the
   * view's open, as choosing its name) and says so in `error`, so the owner ends up where
   * they meant to be. Any other refusal rejects.
   */
  createWorkspace(
    input: {
      folder: string;
      name?: string;
      createMissingFolders?: boolean;
    },
    openExisting: (id: string) => void,
  ): Promise<void>;
  updateWorkspace(
    id: string,
    changes: { name?: string; folder?: string; createMissingFolders?: boolean },
  ): Promise<void>;
  /** Shows the new Workspace order at once, then saves it. `ids` is every Workspace. */
  reorderWorkspaces(ids: string[]): Promise<void>;
  /** Makes it the Open Workspace, on every device, and starts its Prime and Worker. */
  openWorkspace(id: string): Promise<void>;
  /**
   * Shows what the Workspace's right Pane holds at once, then saves it on the Host, so
   * every device follows.
   */
  setRightPane(workspaceId: string, rightPane: RightPaneState): Promise<void>;
  deleteWorkspace(id: string): Promise<void>;
  /**
   * The new Session's id, once it is in state. Undefined if it was refused (see `error`) or
   * did not show in time.
   */
  createSession(workspaceId: string): Promise<string | undefined>;
  /**
   * Launches a Claude Session and resolves with its id once it is in state (undefined if it
   * did not show in time). Its dialog shows why it was refused, so a refusal rejects with an
   * `ApiError` instead of going in `error`.
   */
  createClaudeSession(
    workspaceId: string,
    input: { name?: string; claude: LaunchOptions },
  ): Promise<string | undefined>;
  renameSession(sessionId: string, name: string): Promise<void>;
  deleteSession(sessionId: string): Promise<void>;
  restartSession(sessionId: string): Promise<void>;
  /**
   * Shows the Workspace's new Other Session order at once, then saves it. `ids` is every
   * Other Session of the Workspace; its Prime and Worker stay first.
   */
  reorderSessions(workspaceId: string, ids: string[]): Promise<void>;
  /**
   * Saves when Context used turns yellow and red, on the Host, so every Device follows. The
   * old pair stays in force until the Host has the new one.
   */
  saveContextUsedSetting(setting: ContextUsedSetting): Promise<void>;
  /** Goes back to k-bench's defaults for when it turns yellow and red. */
  resetContextUsedSetting(): Promise<void>;
}

/**
 * The Workspaces and Sessions the server reports, and the owner's actions on them.
 *
 * State only ever arrives through the `StateClient` (the events WebSocket), which this
 * mirrors into React state. An action finishes when the client says its change shows. The
 * client resyncs at once when the tab regains focus, since a socket that slept with the
 * device may look open but be dead.
 *
 * Reordering and setting a right Pane go through the client's `showChange`, so they show at
 * once and stay shown until a snapshot has them.
 */
export function useAppState(): {
  state: State | undefined;
  actions: Actions;
  /**
   * Why the last Session create or restart, or Workspace open, was refused, or that a new
   * Workspace's folder already had one; until the next of those.
   */
  error: string | undefined;
} {
  const [state, setState] = useState<State>();
  const [error, setError] = useState<string>();
  const clientRef = useRef<StateClient>(undefined);

  useEffect(() => {
    const created = createStateClient({ openSocket: () => new WebSocket(eventsUrl()) });
    clientRef.current = created;
    const unsubscribe = created.subscribe(setState);
    const resync = () => created.resync();
    window.addEventListener("focus", resync);
    return () => {
      window.removeEventListener("focus", resync);
      unsubscribe();
      created.close();
      clientRef.current = undefined;
    };
  }, []);

  const actions = useMemo((): Actions => {
    const whenShown = (change: Change<unknown>) =>
      clientRef.current?.whenShown(change) ?? Promise.resolve(false);
    const act = async (request: Promise<Change<unknown>>) => {
      await whenShown(await request);
    };
    /**
     * Shows a change at once, over every snapshot, until one has it. A refused or failed
     * save only stops it showing: the owner sees the Host's state, and the action ends.
     */
    const showChange = async (
      apply: (state: State) => State,
      save: Promise<Change<unknown>>,
    ) => {
      const client = clientRef.current;
      if (!client) return void (await save.catch(() => undefined));
      await client.showChange({ apply, save }).catch(() => undefined);
    };
    /** For the actions with no form: a refusal goes in `error` rather than rejecting. */
    const reporting = async <T>(request: () => Promise<T>): Promise<T | undefined> => {
      setError(undefined);
      try {
        return await request();
      } catch (failure) {
        if (!(failure instanceof ApiError)) throw failure;
        setError(failure.message);
        return undefined;
      }
    };

    return {
      createWorkspace: async (input, openExisting) => {
        try {
          await act(api.createWorkspace(input));
        } catch (failure) {
          if (!(failure instanceof ApiError) || !failure.folderOwner) throw failure;
          // Opening clears `error` as it starts, so the message is set after it.
          openExisting(failure.folderOwner.id);
          setError(failure.message);
        }
      },
      updateWorkspace: (id, changes) => act(api.updateWorkspace(id, changes)),
      reorderWorkspaces: (ids) =>
        showChange(reorderingWorkspaces(ids), api.reorderWorkspaces(ids)),
      openWorkspace: async (id) => {
        await reporting(() => act(api.openWorkspace(id)));
      },
      setRightPane: (workspaceId, rightPane) =>
        showChange(
          settingRightPane(workspaceId, rightPane),
          api.setRightPane(workspaceId, rightPane),
        ),
      deleteWorkspace: (id) => act(api.deleteWorkspace(id)),
      createSession: (workspaceId) =>
        reporting(async () => {
          const change = await api.createSession(workspaceId);
          return (await whenShown(change)) ? change.value.id : undefined;
        }),
      createClaudeSession: async (workspaceId, input) => {
        const change = await api.createSession(workspaceId, input);
        return (await whenShown(change)) ? change.value.id : undefined;
      },
      renameSession: (sessionId, name) => act(api.renameSession(sessionId, name)),
      deleteSession: (sessionId) => act(api.deleteSession(sessionId)),
      restartSession: async (sessionId) => {
        await reporting(() => act(api.restartSession(sessionId)));
      },
      reorderSessions: (workspaceId, ids) =>
        showChange(
          reorderingSessions(workspaceId, ids),
          api.reorderSessions(workspaceId, ids),
        ),
      saveContextUsedSetting: (setting) => act(api.setContextUsedSetting(setting)),
      resetContextUsedSetting: () => act(api.resetContextUsedSetting()),
    };
  }, []);

  return { state, actions, error };
}

const ActionsContext = createContext<Actions | undefined>(undefined);

/** Gives every component below it the owner's actions (see `useActions`). */
export const ActionsProvider = ActionsContext.Provider;

/** The owner's actions, from the nearest `ActionsProvider`. */
export function useActions(): Actions {
  const actions = useContext(ActionsContext);
  if (!actions) throw new Error("useActions needs an ActionsProvider above it");
  return actions;
}
