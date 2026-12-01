import { useEffect, useState } from "react";
import type { ThemedToken } from "shiki/core";

/**
 * Code highlighting for a Transcript, kept out of the page's first load: `shikiHighlighter.ts`,
 * and shiki with it, is fetched by `loadHighlighter`, at idle once a Claude Session is shown,
 * or as a Transcript opens or a code block asks if that comes first.
 */

let highlighter: Promise<typeof import("./shikiHighlighter")> | undefined;

/** Starts the highlighter loading, once; called at idle and as a Transcript opens. */
export function loadHighlighter(): Promise<typeof import("./shikiHighlighter")> {
  highlighter ??= import("./shikiHighlighter").then((module) => {
    module.warmUp();
    return module;
  });
  return highlighter;
}

/**
 * `code` as lines of coloured tokens once the highlighter has them, else undefined: while it
 * loads, and for good when there's no `language` or k-bench doesn't highlight it.
 */
export function useHighlighted(
  code: string,
  language: string | undefined,
): ThemedToken[][] | undefined {
  const [highlighted, setHighlighted] = useState<{
    code: string;
    language: string;
    lines: ThemedToken[][] | undefined;
  }>();

  useEffect(() => {
    if (!language) return;
    let current = true;
    loadHighlighter()
      .then((module) => module.highlight(code, language))
      .then(
        (lines) => {
          if (current) setHighlighted({ code, language, lines });
        },
        // A grammar that won't load leaves the code plain.
        () => {},
      );
    return () => {
      current = false;
    };
  }, [code, language]);

  return highlighted?.code === code && highlighted.language === language
    ? highlighted.lines
    : undefined;
}
