import { XIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import type { SessionState } from "../../../src/shared/state-protocol.ts";
import { loadHighlighter } from "../highlighting";
import { TERMINAL_BACKGROUND } from "../terminalLook";
import { type TranscriptPages, useTranscriptPages } from "../transcriptPages";
import { IconButton } from "./IconButton";
import { loadMarkdown } from "./LazyMarkdown";
import { PaneNotice } from "./Pane";
import { TranscriptItemView } from "./TranscriptItem";
import { Spinner } from "./ui/spinner";

/** What an open Transcript says instead of turns, by why it has none. */
const NOTICES: Record<Exclude<TranscriptPages["status"], "ok" | "loading">, string> = {
  restart: "Restart this Session to see its Transcript.",
  shell: "A shell has no Transcript.",
  unreadable: "This Transcript's file can't be read.",
  changed: "This Transcript changed; reopen it.",
  failed: "The Transcript couldn't be loaded. Reopen it to try again.",
};

/**
 * Where the reader is: on the latest turn, as a Transcript opens, or at `anchor`, an item
 * drawn `at` pixels down the turns.
 */
type Place = { stuck: true } | { stuck: false; anchor: Element; at: number };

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

/** The reader's place in `scroller`: the first item of a turn still in view at its top. */
function placeIn(scroller: HTMLElement): Place {
  const top = scroller.getBoundingClientRect().top;
  const inView = (element: Element) => element.getBoundingClientRect().bottom > top;
  const turn = [...scroller.querySelectorAll("[data-turn]")].find(inView);
  const anchor = turn && ([...turn.children].find(inView) ?? turn);
  return anchor
    ? { stuck: false, anchor, at: offsetIn(scroller, anchor) }
    : { stuck: true };
}

/**
 * A Claude Session's Transcript, over its terminal: it fills the nearest positioned element
 * around it, which is exactly the terminal's area, and follows its size. Its text is on a
 * sheet laid 32 px below the top of that area, over a scrim, so a dimmed strip of the
 * terminal stays in view above it. The scrim shows from the owner's press, and the sheet only
 * once it has turns or a notice to show, so it never shows empty: a load that takes a moment
 * shows a loading status on the scrim instead. Hand-built: shadcn's Sheet is a modal over the
 * whole page, and this covers only its Pane, leaving the other Pane in use. The terminal stays
 * underneath, paused by the caller, so the strip shows its screen frozen. It takes the
 * keyboard as it opens, and Esc, its ✕, the strip or the control that opened it closes it
 * (`onClose`), handing the keyboard back to the terminal.
 *
 * The scrim fades in from the press and the sheet slides up once it has something to show;
 * `closing`, after the owner closed it, the sheet slides back down and the scrim fades out,
 * and nothing in it can be pressed or focused. Both are transitions, so toggling it again
 * mid-way turns them back from where they are. With reduced motion on, the sheet fades too.
 * Opened again while still closing (a new `opening`), it is fresh, as any open is: fetched
 * again, folded, on the latest turn.
 */
export function Transcript({
  session,
  opening = 0,
  closing = false,
  onClose,
  onClosed,
}: {
  session: SessionState;
  /** Which opening of its slot's Transcript this is; it changes as it opens again. */
  opening?: number;
  /** Whether the owner has closed it, and it is only still drawn while it slides away. */
  closing?: boolean;
  onClose: () => void;
  /** Called once, closing, it has slid away and can stop being drawn. */
  onClosed?: () => void;
}) {
  const root = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pages = useTranscriptPages(session.id, session.hasTranscript, opening);

  // As it opens, and as it opens again while still closing.
  useEffect(() => {
    if (!closing) root.current?.focus();
  }, [closing]);

  // Markdown and code highlighting are usually already loading, started at idle once a Claude
  // Session's terminal is shown (preloadReading.ts). A Transcript opened before then starts them
  // itself; neither ever holds up the terminal.
  useEffect(() => {
    void loadMarkdown();
    void loadHighlighter();
  }, []);

  // The reader's place, kept as the turns change height after they are drawn (Markdown and
  // highlighting arrive late, folds open, the Pane is resized) and as earlier turns are added
  // above. Kept here, not left to the browser's scroll anchoring, which WebKit, and so every
  // iPhone browser, may not have.
  const place = useRef<Place>({ stuck: true });
  // Opened again, it goes back to the latest turn, as its turns are fetched afresh.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new opening is what resets it
  useEffect(() => {
    place.current = { stuck: true };
  }, [opening]);
  // Where keeping the place last scrolled to. Its own scrolls are reported a frame later,
  // when the turns may have moved again, so they never note a place.
  const scrolledTo = useRef<number | null>(null);
  const keepPlace = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    const now = place.current;
    if (now.stuck) {
      element.scrollTop = element.scrollHeight;
    } else if (!now.anchor.isConnected) {
      place.current = placeIn(element);
    } else {
      // Moved by as much as the anchor moved, so a scroll the reader is making still counts.
      const at = offsetIn(element, now.anchor);
      element.scrollTop += at - now.at;
      now.at = at;
    }
    scrolledTo.current = element.scrollTop;
  }, []);
  const notePlace = () => {
    if (scroller.current) place.current = placeIn(scroller.current);
  };

  // After the turns before failed to load, any move up asks again: a scroll up, or a wheel
  // or a drag up at the top, where nothing scrolls.
  const { loadEarlier, earlierFailed } = pages;
  const movedUp = () => {
    if (earlierFailed) loadEarlier();
  };
  const lastTop = useRef(0);
  const touchY = useRef<number | null>(null);

  const onScroll = () => {
    const element = scroller.current;
    if (!element) return;
    if (
      scrolledTo.current !== null &&
      Math.abs(element.scrollTop - scrolledTo.current) < 1
    ) {
      return;
    }
    if (element.scrollTop < lastTop.current) movedUp();
    lastTop.current = element.scrollTop;
    // At the latest turn, it stays there; anywhere else, the reader's place is where it went.
    if (!(place.current.stuck && atBottom(element))) notePlace();
  };

  useLayoutEffect(() => {
    if (pages.turns.length > 0) keepPlace();
  }, [pages.turns, keepPlace]);

  const hasTurns = pages.status === "ok" && pages.turns.length > 0;
  useEffect(() => {
    const element = scroller.current;
    const turns = element?.firstElementChild;
    if (!element || !turns || !hasTurns) return;
    const observer = new ResizeObserver(keepPlace);
    observer.observe(element);
    observer.observe(turns);
    return () => observer.disconnect();
  }, [hasTurns, keepPlace]);

  // Scrolling to within a screen of the top loads the turns before, until the first turn.
  // Observing again after each page checks again, in case the page added didn't fill it.
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = scroller.current;
    if (!element || !sentinel.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadEarlier();
      },
      { root: element, rootMargin: "100% 0px 0px 0px" },
    );
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [loadEarlier]);

  // Its close is quicker than its open, and eases in where the open eases out.
  const transition = closing ? "duration-180 ease-in" : "duration-220 ease-out";

  // The sheet shows once it has something to show: the first page of turns, or a notice.
  const sheetShown = pages.status !== "loading";

  let body: ReactNode;
  if (pages.status === "loading") body = null;
  else if (pages.status !== "ok") body = <PaneNotice>{NOTICES[pages.status]}</PaneNotice>;
  else if (pages.turns.length === 0) body = <PaneNotice>No messages yet.</PaneNotice>;
  else {
    body = (
      <div className="flex flex-col gap-4 px-4 pt-1 pb-3">
        {earlierFailed && (
          <p role="status" className="text-center text-xs text-muted-foreground">
            Earlier turns couldn't be loaded. Scroll up to try again.
          </p>
        )}
        {!pages.atStart && <div ref={sentinel} className="h-px shrink-0" />}
        {pages.turns.map((turn, index) => (
          // Keyed by place from the end, which earlier turns added above don't change, and
          // by opening, so a Transcript opened again starts folded.
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: turns have no id
            key={`${opening} ${pages.turns.length - index}`}
            data-turn
            className="flex flex-col gap-2"
          >
            {turn.items.map((item, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: items have no id of their own
              <TranscriptItemView key={at} item={item} />
            ))}
          </div>
        ))}
      </div>
    );
  }

  return (
    <>
      {/* The scrim dims the terminal's frozen screen, and the strip of it above the sheet
          closes the Transcript. Pointers only: the ✕ and Esc are the accessible close. It is
          outside the region, so while it fades out, closing, it still takes a press and does
          nothing with it: the press never reaches the terminal. It never takes the keyboard
          either, which stays where it is. */}
      <div
        aria-hidden
        className={cn(
          "absolute inset-0 z-10 bg-black/50 transition-opacity starting:opacity-0",
          closing && "opacity-0",
          transition,
        )}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (!closing) onClose();
        }}
        // It fades out alongside the sheet, so its end is the close's.
        onTransitionEnd={(event) => {
          if (closing && event.target === event.currentTarget) onClosed?.();
        }}
      />
      <section
        ref={root}
        aria-label={`Transcript ${session.name}`}
        tabIndex={-1}
        // Closing, nothing in it can be pressed or focused.
        inert={closing}
        // Clipped, so the sheet slid below its area isn't drawn over what is below it. Only
        // the sheet takes a press; around it, the scrim underneath does.
        className="pointer-events-none absolute inset-0 z-10 flex flex-col overflow-hidden text-sm outline-none"
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
      >
        {!sheetShown && !closing && (
          // In the region from the press, so something always names what is happening, but
          // drawn only once the load has taken a moment, so a quick one doesn't flash it.
          <div className="pointer-events-none absolute inset-0 flex animate-in items-center justify-center fade-in-0 fill-mode-both delay-150">
            <Spinner
              aria-label="Loading Transcript"
              className="size-6 text-muted-foreground"
            />
          </div>
        )}
        <div
          // Laid out but not drawn until it has something to show; the press still focused the
          // region, so Esc closes it meanwhile. Until then, and once closing, it waits below its
          // area (or, with reduced motion, transparent), so showing it slides it up.
          className={cn(
            "pointer-events-auto relative mt-8 flex min-h-0 flex-1 flex-col overflow-hidden rounded-t-xl shadow-[0_-4px_24px_rgb(0_0_0/0.6)] transition-[translate,opacity]",
            !sheetShown && "invisible",
            sheetShown && !closing
              ? "starting:translate-y-full motion-reduce:starting:translate-y-0 motion-reduce:starting:opacity-0"
              : "translate-y-full motion-reduce:translate-y-0 motion-reduce:opacity-0",
            transition,
          )}
          style={{ backgroundColor: TERMINAL_BACKGROUND }}
        >
          <div className="flex h-9 shrink-0 items-center justify-end px-2">
            <IconButton label="Close Transcript" onClick={onClose}>
              <XIcon />
            </IconButton>
          </div>
          {/* Anything the reader does in it lets go of the latest turn, so what it opens stays put. */}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: it only notes the reader's place; the controls inside are their own */}
          <div
            ref={scroller}
            className="min-h-0 flex-1 overflow-y-auto [overflow-anchor:none] [scrollbar-color:oklch(1_0_0/20%)_transparent] [scrollbar-width:thin]"
            onScroll={onScroll}
            onPointerDown={notePlace}
            onWheel={(event) => {
              notePlace();
              if (event.deltaY < 0) movedUp();
            }}
            onKeyDown={notePlace}
            onTouchStart={(event) => {
              touchY.current = event.touches[0]?.clientY ?? null;
            }}
            onTouchMove={(event) => {
              const y = event.touches[0]?.clientY;
              if (touchY.current !== null && y !== undefined && y > touchY.current + 8)
                movedUp();
            }}
          >
            {body}
          </div>
        </div>
      </section>
    </>
  );
}
