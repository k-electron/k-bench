import { useCallback, useEffect, useRef, useState } from "react";
import type {
  TranscriptPage,
  TranscriptTurn,
} from "../../src/shared/transcript-protocol.ts";
import { api } from "./api";

/** What an open Transcript has to show. */
export interface TranscriptPages {
  /**
   * `ok` once there are turns to show (possibly none, before the first message), `loading`
   * before then, `failed` when the server couldn't be asked, or the notice the server
   * answered instead of turns.
   */
  status: "loading" | "failed" | TranscriptPage["status"];
  /** The turns fetched so far, oldest first. */
  turns: TranscriptTurn[];
  /** Whether the turns reach back to the conversation's start. */
  atStart: boolean;
  /**
   * Whether the server couldn't be asked for the page before the turns, the last time it
   * was. The turns stay shown, and `loadEarlier` asks again.
   */
  earlierFailed: boolean;
  /**
   * Fetches the page before the turns and adds it above them, unless they reach the start or
   * it is already being fetched.
   */
  loadEarlier: () => void;
}

/** The turns fetched so far, the cursor for the page before them, and if it failed. */
interface Fetched {
  status: TranscriptPages["status"];
  turns: TranscriptTurn[];
  before: string | null;
  earlierFailed: boolean;
}

const LOADING: Fetched = {
  status: "loading",
  turns: [],
  before: null,
  earlierFailed: false,
};

/** What a page the server answered, or failed to, leaves to show. */
function shown(page: TranscriptPage | undefined): Fetched {
  if (page === undefined) return { ...LOADING, status: "failed" };
  return page.status === "ok"
    ? { ...LOADING, status: "ok", turns: page.turns, before: page.before }
    : { ...LOADING, status: page.status };
}

/**
 * The Transcript of the Session `sessionId`, as of when it opened: a snapshot, which
 * reopening refreshes. It fetches the latest page as it opens, and each page before on
 * `loadEarlier`, through the cursor the page after answered. `available` is the Session's
 * `hasTranscript` state: without it the Session needs a restart, which is answered without
 * asking the server. A new `timesOpened`, the Transcript opened again while it was still closing,
 * fetches it afresh, keeping what it shows until the new page replaces it, so it never shows
 * empty.
 */
export function useTranscriptPages(
  sessionId: string,
  available: boolean,
  timesOpened: number,
): TranscriptPages {
  // Without a transcript, the notice shows at once, not after a frame of loading.
  const [fetched, setFetched] = useState<Fetched>(
    available ? LOADING : { ...LOADING, status: "restart" },
  );
  // The cursor of the page before being fetched, so it is asked for once.
  const fetching = useRef<string | null>(null);
  // What was last fetched for. Fetching for it again, on opening again, keeps what it shows.
  const fetchedFor = useRef(`${available} ${sessionId}`);

  // biome-ignore lint/correctness/useExhaustiveDependencies: opening again fetches again
  useEffect(() => {
    fetching.current = null;
    if (!available) {
      setFetched({ ...LOADING, status: "restart" });
      return;
    }
    let current = true;
    if (fetchedFor.current !== `${available} ${sessionId}`) setFetched(LOADING);
    fetchedFor.current = `${available} ${sessionId}`;
    api.transcript(sessionId).then(
      (page) => {
        if (current) setFetched(shown(page));
      },
      () => {
        if (current) setFetched(shown(undefined));
      },
    );
    return () => {
      current = false;
    };
  }, [sessionId, available, timesOpened]);

  const before = fetched.status === "ok" ? fetched.before : null;
  const loadEarlier = useCallback(() => {
    if (before === null || fetching.current === before) return;
    fetching.current = before;
    const add = (page: TranscriptPage | undefined) => {
      if (fetching.current === before) fetching.current = null;
      // Unless the Transcript moved on meanwhile, to another Session or a reopen.
      setFetched((now) => {
        if (now.status !== "ok" || now.before !== before) return now;
        // The server wasn't reached: the turns stay, to ask again.
        if (page === undefined) return { ...now, earlierFailed: true };
        const earlier = shown(page);
        return earlier.status === "ok"
          ? { ...earlier, turns: [...earlier.turns, ...now.turns] }
          : earlier;
      });
    };
    api.transcript(sessionId, before).then(add, () => add(undefined));
  }, [sessionId, before]);

  return {
    status: fetched.status,
    turns: fetched.turns,
    atStart: fetched.before === null,
    earlierFailed: fetched.earlierFailed,
    loadEarlier,
  };
}
