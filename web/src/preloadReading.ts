import { loadMarkdown } from "./components/LazyMarkdown";
import { loadHighlighter } from "./highlighting";

/** How long to wait instead in a browser that can't say when it is idle, such as Safari. */
const IDLE_FALLBACK_MS = 2000;

let scheduled = false;

/** Starts Markdown and the code highlighter loading, once each. */
export function loadReading(): void {
  void loadMarkdown();
  void loadHighlighter();
}

/**
 * Starts `loadReading` once the browser is next idle, once per page. A Pane calls it when it
 * shows a Claude Session's terminal, and a Transcript that opens first calls `loadReading`
 * itself. Why: [Layout](../../docs/internals/layout.md), under `transcriptMarkdown.ts`.
 */
export function preloadReadingWhenIdle(): void {
  if (scheduled) return;
  scheduled = true;
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(loadReading);
  } else setTimeout(loadReading, IDLE_FALLBACK_MS);
}
