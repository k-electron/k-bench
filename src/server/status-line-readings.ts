import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { basename, join } from "node:path";
import { readStatusLine } from "./claude.ts";
import type { Store } from "./store.ts";

/**
 * The folder of an instance's data folder that Claude Sessions leave status line readings in.
 * Named for the Usage limits, which it held first; renaming it would lose a reading left
 * while k-bench was down across an upgrade.
 */
export function statusLineReadingsDir(dataDir: string): string {
  return join(dataDir, "usage-readings");
}

/** A reading k-bench has claimed, renamed so a newer one from the same Session can land. */
const CLAIMED = ".claimed-";

/**
 * How old a reading still being written must be before it counts as abandoned: the wrapper
 * writes one in a moment, so one this old was left by a status line stopped before its `mv`.
 */
const ABANDONED_MS = 60_000;

/**
 * Takes the readings Claude Sessions' status lines leave in the readings folder (see the
 * wrapper in session-program.ts) into the store: each one's Model and Context used for the Claude
 * Session that left it, and the owner's Usage limits when it carries them. Each reading is a
 * file holding a whole status line input, named after its Session, so a Session's newer
 * reading replaces one not taken yet, and a reading left by a Session that has stopped since
 * is still its own; its time is when it was written, so readings left while k-bench was down
 * still count from when Claude Code sent them. Files
 * starting with "." other than claimed ones are still being written, and are left alone
 * until they are a minute old, when they are removed as abandoned.
 */
export class StatusLineReadings {
  private readonly dir: string;
  private readonly store: Store;

  constructor(dir: string, store: Store) {
    this.dir = dir;
    this.store = store;
    mkdirSync(dir, { recursive: true });
  }

  /**
   * Records every waiting reading, oldest first, and removes it. `panes` maps each live tmux
   * pane's id (such as `%3`) to its Session, for readings an earlier k-bench's wrapper named
   * after the pane; one whose Session can't be told, or is gone, still counts for the Usage
   * limits. A field or window a reading leaves out, or reports malformed, keeps its last
   * value (but see `Store.setClaudeReport` for a new conversation). Returns whether anything
   * was taken.
   */
  take(panes: ReadonlyMap<string, string>): boolean {
    const claimed: string[] = [];
    for (const name of readdirSync(this.dir)) {
      if (name.startsWith(CLAIMED)) {
        // Left by a k-bench that stopped while taking it.
        claimed.push(join(this.dir, name));
      } else if (name.startsWith(".") && name.endsWith(".tmp")) {
        removeIfAbandoned(join(this.dir, name));
      } else if (!name.startsWith(".") && name.endsWith(".json")) {
        const path = join(this.dir, `${CLAIMED}${name}`);
        try {
          // Renamed before reading, so a newer reading moved in meanwhile isn't lost.
          renameSync(join(this.dir, name), path);
          claimed.push(path);
        } catch {
          // Gone already.
        }
      }
    }
    const readings = claimed
      .map((path) => {
        try {
          const receivedAt = Math.round(statSync(path).mtimeMs);
          const input = readFileSync(path, "utf8");
          unlinkSync(path);
          return { receivedAt, sessionId: whose(path, panes), ...readStatusLine(input) };
        } catch {
          return undefined;
        }
      })
      .filter((reading) => reading !== undefined)
      .sort((a, b) => a.receivedAt - b.receivedAt);
    this.store.transaction(() => {
      for (const { receivedAt, sessionId, usageLimits: limits, report } of readings) {
        if (limits.fiveHour)
          this.store.setUsageLimit("fiveHour", { ...limits.fiveHour, receivedAt });
        if (limits.weekly)
          this.store.setUsageLimit("weekly", { ...limits.weekly, receivedAt });
        if (sessionId !== undefined && report)
          this.store.setClaudeReport(sessionId, report, receivedAt);
      }
    });
    return readings.length > 0;
  }
}

/**
 * The Session a claimed reading belongs to. The wrapper names a reading `<Session id>.json`.
 * One launched by an earlier k-bench, still running in a Claude Session started before the
 * upgrade, names it after its tmux pane, `<pane id without its %>.json`, all digits: that one
 * is the Session's whose pane it is now, if any.
 */
function whose(path: string, panes: ReadonlyMap<string, string>): string | undefined {
  const name = basename(path, ".json").slice(CLAIMED.length);
  return /^\d+$/.test(name) ? panes.get(`%${name}`) : name;
}

/** Removes a reading still being written if it has been for too long to be still going. */
function removeIfAbandoned(path: string): void {
  try {
    if (Date.now() - statSync(path).mtimeMs > ABANDONED_MS) unlinkSync(path);
  } catch {
    // Moved into place or removed meanwhile.
  }
}
