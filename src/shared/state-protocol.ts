/**
 * The state protocol, the one definition the server, the browser and the test harness all
 * use. The server pushes the Workspaces and Sessions as full snapshots on the events
 * WebSocket (`GET /api/events`), and answers every successful change request with a
 * `State-Revision` header naming the snapshot from which the change shows (see `StateFeed`
 * on the server).
 *
 * Imported by the browser too, so this file has no imports and no Node APIs.
 */

/** What a Session runs: the owner's shell, or Claude Code (a Claude Session). */
export type SessionKind = "shell" | "claude";

/**
 * Which of a Workspace's two fixed Claude Sessions a Session is: its Prime or its Worker.
 * A Session with no role is an Other Session.
 */
export type SessionRole = "prime" | "worker";

/**
 * What a running Claude Session's Claude Code is doing: Working in a turn, Waiting on the
 * owner mid-turn, or Idle. Only Claude Sessions have one.
 */
export type SessionActivity = "working" | "waiting" | "idle";

export interface SessionState {
  id: string;
  name: string;
  kind: SessionKind;
  role: SessionRole | null;
  status: "running" | "stopped";
  /** The Session's program rang the terminal bell and nobody has seen it since. */
  bell: boolean;
  /** A running Claude Session's state; null for a shell and for a Stopped Session. */
  activity: SessionActivity | null;
  /**
   * A Claude Session's Model and Context used as Claude Code last reported them, kept while
   * it is Stopped; null for a shell and before Claude Code has reported.
   */
  report: ClaudeReport | null;
  /**
   * Whether a Claude Session has a Transcript to show: its Claude Code reported the
   * conversation's file. False for a shell, and for a Claude Session launched before k-bench
   * followed transcripts, until it restarts.
   */
  hasTranscript: boolean;
}

/**
 * What a Claude Session's Claude Code last reported through its status line, as facts. Each
 * field is null until a report has carried it, and keeps its last value when a report leaves
 * it out, except that Context used and its tokens start afresh with a new Claude conversation.
 */
export interface ClaudeReport {
  /** The Model, by Claude Code's display name, such as "Opus 5.5". */
  model: string | null;
  /** Context used: the share of the context window, as Claude Code reported it, 0 to 100. */
  contextUsed: number | null;
  /** The tokens in the context window that Context used counts. */
  tokensUsed: number | null;
  /** The size of the context window, in tokens. */
  contextWindow: number | null;
}

/**
 * What a Workspace's right Pane holds, kept on the Host so it follows the owner between
 * devices: its tabs after the Worker's, each an Other Session's id in the owner's order,
 * and the one shown, or null for the Worker.
 */
export interface RightPaneState {
  shown: string | null;
  tabs: string[];
}

export interface WorkspaceState {
  id: string;
  name: string;
  folder: string;
  position: number;
  /** Orders Workspaces by when they were created; larger is newer. Not a time to show. */
  createdAt: number;
  /** The folder no longer exists on the Host. */
  missing: boolean;
  sessions: SessionState[];
  rightPane: RightPaneState;
}

/**
 * The last reading of one of the owner's Usage limits, as facts. The browser works out what
 * it shows from these and the time. Every time is in milliseconds since the epoch.
 */
export interface UsageLimit {
  /** The share of the limit's window used, as Claude Code reported it: 0 to 100. */
  usedPercentage: number;
  /** When the limit's window resets. */
  resetsAt: number;
  /** When k-bench received the reading. */
  receivedAt: number;
}

/** The owner's two Usage limits, each null until k-bench has had a reading of it. */
export interface UsageLimits {
  fiveHour: UsageLimit | null;
  weekly: UsageLimit | null;
}

export interface State {
  workspaces: WorkspaceState[];
  /**
   * The Open Workspace, the one the main view shows on every device: the one last opened,
   * else the first by position. Null when there are no Workspaces.
   */
  openWorkspaceId: string | null;
  /** The owner's Usage limits, the same on every Device. */
  usageLimits: UsageLimits;
}

/**
 * What the events WebSocket pushes: the state, plus the revision it is fresh to. A change
 * request answers with the revision whose snapshot first shows it. Revisions start again
 * from 0 when the server restarts.
 */
export type Snapshot = State & { revision: number };

/** The header a successful change request answers with: the revision that shows it. */
export const REVISION_HEADER = "State-Revision";

/** The path of the events WebSocket. */
export const EVENTS_PATH = "/api/events";

/** The text frame the server sends for `state` at `revision`. */
export function encodeSnapshot(state: State, revision: number): string {
  return JSON.stringify({ revision, ...state });
}

/** The snapshot a text frame holds, or undefined when it is not one. */
export function decodeSnapshot(text: string): Snapshot | undefined {
  let snapshot: Partial<Snapshot> | null;
  try {
    snapshot = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (
    typeof snapshot !== "object" ||
    snapshot === null ||
    typeof snapshot.revision !== "number" ||
    !Array.isArray(snapshot.workspaces)
  ) {
    return undefined;
  }
  return snapshot as Snapshot;
}

/**
 * The revision a response's headers name, from which snapshots show its change. NaN when
 * the header is missing: no snapshot reaches NaN, so a wait for it times out.
 */
export function revisionOf(headers: { get(name: string): string | null }): number {
  return Number(headers.get(REVISION_HEADER) ?? Number.NaN);
}
