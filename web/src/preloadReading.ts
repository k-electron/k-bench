import { loadMarkdown } from "./components/LazyMarkdown";
import { loadHighlighter } from "./highlighting";

/** How long to wait instead in a browser that can't say when it is idle, such as Safari. */
const IDLE_FALLBACK_MS = 2000;

let scheduled = false;

/**
 * Starts Markdown and the code highlighter loading once the browser is next idle, once per
 * page: a Pane calls it when it shows a Claude Session's terminal, so they are usually ready
 * before the first Transcript opens and its text doesn't reflow as they arrive. Waiting for
 * idle keeps them from holding up the terminal opening and attaching. A Transcript that opens
 * first still loads them itself.
 */
export function preloadReadingWhenIdle(): void {
  if (scheduled) return;
  scheduled = true;
  const load = () => {
    void loadMarkdown();
    void loadHighlighter();
  };
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(load);
  else setTimeout(load, IDLE_FALLBACK_MS);
}
