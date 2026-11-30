import { useEffect, useSyncExternalStore } from "react";

/*
 * Which Transcripts are open on this page. Each place a terminal shows, a desktop Pane or the
 * Phone layout's one Session, holds its own, so both Panes' open and close independently. A
 * Transcript belongs to the Session it was opened for, and is never remembered once closed.
 */

/** Where a Transcript opens: over a Pane's terminal, or the Phone layout's. */
export type TranscriptSlot = "left" | "right" | "phone";

/** The Session each slot's open Transcript is for, or null when it has none open. */
const openFor: Record<TranscriptSlot, string | null> = {
  left: null,
  right: null,
  phone: null,
};
const listeners = new Set<() => void>();

function setOpenFor(slot: TranscriptSlot, sessionId: string | null): void {
  if (openFor[slot] === sessionId) return;
  openFor[slot] = sessionId;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Whether `slot`, which shows the Session `sessionId` (undefined for none), has that
 * Session's Transcript open. Once the slot shows another Session, its Transcript closes, so
 * coming back to the Session finds its terminal.
 */
export function useTranscriptOpen(
  slot: TranscriptSlot,
  sessionId: string | undefined,
): boolean {
  const open = useSyncExternalStore(subscribe, () => openFor[slot]);
  useEffect(() => {
    if (openFor[slot] !== null && openFor[slot] !== sessionId) setOpenFor(slot, null);
  }, [slot, sessionId]);
  return open !== null && open === sessionId;
}

/** Opens `slot`'s Transcript for `sessionId`, or closes it when it is already open. */
export function toggleTranscript(slot: TranscriptSlot, sessionId: string): void {
  setOpenFor(slot, openFor[slot] === sessionId ? null : sessionId);
}

export function closeTranscript(slot: TranscriptSlot): void {
  setOpenFor(slot, null);
}
