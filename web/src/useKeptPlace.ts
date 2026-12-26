import { type RefObject, useCallback, useEffect, useRef, useState } from "react";

/**
 * Where the reader is: on the latest turn, as a Chat opens, or at `anchor`, a block drawn
 * `at` pixels down the turns.
 */
type Place = { latest: true } | { latest: false; anchor: Element; at: number };

/** How long after the reader's press what it opened has grown the turns. */
const PRESS_SETTLES_MS = 300;

/** How far down `scroller`'s content `element` is drawn. */
function offsetIn(scroller: HTMLElement, element: Element): number {
  return (
    element.getBoundingClientRect().top -
    scroller.getBoundingClientRect().top +
    scroller.scrollTop
  );
}

/** Whether `scroller` shows the end of its content. */
function atBottom(scroller: HTMLElement): boolean {
  return scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 2;
}

/** The reader's place in `scroller`: the first block of a turn still in view at its top. */
function placeIn(scroller: HTMLElement): Place {
  const top = scroller.getBoundingClientRect().top;
  const inView = (element: Element) => element.getBoundingClientRect().bottom > top;
  const turn = [...scroller.querySelectorAll("[data-turn]")].find(inView);
  const anchor = turn && ([...turn.children].find(inView) ?? turn);
  return anchor
    ? { latest: false, anchor, at: offsetIn(scroller, anchor) }
    : { latest: true };
}

/**
 * Scrolls by as much as the block being read moved, so a scroll the reader is making still
 * counts. Does nothing at the latest turn, or once that block is gone.
 */
function followAnchor(scroller: HTMLElement, place: Place): void {
  if (place.latest || !place.anchor.isConnected) return;
  const at = offsetIn(scroller, place.anchor);
  scroller.scrollTop += at - place.at;
  place.at = at;
}

/**
 * Keeps the reader's place in a Chat's `scroller` as its turns change height (new ones
 * arrive, Markdown and highlighting are drawn late, folds open, the Pane is resized) and as
 * earlier turns are added above: on the latest turn while they are there, else on the block
 * they are reading. It isn't left to the browser's scroll anchoring, which WebKit, and so
 * every iPhone browser, may not have, nor to shadcn's `MessageScroller`, which relies on it
 * and, at the latest turn, scrolls what the reader just opened out of view.
 */
export function useKeptPlace(scroller: RefObject<HTMLElement | null>) {
  const place = useRef<Place>({ latest: true });
  // Where keeping the place last scrolled to. Its own scrolls are reported a frame later,
  // when the turns may have moved again, so they never note a place.
  const scrolledTo = useRef<number | null>(null);
  const [atLatest, setAtLatest] = useState(true);

  const settle = useCallback((next: Place) => {
    place.current = next;
    setAtLatest(next.latest);
  }, []);

  /** Scrolls to where the reader is, now that the turns may have moved. */
  const keep = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    const now = place.current;
    if (now.latest) {
      element.scrollTop = element.scrollHeight;
    } else if (!now.anchor.isConnected) {
      settle(placeIn(element));
    } else followAnchor(element, now);
    scrolledTo.current = element.scrollTop;
  }, [scroller, settle]);

  /**
   * Notes where the reader is now. The turns may have moved since the place was last kept,
   * as when the Pane is resized while they scroll, so that is made up for first.
   */
  const note = useCallback(
    (element: HTMLElement) => {
      followAnchor(element, place.current);
      settle(atBottom(element) ? { latest: true } : placeIn(element));
    },
    [settle],
  );

  /** Takes the reader to the latest turn, and stays there. */
  const toLatest = useCallback(() => {
    settle({ latest: true });
    keep();
  }, [settle, keep]);

  const settling = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(settling.current), []);
  /**
   * The reader pressed something: what it opens stays put rather than scrolling away, so
   * the latest turn is let go of, unless it is still in view once that has opened.
   */
  const onPress = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    place.current = placeIn(element);
    clearTimeout(settling.current);
    settling.current = setTimeout(() => note(element), PRESS_SETTLES_MS);
  }, [scroller, note]);

  /** The scroller scrolled; true when the reader did it. */
  const onScroll = useCallback((): boolean => {
    const element = scroller.current;
    if (!element) return false;
    const { current: own } = scrolledTo;
    if (own !== null && Math.abs(element.scrollTop - own) < 1) return false;
    scrolledTo.current = null;
    note(element);
    return true;
  }, [scroller, note]);

  return { atLatest, keep, toLatest, onPress, onScroll };
}
