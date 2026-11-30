import { useEffect, useState } from "react";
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
}

const LOADING: TranscriptPages = { status: "loading", turns: [], atStart: false };

/**
 * The Transcript of the Session `sessionId`, fetched once as it opens: a snapshot, which
 * reopening refreshes. `available` is the Session's `transcript` state: without it the
 * Session needs a restart, which is answered without asking the server.
 */
export function useTranscriptPages(
  sessionId: string,
  available: boolean,
): TranscriptPages {
  const [pages, setPages] = useState<TranscriptPages>(LOADING);
  useEffect(() => {
    if (!available) {
      setPages({ status: "restart", turns: [], atStart: true });
      return;
    }
    let current = true;
    setPages(LOADING);
    api.transcript(sessionId).then(
      (page) => {
        if (!current) return;
        setPages(
          page.status === "ok"
            ? { status: "ok", turns: page.turns, atStart: page.before === null }
            : { status: page.status, turns: [], atStart: true },
        );
      },
      () => {
        if (current) setPages({ status: "failed", turns: [], atStart: true });
      },
    );
    return () => {
      current = false;
    };
  }, [sessionId, available]);
  return pages;
}
