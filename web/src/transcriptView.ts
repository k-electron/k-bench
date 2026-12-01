import { useEffect, useSyncExternalStore } from "react";

/*
 * Which Transcripts are open on this page. Each place a terminal shows, a desktop Pane or the
 * Phone layout's one Session, holds its own, so both Panes' open and close independently. A
 * Transcript belongs to the Session it was opened for, and is never remembered once closed.
 *
 * The owner's own close (the ✕, Esc, the dimmed strip, or the toggle that opened it) lets the
 * Transcript slide away: it is closed at once, so its toggle, the keyboard and the terminal
 * underneath act on that straight away, but it is still drawn, closing, until its animation
 * has ended. Any other close, the slot showing another Session or none, takes it away at once,
 * so it never slides away over a different Session.
 */

/** Where a Transcript opens: over a Pane's terminal, or the Phone layout's. */
export type TranscriptSlot = "left" | "right" | "phone";

/**
 * A slot's Transcript: the Session it is open for, the Session whose Transcript is still drawn
 * closing after the owner closed it, and how many times it has opened. Replaced whole on any
 * change, so it serves as the store's snapshot.
 */
interface SlotState {
  open: string | null;
  closing: string | null;
  timesOpened: number;
}

/**
 * The longest a closing Transcript stays drawn. It normally goes as its close animation
 * (180 ms, in `Transcript.tsx`) ends, with `finishTranscriptClose`; this is for an animation
 * that never runs or ends, such as in a browser tab that isn't being drawn.
 */
const CLOSING_MS = 400;

const slots: Record<TranscriptSlot, SlotState> = {
  left: { open: null, closing: null, timesOpened: 0 },
  right: { open: null, closing: null, timesOpened: 0 },
  phone: { open: null, closing: null, timesOpened: 0 },
};
/** Each slot's pending end to its closing Transcript. */
const closingTimers: Partial<Record<TranscriptSlot, ReturnType<typeof setTimeout>>> = {};
const listeners = new Set<() => void>();

function setSlot(slot: TranscriptSlot, change: Partial<SlotState>): void {
  const now = slots[slot];
  const next = { ...now, ...change };
  if (
    now.open === next.open &&
    now.closing === next.closing &&
    now.timesOpened === next.timesOpened
  ) {
    return;
  }
  clearTimeout(closingTimers[slot]);
  delete closingTimers[slot];
  if (next.closing !== null) {
    closingTimers[slot] = setTimeout(() => finishTranscriptClose(slot), CLOSING_MS);
  }
  slots[slot] = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * A slot's Transcript, for the Session the slot shows: `open` while it is open, `drawn` while
 * it is open or still closing, and `timesOpened`, which changes each time it opens, even again
 * while it is still closing.
 */
export interface SlotTranscript {
  open: boolean;
  drawn: boolean;
  timesOpened: number;
}

/**
 * `slot`'s Transcript, for the Session `sessionId` it shows (undefined for none). Once the
 * slot shows another Session, or none, or stops being drawn with its layout, its Transcript
 * closes at once, so coming back finds the terminal.
 */
export function useTranscript(
  slot: TranscriptSlot,
  sessionId: string | undefined,
): SlotTranscript {
  const state = useSyncExternalStore(subscribe, () => slots[slot]);
  useEffect(() => {
    const now = slots[slot];
    if (
      (now.open !== null && now.open !== sessionId) ||
      (now.closing !== null && now.closing !== sessionId)
    ) {
      setSlot(slot, { open: null, closing: null });
    }
  }, [slot, sessionId]);
  // As the slot stops being drawn, with its layout. Under StrictMode this also runs as the
  // slot is first drawn, when it has no Transcript yet.
  useEffect(() => () => setSlot(slot, { open: null, closing: null }), [slot]);
  const open = sessionId !== undefined && state.open === sessionId;
  const drawn = open || (sessionId !== undefined && state.closing === sessionId);
  return { open, drawn, timesOpened: state.timesOpened };
}

/**
 * Opens `slot`'s Transcript for `sessionId`, or closes it, as the owner's close, when it is
 * already open. Opening it while it is still closing turns it back.
 */
export function toggleTranscript(slot: TranscriptSlot, sessionId: string): void {
  if (slots[slot].open === sessionId) closeTranscript(slot);
  else
    setSlot(slot, {
      open: sessionId,
      closing: null,
      timesOpened: slots[slot].timesOpened + 1,
    });
}

/** The owner's close of `slot`'s open Transcript, which it lets slide away. */
export function closeTranscript(slot: TranscriptSlot): void {
  const { open } = slots[slot];
  if (open !== null) setSlot(slot, { open: null, closing: open });
}

/** Stops drawing `slot`'s closing Transcript, once its close animation has ended. */
export function finishTranscriptClose(slot: TranscriptSlot): void {
  if (slots[slot].closing !== null) setSlot(slot, { closing: null });
}
