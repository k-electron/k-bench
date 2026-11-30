import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { openLink } from "../links";
import { renderMarkdown } from "../transcriptMarkdown";
import { CodeBlock } from "./CodeBlock";

/**
 * Markdown text in a Transcript. A plain click or tap on a Link opens it in a new browser
 * tab, as a Session's Links do, with no handle back to k-bench. Each code block, however
 * deep in a list or quote, is a `CodeBlock`, drawn into the place the HTML keeps for it.
 */
export function Markdown({ text, className }: { text: string; className?: string }) {
  const { html, code } = useMemo(() => renderMarkdown(text), [text]);
  const rendered = useRef<HTMLDivElement>(null);
  // The places the HTML keeps for its code blocks, found before it is painted.
  const [places, setPlaces] = useState<Element[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: new HTML has new places
  useLayoutEffect(() => {
    setPlaces([...(rendered.current?.querySelectorAll("[data-code-block]") ?? [])]);
  }, [html]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the clicks are its Links', which are focusable themselves
    // biome-ignore lint/a11y/useKeyWithClickEvents: a focused Link's Enter fires this click too
    <div
      className={cn("transcript-markdown break-words", className)}
      onClick={(event) => {
        // A Link a code block draws opens itself.
        if (event.defaultPrevented) return;
        const link = (event.target as Element).closest("a[href]");
        if (!link) return;
        event.preventDefault();
        // The address as written, not `link.href`: that would resolve a relative one
        // against k-bench's own address.
        openLink(link.getAttribute("href") ?? "");
      }}
    >
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: sanitised by DOMPurify in renderMarkdown */}
      <div ref={rendered} dangerouslySetInnerHTML={{ __html: html }} />
      {places.map((place) => {
        const at = Number(place.getAttribute("data-code-block"));
        const block = code[at];
        return (
          block &&
          createPortal(
            <CodeBlock code={block.code} language={block.language} />,
            place,
            at,
          )
        );
      })}
    </div>
  );
}
