import { XIcon } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import type { SessionState } from "../../../src/shared/state-protocol.ts";
import { loadHighlighter } from "../highlighting";
import { TERMINAL_BACKGROUND } from "../terminalLook";
import { type TranscriptPages, useTranscriptPages } from "../transcriptPages";
import { IconButton } from "./IconButton";
import { loadMarkdown } from "./LazyMarkdown";
import { PaneNotice } from "./Pane";
import { TranscriptItemView } from "./TranscriptItem";

/** What an open Transcript says instead of turns, by why it has none. */
const NOTICES: Record<Exclude<TranscriptPages["status"], "ok" | "loading">, string> = {
  restart: "Restart this Session to see its Transcript.",
  shell: "A shell has no Transcript.",
  unreadable: "This Transcript's file can't be read.",
  changed: "This Transcript changed; reopen it.",
  failed: "The Transcript couldn't be loaded. Reopen it to try again.",
};

/**
 * A Claude Session's Transcript, over its terminal: it fills the nearest positioned element
 * around it, which is exactly the terminal's area, and follows its size. The terminal stays
 * underneath, paused by the caller. It takes the keyboard as it opens, and Esc, its ✕ or the control
 * that opened it closes it (`onClose`), handing the keyboard back to the terminal.
 */
export function Transcript({
  session,
  onClose,
}: {
  session: SessionState;
  onClose: () => void;
}) {
  const root = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pages = useTranscriptPages(session.id, session.transcript);

  useEffect(() => {
    root.current?.focus();
  }, []);

  // Markdown and code highlighting arrive with the first Transcript opened, never with the
  // terminal.
  useEffect(() => {
    void loadMarkdown();
    void loadHighlighter();
  }, []);

  // Where the reader was just before earlier turns were added above, to keep them there.
  const place = useRef<{ top: number; height: number } | null>(null);
  // How many turns showed, so the first of them opens at the bottom, on the latest turns.
  const shownTurns = useRef(0);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && shownTurns.current === 0) element.scrollTop = element.scrollHeight;
    else if (element && place.current) {
      // Set outright, not added to, in case the browser kept the place itself.
      const { top, height } = place.current;
      element.scrollTop = top + element.scrollHeight - height;
    }
    place.current = null;
    shownTurns.current = pages.turns.length;
  }, [pages.turns]);

  // Scrolling to within a screen of the top loads the turns before, until the first turn.
  // Observing again after each page checks again, in case the page added didn't fill it.
  const sentinel = useRef<HTMLDivElement>(null);
  const { loadEarlier } = pages;
  useEffect(() => {
    const element = scroller.current;
    if (!element || !sentinel.current) return;
    const keepPlace = () => {
      place.current = { top: element.scrollTop, height: element.scrollHeight };
    };
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadEarlier(keepPlace);
      },
      { root: element, rootMargin: "100% 0px 0px 0px" },
    );
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [loadEarlier]);

  let body: ReactNode;
  if (pages.status === "loading") body = null;
  else if (pages.status !== "ok") body = <PaneNotice>{NOTICES[pages.status]}</PaneNotice>;
  else if (pages.turns.length === 0) body = <PaneNotice>No messages yet.</PaneNotice>;
  else {
    body = (
      <div className="flex flex-col gap-4 px-4 py-3 pr-12">
        {!pages.atStart && <div ref={sentinel} className="h-px shrink-0" />}
        {pages.turns.map((turn, index) => (
          // Keyed by place from the end, which earlier turns added above don't change.
          // biome-ignore lint/suspicious/noArrayIndexKey: turns have no id
          <div key={pages.turns.length - index} className="flex flex-col gap-2">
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
    <section
      ref={root}
      aria-label={`Transcript ${session.name}`}
      tabIndex={-1}
      className="absolute inset-0 z-10 flex flex-col text-sm outline-none"
      style={{ backgroundColor: TERMINAL_BACKGROUND }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <IconButton
        label="Close Transcript"
        className="absolute top-2 right-3 z-10 bg-background/80"
        onClick={onClose}
      >
        <XIcon />
      </IconButton>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        {body}
      </div>
    </section>
  );
}
