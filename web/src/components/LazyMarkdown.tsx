import { lazy, Suspense } from "react";
import { cn } from "@/lib/utils";

/**
 * `Markdown`, kept out of the page's first load with markdown-it and DOMPurify: it is fetched
 * by `loadMarkdown` (when: `preloadReading.ts`), and until it arrives the text shows as it was
 * written.
 */

let markdown: Promise<typeof import("./Markdown")> | undefined;

/** Starts `Markdown` loading, once. */
export function loadMarkdown(): Promise<typeof import("./Markdown")> {
  markdown ??= import("./Markdown");
  return markdown;
}

const Loaded = lazy(() =>
  loadMarkdown().then((module) => ({ default: module.Markdown })),
);

/** Markdown text in a Transcript, as `Markdown` draws it. */
export function LazyMarkdown({ text, className }: { text: string; className?: string }) {
  return (
    <Suspense
      fallback={
        <div className={cn("whitespace-pre-wrap break-words", className)}>{text}</div>
      }
    >
      <Loaded text={text} className={className} />
    </Suspense>
  );
}
