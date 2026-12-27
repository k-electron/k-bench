import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type LaunchOptions, ROLE_LAUNCH_OPTIONS } from "../shared/launch-options.ts";
import type { Settings } from "../shared/settings.ts";
import type {
  ClaudeReport,
  RightPaneState,
  SessionKind,
  SessionRole,
  UsageLimit,
  UsageLimits,
} from "../shared/state-protocol.ts";
import type { ClaudeReading } from "./claude-report-intake.ts";
import { availableName } from "./naming.ts";

/**
 * Migrations run in order on startup; `PRAGMA user_version` records how many have run.
 * Each is SQL, or a function for a change SQL can't make, and runs in its own transaction.
 * Append only. Per ADR-0002 nothing here records process IDs or running/Stopped status.
 */
const MIGRATIONS: Array<string | ((db: DatabaseSync) => void)> = [
  `
  CREATE TABLE workspaces (
    id       TEXT PRIMARY KEY,
    name     TEXT NOT NULL UNIQUE,
    folder   TEXT NOT NULL,
    position INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    id           TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    created_at   INTEGER NOT NULL,
    UNIQUE (workspace_id, name)
  );
  `,
  // A Session's kind (every row so far is a shell Session) and, for a Claude Session, the
  // conversation ID k-bench generated for it.
  `
  ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'shell';
  ALTER TABLE sessions ADD COLUMN conversation_id TEXT;
  `,
  // A Claude Session's Launch options, as JSON, so a restart can pass them again.
  `
  ALTER TABLE sessions ADD COLUMN launch_options TEXT;
  `,
  // The Host's one record of the Launch options last used to create a Claude Session; the id
  // check keeps it to one row.
  `
  CREATE TABLE claude_last_launch_options (
    id      INTEGER PRIMARY KEY CHECK (id = 1),
    options TEXT NOT NULL
  );
  `,
  // A Session's role: 'prime' or 'worker' for a Workspace's two fixed Claude Sessions, null
  // for an Other Session. A Workspace has at most one of each.
  `
  ALTER TABLE sessions ADD COLUMN role TEXT;
  CREATE UNIQUE INDEX sessions_one_per_role ON sessions (workspace_id, role)
    WHERE role IS NOT NULL;
  `,
  // When each Workspace was created (milliseconds), so the folder picker can open next to the
  // newest. Workspaces from before this get their row order, which sorts them before any new one.
  `
  ALTER TABLE workspaces ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
  UPDATE workspaces SET created_at = rowid;
  `,
  // Every existing Workspace gets a Prime and a Worker, Stopped, each on a fresh conversation.
  addPrimeAndWorker,
  // A Session's place in the owner's order of its Workspace's Other Sessions (the Prime and
  // Worker are listed first whatever theirs). Existing Sessions keep their creation order;
  // the Prime and Worker the previous migration added get positions too, which is harmless.
  // The default keeps inserts that don't name a position working.
  `
  ALTER TABLE sessions ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
  UPDATE sessions SET position = (
    SELECT COUNT(*) FROM sessions earlier
    WHERE earlier.workspace_id = sessions.workspace_id
      AND (earlier.created_at < sessions.created_at
        OR (earlier.created_at = sessions.created_at AND earlier.rowid < sessions.rowid))
  );
  `,
  // The Host's one record of the Open Workspace, the one the main view shows on every
  // device; null when none has been opened. The id check keeps it to one row.
  `
  CREATE TABLE open_workspace (
    id           INTEGER PRIMARY KEY CHECK (id = 1),
    workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL
  );
  `,
  // Each Workspace's right Pane: its tabs (a JSON list of Other Session ids, in order) and
  // the one shown, null for the Worker. A Workspace with no row shows the Worker, no tabs.
  `
  CREATE TABLE right_panes (
    workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    shown        TEXT,
    tabs         TEXT NOT NULL
  );
  `,
  // The Host's last reading of each of the owner's Usage limits: the share used, when its
  // window resets and when the reading came (both milliseconds). One row per limit, none
  // until the first reading of it, named as the state protocol names it.
  `
  CREATE TABLE usage_limits (
    name            TEXT PRIMARY KEY CHECK (name IN ('fiveHour', 'weekly')),
    used_percentage REAL NOT NULL,
    resets_at       INTEGER NOT NULL,
    received_at     INTEGER NOT NULL
  );
  `,
  // Each Claude Session's last report from Claude Code's status line: its Model, Context
  // used, tokens used and context window size, each null until a report carries it, and when
  // the newest report came (milliseconds). Dropped with its Session.
  `
  CREATE TABLE claude_reports (
    session_id     TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    model          TEXT,
    context_used   REAL,
    tokens_used    INTEGER,
    context_window INTEGER,
    received_at    INTEGER NOT NULL
  );
  `,
  // The Claude conversation a Claude Session's last report was made on, null until a report
  // names one: Context used belongs to the conversation, so a new one starts it afresh.
  "ALTER TABLE claude_reports ADD COLUMN conversation_id TEXT",
  // The transcript file Claude Code reported for a Claude Session's conversation, null until
  // its hook reports one (a Claude Session launched before this never does).
  "ALTER TABLE sessions ADD COLUMN transcript_path TEXT",
  // A Prime and a Worker start with k-bench's current Launch options for their role, so their
  // rows keep none: the copies stored until now were never read.
  "UPDATE sessions SET launch_options = NULL WHERE role IS NOT NULL",
  // The owner's Settings they have chosen, each as JSON under its name in `Settings`. One
  // never changed, or reset, has no row, so it takes k-bench's default.
  "CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)",
];

