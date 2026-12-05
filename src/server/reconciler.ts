import { CONVERSATION_OPTION, TRANSCRIPT_OPTION } from "./claude.ts";
import type { Store } from "./store.ts";
import type { LiveSession, TmuxDriver } from "./tmux.ts";
import { transcriptFileOf } from "./transcript.ts";

/** A conversation ID as Claude Code makes them. Anything else a hook reports is ignored. */
const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The pane options read with each live Session for its conversation. */
const LISTED = [CONVERSATION_OPTION, TRANSCRIPT_OPTION];

/**
 * Compares the store with what is alive in tmux (ADR-0002). A Session in the store with no
 * live tmux session is Stopped, which callers learn from the returned live ids. A live tmux
 * session on this instance's socket with no store row is an orphan and is killed. A live
 * Claude Session whose Claude Code reported moving to another conversation has the new one
 * stored, so a restart resumes it (ADR-0005), with its transcript file, so its Transcript
 * reads it.
 */
export class Reconciler {
  private readonly store: Store;
  private readonly tmux: TmuxDriver;
  /** Sessions whose tmux session exists before their store row does. Never orphans. */
  private readonly starting = new Set<string>();

  constructor(store: Store, tmux: TmuxDriver) {
    this.store = store;
    this.tmux = tmux;
  }

  /**
   * Runs `start`, which brings the tmux session for `id` to life, without letting a
   * concurrent `reconcile()` mistake it for an orphan. The store row for `id` must exist by
   * the time `start` resolves.
   */
  async whileStarting<T>(id: string, start: () => Promise<T>): Promise<T> {
    this.starting.add(id);
    try {
      return await start();
    } finally {
      this.starting.delete(id);
    }
  }

  /**
   * Kills orphans, stores the conversation each live Claude Session is on, and returns the
   * Sessions that are alive, by id, each with the pane options `paneOptions` names.
   */
  async reconcile(
    paneOptions: readonly string[] = [],
  ): Promise<Map<string, LiveSession>> {
    const listed = await this.tmux.listSessions([...LISTED, ...paneOptions]);
    const live = new Map(listed.map((s) => [s.id, s]));
    for (const [id, session] of [...live]) {
      const conversation = session.options[CONVERSATION_OPTION] ?? "";
      if (CONVERSATION_ID.test(conversation)) {
        const transcriptPath = session.options[TRANSCRIPT_OPTION] ?? "";
        this.store.setConversation(
          id,
          conversation,
          transcriptFileOf(conversation, transcriptPath),
        );
      }
      // Order matters: a Session no longer starting already has its store row.
      if (this.starting.has(id) || this.store.getSession(id)) continue;
      live.delete(id);
      await this.tmux.killSession(id);
    }
    return live;
  }
}
