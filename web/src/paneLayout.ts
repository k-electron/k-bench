import { sessionsByRole } from "../../src/shared/session-roles.ts";
import type {
  RightPaneState,
  SessionState,
  WorkspaceState,
} from "../../src/shared/state-protocol.ts";

/*
 * What `panes.ts` works its Panes out of: the divider's math and what its storage holds, and
 * which Sessions a Workspace's two Panes show. Nothing here is state.
 */

export type Side = "left" | "right";

/** How close to an edge, as a share of the width, the divider shuts that Pane. */
export const SHUT_EDGE = 0.08;

/** Where the divider sits for one Workspace on this Device. */
export interface Divider {
  /**
   * Share of the width the left Pane takes while both are open. While one is shut, the
   * share it reopens at.
   */
  ratio: number;
  /** The shut Pane, which shows only a Rail, if either is. */
  shut: Side | null;
}

export const HALF_AND_HALF: Divider = { ratio: 0.5, shut: null };

/** Where the divider sits after it is moved to `ratio`. */
export function moveDivider(ratio: number, reopenAt: number): Divider {
  if (ratio < SHUT_EDGE) return { ratio: reopenAt, shut: "left" };
  if (ratio > 1 - SHUT_EDGE) return { ratio: reopenAt, shut: "right" };
  return { ratio, shut: null };
}

export function isDivider(value: unknown): value is Divider {
  if (typeof value !== "object" || value === null) return false;
  const { ratio, shut } = value as Record<string, unknown>;
  return (
    typeof ratio === "number" &&
    ratio > 0 &&
    ratio < 1 &&
    (shut === null || shut === "left" || shut === "right")
  );
}

export const isSide = (value: unknown): value is Side =>
  value === "left" || value === "right";

export const otherSide = (side: Side): Side => (side === "left" ? "right" : "left");

export const NO_RIGHT_PANE: RightPaneState = { shown: null, tabs: [] };

/** The two Panes of a Workspace, and the right Pane's Worker and Tabs. */
export function workspacePanes(workspace: WorkspaceState | undefined): {
  left: SessionState | undefined;
  right: SessionState | undefined;
  worker: SessionState | undefined;
  tabs: SessionState[];
} {
  const sessions = workspace?.sessions ?? [];
  const { shown, tabs } = workspace?.rightPane ?? NO_RIGHT_PANE;
  const { prime, worker, others: otherList } = sessionsByRole(sessions);
  const others = new Map(otherList.map((s) => [s.id, s]));
  // An Other Session that was deleted (here or on another Device) gives way to the Worker.
  const other = shown === null ? undefined : others.get(shown);
  return {
    left: prime,
    right: other ?? worker,
    worker,
    tabs: tabs.flatMap((id) => others.get(id) ?? []),
  };
}