/**
 * How far apart two readings of a Usage limit can say it resets and still be of the same
 * window, in `setUsageLimit`. Far less than the 5-hour limit's window, so the next window,
 * which starts no sooner than this one resets, is never taken for it.
 */
const SAME_WINDOW_MS = 3_600_000;

/** In `setClaudeReport`'s upsert: the report names another conversation than the last did. */
const NEW_CONVERSATION =
  "excluded.conversation_id IS NOT NULL AND claude_reports.conversation_id IS NOT NULL" +
  " AND excluded.conversation_id <> claude_reports.conversation_id";

/**
 * Records a Prime and a Worker for every Workspace. Existing Sessions stay as Other Sessions;
 * one already named "Prime" or "Worker" is renamed first, to "Prime (earlier)" for example,
 * so the names stay unique and the upgrade never fails.
 */
function addPrimeAndWorker(db: DatabaseSync): void {
  const roles = [
    { role: "prime", name: "Prime" },
    { role: "worker", name: "Worker" },
  ] as const;
  const workspaces = db.prepare("SELECT id FROM workspaces").all() as Array<{
    id: string;
  }>;
  const namesIn = db.prepare(
    "SELECT name, created_at AS createdAt FROM sessions WHERE workspace_id = ?",
  );
  const rename = db.prepare(
    "UPDATE sessions SET name = ? WHERE workspace_id = ? AND name = ?",
  );
  const insert = db.prepare(
    `INSERT INTO sessions
       (id, workspace_id, name, created_at, kind, role, conversation_id, launch_options)
     VALUES (?, ?, ?, ?, 'claude', ?, ?, ?)`,
  );
  for (const workspace of workspaces) {
    const rows = namesIn.all(workspace.id) as Array<{ name: string; createdAt: number }>;
    const taken = new Set(rows.map((row) => row.name));
    // Dated just before the Workspace's first Session, so they are listed first, as in a
    // new Workspace.
    const first = Math.min(Date.now(), ...rows.map((row) => row.createdAt));
    for (const { name } of roles) {
      if (!taken.has(name)) continue;
      const earlier = availableName(`${name} (earlier)`, taken);
      rename.run(earlier, workspace.id, name);
      taken.add(earlier);
    }
    for (const [index, { role, name }] of roles.entries()) {
      insert.run(
        randomUUID(),
        workspace.id,
        name,
        first - roles.length + index,
        role,
        randomUUID(),
        JSON.stringify(ROLE_LAUNCH_OPTIONS[role]),
      );
    }
  }
}

