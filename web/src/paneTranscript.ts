import { useEffect, useState } from "react";

/*
 * One Pane's Transcript. It belongs to the Session it was opened for and is never remembered
 * once closed.
 *
 * The owner's own close (the ✕, Esc, the dimmed strip, or the toggle that opened it) lets the
 * Transcript slide away: it is closed at once, so its toggle, the keyboard and the terminal
 * underneath act on that straight away, but it is still drawn, closing, until its animation
 * has ended. Any other close, the Pane showing another Session or none, takes it away at once,
 * so it never slides away over a different Session.
 */

/**
 * The Session it is open for, the Session whose Transcript is still drawn closing after the
 * owner closed it, and how many times it has opened.
 */
interface TranscriptState {
  open: string | null;
  closing: string | null;
  timesOpened: number;
}

const NONE: TranscriptState = { open: null, closing: null, timesOpened: 0 };

/**
 * The longest a closing Transcript stays drawn. It normally goes as its close animation
 * (180 ms, in `Transcript.tsx`) ends, with `finishClose`; this is for an animation that never
 * runs or ends, such as in a browser tab that isn't being drawn.
 */
const CLOSING_MS = 400;

const finished = (now: TranscriptState): TranscriptState =>
  now.closing === null ? now : { ...now, closing: null };

/** A Pane's Transcript, for the Session the Pane shows. */
export interface PaneTranscript {
  /** It is open: its toggle is on, and it has the keyboard from the terminal under it. */
  open: boolean;
  /** It is open or still sliding away, so it is still drawn. */
  drawn: boolean;
  /** Changes each time it opens, even again while it is still closing. */
  timesOpened: number;
  /** Opens it, or closes it as the owner's close when it is open. */
  toggle(): void;
  /** The owner's close, which lets it slide away. */
  close(): void;
  /** Stops drawing it, once its close animation has ended. */
  finishClose(): void;
}

/**
 * A Pane's Transcript, for the Session `sessionId` it shows (undefined for none). Once the
 * Pane shows another Session or none, which includes being shut to its Rail or not drawn in
 * this layout, its Transcript closes at once, so coming back finds the terminal.
 */
export function usePaneTranscript(sessionId: string | undefined): PaneTranscript {
  const [state, setState] = useState(NONE);

  useEffect(() => {
    setState((now) =>
      (now.open !== null && now.open !== sessionId) ||
      (now.closing !== null && now.closing !== sessionId)
        ? { ...now, open: null, closing: null }
        : now,
    );
  }, [sessionId]);

  const { closing, timesOpened } = state;
  // The close animation's own end normally stops the drawing; this covers one that never ends.
  // biome-ignore lint/correctness/useExhaustiveDependencies: opening again restarts the timer
  useEffect(() => {
    if (closing === null) return;
    const timer = setTimeout(() => setState(finished), CLOSING_MS);
    return () => clearTimeout(timer);
  }, [closing, timesOpened]);

  const open = sessionId !== undefined && state.open === sessionId;
  const drawn = open || (sessionId !== undefined && state.closing === sessionId);
  return {
    open,
    drawn,
    timesOpened,
    toggle: () => {
      if (sessionId === undefined) return;
      setState((now) =>
        now.open === sessionId
          ? { ...now, open: null, closing: sessionId }
          : { open: sessionId, closing: null, timesOpened: now.timesOpened + 1 },
      );
    },
    close: () =>
      setState((now) =>
        now.open === null ? now : { ...now, open: null, closing: now.open },
      ),
    finishClose: () => setState(finished),
  };
}
