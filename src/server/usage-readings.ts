import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { readUsageLimits } from "./claude.ts";
import type { Store } from "./store.ts";

/** The folder of an instance's data folder that Claude Sessions leave readings in. */
export function usageReadingsDir(dataDir: string): string {
  return join(dataDir, "usage-readings");
}

/** A reading k-bench has claimed, renamed so a newer one from the same pane can land. */
const CLAIMED = ".claimed-";

/**
 * How old a reading still being written must be before it counts as abandoned: the wrapper
 * writes one in a moment, so one this old was left by a status line stopped before its `mv`.
 */
const ABANDONED_MS = 60_000;

/**
 * Takes the Usage limits readings Claude Sessions' status lines leave in the readings folder
 * (see the wrapper in claude.ts) into the store. Each reading is a file holding a whole
 * status line input, named after its pane, so a pane's newer reading replaces one not taken
 * yet; its time is when it was written, so readings left while k-bench was down still count
 * from when Claude Code sent them. Files starting with "." other than claimed ones are still
 * being written, and are left alone until they are a minute old, when they are removed as
 * abandoned.
 */
export class UsageReadings {
  private readonly dir: string;
  private readonly store: Store;

  constructor(dir: string, store: Store) {
    this.dir = dir;
    this.store = store;
    mkdirSync(dir, { recursive: true });
  }

  /**
   * Records every waiting reading, oldest first, and removes it. A window a reading leaves
   * out, or reports malformed, keeps its last value. Returns whether anything was taken.
   */
  take(): boolean {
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
          const receivedAt = statSync(path).mtimeMs;
          const input = readFileSync(path, "utf8");
          unlinkSync(path);
          return { receivedAt: Math.round(receivedAt), limits: readUsageLimits(input) };
        } catch {
          return undefined;
        }
      })
      .filter((reading) => reading !== undefined)
      .sort((a, b) => a.receivedAt - b.receivedAt);
    this.store.transaction(() => {
      for (const { receivedAt, limits } of readings) {
        if (limits.fiveHour)
          this.store.setUsageLimit("fiveHour", { ...limits.fiveHour, receivedAt });
        if (limits.weekly)
          this.store.setUsageLimit("weekly", { ...limits.weekly, receivedAt });
      }
    });
    return readings.length > 0;
  }
}

/** Removes a reading still being written if it has been for too long to be still going. */
function removeIfAbandoned(path: string): void {
  try {
    if (Date.now() - statSync(path).mtimeMs > ABANDONED_MS) unlinkSync(path);
  } catch {
    // Moved into place or removed meanwhile.
  }
}