export interface WorkspaceRow {
  id: string;
  name: string;
  folder: string;
  position: number;
  /** Orders Workspaces by creation; larger is newer. */
  createdAt: number;
}
export interface SessionRow {
  id: string;
  workspaceId: string;
  name: string;
  kind: SessionKind;
  /** Whether it is the Workspace's Prime or Worker; null for an Other Session. */
  role: SessionRole | null;
  /** The Claude conversation a Claude Session runs; null for a shell Session. */
  conversationId: string | null;
  /**
   * The transcript file of that conversation, as Claude Code reported it with the
   * conversation; null for a shell, and until Claude Code reports one.
   */
  transcriptPath: string | null;
  /**
   * The Launch options the owner created a Claude Session with; null for a shell Session,
   * and for a Prime or Worker, whose are k-bench's for its role.
   */
  launchOptions: LaunchOptions | null;
}

/** A session row as SQLite returns it: the Launch options are still JSON text. */
type RawSessionRow = Omit<SessionRow, "launchOptions"> & { launchOptions: string | null };

function sessionRow<T extends RawSessionRow>(
  raw: T,
): Omit<T, "launchOptions"> & { launchOptions: LaunchOptions | null } {
  return {
    ...raw,
    launchOptions: raw.launchOptions === null ? null : JSON.parse(raw.launchOptions),
  };
}

export class Store {
  private readonly db: DatabaseSync;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.db = new DatabaseSync(join(dataDir, "k-bench.db"));
    this.db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
    this.migrate();
  }

  private migrate(): void {
    const row = this.db.prepare("PRAGMA user_version").get() as { user_version: number };
    for (let version = row.user_version; version < MIGRATIONS.length; version++) {
      this.db.exec("BEGIN");
      try {
        const migration = MIGRATIONS[version];
        if (typeof migration === "function") migration(this.db);
        else this.db.exec(migration as string);
        this.db.exec(`PRAGMA user_version = ${version + 1}`);
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    }
  }

  close(): void {
    this.db.close();
  }

  /** Runs `change` in one transaction: every write in it is kept, or none is. */
  transaction<T>(change: () => T): T {
    this.db.exec("BEGIN");
    try {
      const result = change();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  listWorkspaces(): WorkspaceRow[] {
    return this.db
      .prepare(
        "SELECT id, name, folder, position, created_at AS createdAt FROM workspaces ORDER BY position",
      )
      .all() as unknown as WorkspaceRow[];
  }

  getWorkspace(id: string): WorkspaceRow | undefined {
    return this.db
      .prepare(
        "SELECT id, name, folder, position, created_at AS createdAt FROM workspaces WHERE id = ?",
      )
      .get(id) as unknown as WorkspaceRow | undefined;
  }

  addWorkspace(input: { name: string; folder: string }): WorkspaceRow {
    const id = randomUUID();
    const next = this.db
      .prepare("SELECT COALESCE(MAX(position), -1) + 1 AS position FROM workspaces")
      .get() as { position: number };
    const createdAt = Date.now();
    this.db
      .prepare(
        "INSERT INTO workspaces (id, name, folder, position, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, input.name, input.folder, next.position, createdAt);
    return {
      id,
      name: input.name,
      folder: input.folder,
      position: next.position,
      createdAt,
    };
  }

  /** The most recently created Workspace, if there is one. */
  newestWorkspace(): WorkspaceRow | undefined {
    return this.db
      .prepare(
        "SELECT id, name, folder, position, created_at AS createdAt FROM workspaces ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .get() as unknown as WorkspaceRow | undefined;
  }

  updateWorkspace(id: string, changes: { name?: string; folder?: string }): void {
    if (changes.name !== undefined) {
      this.db
        .prepare("UPDATE workspaces SET name = ? WHERE id = ?")
        .run(changes.name, id);
    }
    if (changes.folder !== undefined) {
      this.db
        .prepare("UPDATE workspaces SET folder = ? WHERE id = ?")
        .run(changes.folder, id);
    }
  }

  /** Sessions go with it (ON DELETE CASCADE). */
  deleteWorkspace(id: string): void {
    this.db.prepare("DELETE FROM workspaces WHERE id = ?").run(id);
  }

  /** Gives each Workspace the position of its index in `ids`, in one transaction. */
  setWorkspaceOrder(ids: string[]): void {
    const update = this.db.prepare("UPDATE workspaces SET position = ? WHERE id = ?");
    this.transaction(() => {
      ids.forEach((id, index) => {
        update.run(index, id);
      });
    });
  }

  /** Gives each of a Workspace's Sessions the position of its index in `ids`, in one transaction. */
  setSessionOrder(workspaceId: string, ids: string[]): void {
    const update = this.db.prepare(
      "UPDATE sessions SET position = ? WHERE id = ? AND workspace_id = ?",
    );
    this.transaction(() => {
      ids.forEach((id, index) => {
        update.run(index, id, workspaceId);
      });
    });
  }

  /** The Prime, then the Worker, then the Other Sessions in the owner's order. */
  listSessions(workspaceId: string): SessionRow[] {
    const rows = this.db
      .prepare(
        `SELECT id, workspace_id AS workspaceId, name, kind, role,
                conversation_id AS conversationId, transcript_path AS transcriptPath,
                launch_options AS launchOptions
         FROM sessions WHERE workspace_id = ?
         ORDER BY CASE role WHEN 'prime' THEN 0 WHEN 'worker' THEN 1 ELSE 2 END,
                  position, rowid`,
      )
      .all(workspaceId) as unknown as RawSessionRow[];
    return rows.map(sessionRow);
  }

  getSession(id: string): (SessionRow & { folder: string }) | undefined {
    const row = this.db
      .prepare(
        `SELECT s.id, s.workspace_id AS workspaceId, s.name, s.kind, s.role,
                s.conversation_id AS conversationId, s.transcript_path AS transcriptPath,
                s.launch_options AS launchOptions, w.folder
         FROM sessions s JOIN workspaces w ON w.id = s.workspace_id WHERE s.id = ?`,
      )
      .get(id) as unknown as (RawSessionRow & { folder: string }) | undefined;
    return row && sessionRow(row);
  }

  /** The Launch options last used to create a Claude Session, if any has been created. */
  getLastLaunchOptions(): LaunchOptions | undefined {
    const row = this.db
      .prepare("SELECT options FROM claude_last_launch_options WHERE id = 1")
      .get() as { options: string } | undefined;
    return row && JSON.parse(row.options);
  }

  setLastLaunchOptions(options: LaunchOptions): void {
    this.db
      .prepare(
        `INSERT INTO claude_last_launch_options (id, options) VALUES (1, ?)
         ON CONFLICT (id) DO UPDATE SET options = excluded.options`,
      )
      .run(JSON.stringify(options));
  }

  /** The Settings the owner has chosen; one never changed, or reset, is left out. */
  getChosenSettings(): Partial<Settings> {
    const rows = this.db
      .prepare("SELECT name, value FROM settings")
      .all() as unknown as Array<{ name: string; value: string }>;
    return Object.fromEntries(
      rows.map(({ name, value }) => [name, JSON.parse(value)]),
    ) as Partial<Settings>;
  }

  setSetting<Name extends keyof Settings>(name: Name, value: Settings[Name]): void {
    this.db
      .prepare(
        `INSERT INTO settings (name, value) VALUES (?, ?)
         ON CONFLICT (name) DO UPDATE SET value = excluded.value`,
      )
      .run(name, JSON.stringify(value));
  }

  /** Forgets the owner's choice, so the setting takes k-bench's default. */
  clearSetting(name: keyof Settings): void {
    this.db.prepare("DELETE FROM settings WHERE name = ?").run(name);
  }

  /** The Workspace last opened, if one has been and it still exists. */
  getOpenWorkspaceId(): string | null {
    const row = this.db
      .prepare("SELECT workspace_id AS workspaceId FROM open_workspace WHERE id = 1")
      .get() as { workspaceId: string | null } | undefined;
    return row?.workspaceId ?? null;
  }

  setOpenWorkspaceId(workspaceId: string | null): void {
    this.db
      .prepare(
        `INSERT INTO open_workspace (id, workspace_id) VALUES (1, ?)
         ON CONFLICT (id) DO UPDATE SET workspace_id = excluded.workspace_id`,
      )
      .run(workspaceId);
  }

  /** The last reading of each Usage limit; null for one never read. */
  getUsageLimits(): UsageLimits {
    const rows = this.db
      .prepare(
        `SELECT name, used_percentage AS usedPercentage, resets_at AS resetsAt,
                received_at AS receivedAt
         FROM usage_limits`,
      )
      .all() as unknown as Array<UsageLimit & { name: keyof UsageLimits }>;
    const limit = (name: keyof UsageLimits): UsageLimit | null => {
      const row = rows.find((r) => r.name === name);
      return row
        ? {
            usedPercentage: row.usedPercentage,
            resetsAt: row.resetsAt,
            receivedAt: row.receivedAt,
          }
        : null;
    };
    return { fiveHour: limit("fiveHour"), weekly: limit("weekly") };
  }

  /**
   * Records a reading of one Usage limit in place of the last when it is of a later window,
   * or of the same window and used as much or more. Not the newest received: every Claude
   * Session's status line redraws on Claude Code's refresh interval with the Usage limits as
   * they were at that Session's own last reply, so an idle Session keeps sending an old
   * reading, and within a window the share used only grows. Two readings whose reset times
   * are less than `SAME_WINDOW_MS` apart are of the same window; a later window resets a whole
   * window after the last. Whatever order they are recorded in, the same reading wins.
   */
  setUsageLimit(limit: keyof UsageLimits, reading: UsageLimit): void {
    this.db
      .prepare(
        `INSERT INTO usage_limits (name, used_percentage, resets_at, received_at)
         VALUES (:name, :used, :resets, :received)
         ON CONFLICT (name) DO UPDATE SET
           used_percentage = excluded.used_percentage,
           resets_at = excluded.resets_at,
           received_at = max(excluded.received_at, usage_limits.received_at)
         WHERE excluded.resets_at >= usage_limits.resets_at + :sameWindow
            OR (abs(excluded.resets_at - usage_limits.resets_at) < :sameWindow
                AND excluded.used_percentage >= usage_limits.used_percentage)`,
      )
      .run({
        name: limit,
        used: reading.usedPercentage,
        resets: reading.resetsAt,
        received: reading.receivedAt,
        sameWindow: SAME_WINDOW_MS,
      });
  }

  /** Every Claude Session's last report, by Session id; a Session with none is left out. */
  getClaudeReports(): Map<string, ClaudeReport> {
    const rows = this.db
      .prepare(
        `SELECT session_id AS sessionId, model, context_used AS contextUsed,
                tokens_used AS tokensUsed
         FROM claude_reports`,
      )
      .all() as unknown as Array<ClaudeReport & { sessionId: string }>;
    return new Map(
      rows.map(({ sessionId, model, contextUsed, tokensUsed }) => [
        sessionId,
        { model, contextUsed, tokensUsed },
      ]),
    );
  }

  /**
   * Records a Claude Session's report over its last: a field the report leaves out keeps its
   * last value, except that a report on another Claude conversation than the last (after
   * `/clear`, say) replaces Context used and its tokens outright, even with nothing. A report
   * that names no conversation, or follows one that named none, counts as the same one. A
   * report received before the last is ignored, and a Session that is gone, or is a shell, is
   * left alone.
   */
  setClaudeReport(sessionId: string, report: ClaudeReading, receivedAt: number): void {
    this.db
      .prepare(
        `INSERT INTO claude_reports
           (session_id, model, context_used, tokens_used, conversation_id, received_at)
         SELECT id, ?, ?, ?, ?, ? FROM sessions WHERE id = ? AND kind = 'claude'
         ON CONFLICT (session_id) DO UPDATE SET
           model = COALESCE(excluded.model, claude_reports.model),
           context_used = CASE WHEN ${NEW_CONVERSATION} THEN excluded.context_used
             ELSE COALESCE(excluded.context_used, claude_reports.context_used) END,
           tokens_used = CASE WHEN ${NEW_CONVERSATION} THEN excluded.tokens_used
             ELSE COALESCE(excluded.tokens_used, claude_reports.tokens_used) END,
           conversation_id = COALESCE(excluded.conversation_id, claude_reports.conversation_id),
           received_at = excluded.received_at
         WHERE excluded.received_at >= claude_reports.received_at`,
      )
      .run(
        report.model ?? null,
        report.contextUsed ?? null,
        report.tokensUsed ?? null,
        report.conversationId ?? null,
        receivedAt,
        sessionId,
      );
  }

  /**
   * Records the Claude conversation a Claude Session is now on, with its transcript file or
   * null, in place: no history is kept. The two always change together, so a path never
   * outlives its conversation. A shell Session, or one not stored yet, is left alone.
   * Returns whether either changed.
   */
  setConversation(
    id: string,
    conversationId: string,
    transcriptPath: string | null,
  ): boolean {
    const { changes } = this.db
      .prepare(
        `UPDATE sessions SET conversation_id = ?, transcript_path = ?
         WHERE id = ? AND kind = 'claude'
           AND (conversation_id IS NOT ? OR transcript_path IS NOT ?)`,
      )
      .run(conversationId, transcriptPath, id, conversationId, transcriptPath);
    return Number(changes) > 0;
  }

  /** What the Workspace's right Pane holds: the Worker and no tabs until it is set. */
  getRightPane(workspaceId: string): RightPaneState {
    const row = this.db
      .prepare("SELECT shown, tabs FROM right_panes WHERE workspace_id = ?")
      .get(workspaceId) as { shown: string | null; tabs: string } | undefined;
    return row
      ? { shown: row.shown, tabs: JSON.parse(row.tabs) }
      : { shown: null, tabs: [] };
  }

  setRightPane(workspaceId: string, rightPane: RightPaneState): void {
    this.db
      .prepare(
        `INSERT INTO right_panes (workspace_id, shown, tabs) VALUES (?, ?, ?)
         ON CONFLICT (workspace_id) DO UPDATE SET shown = excluded.shown, tabs = excluded.tabs`,
      )
      .run(workspaceId, rightPane.shown, JSON.stringify(rightPane.tabs));
  }

  renameSession(id: string, name: string): void {
    this.db.prepare("UPDATE sessions SET name = ? WHERE id = ?").run(name, id);
  }

  deleteSession(id: string): void {
    this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
  }

  addSession(input: {
    id: string;
    workspaceId: string;
    name: string;
    /** Makes it a Claude Session running this conversation. */
    conversationId?: string;
    /** The Launch options of a Claude Session the owner made. */
    launchOptions?: LaunchOptions;
    /** Makes it the Workspace's Prime or Worker. */
    role?: SessionRole;
  }): SessionRow {
    const conversationId = input.conversationId ?? null;
    const launchOptions = conversationId === null ? null : (input.launchOptions ?? null);
    const kind = conversationId === null ? "shell" : "claude";
    const role = input.role ?? null;
    // A new Session goes last in its Workspace's order.
    const next = this.db
      .prepare(
        "SELECT COALESCE(MAX(position), -1) + 1 AS position FROM sessions WHERE workspace_id = ?",
      )
      .get(input.workspaceId) as { position: number };
    this.db
      .prepare(
        `INSERT INTO sessions
           (id, workspace_id, name, created_at, kind, role, conversation_id, launch_options,
            position)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.workspaceId,
        input.name,
        Date.now(),
        kind,
        role,
        conversationId,
        launchOptions && JSON.stringify(launchOptions),
        next.position,
      );
    return {
      id: input.id,
      workspaceId: input.workspaceId,
      name: input.name,
      kind,
      role,
      conversationId,
      transcriptPath: null,
      launchOptions,
    };
  }
}
