import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { openLink } from "../links";
import { renderMarkdown } from "../transcriptMarkdown";
import { CodeBlock } from "./CodeBlock";

/**
 * Markdown text in a Transcript. A plain click or tap on a Link opens it in a new browser
 * tab, as a Session's Links do, with no handle back to k-bench.
 */
export function Markdown({ text, className }: { text: string; className?: string }) {
  const parts = useMemo(() => renderMarkdown(text), [text]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the clicks are its Links', which are focusable themselves
    // biome-ignore lint/a11y/useKeyWithClickEvents: a focused Link's Enter fires this click too
    <div
      className={cn("transcript-markdown flex flex-col gap-2 break-words", className)}
      onClick={(event) => {
        const link = (event.target as Element).closest("a[href]");
        if (!link) return;
        event.preventDefault();
        // The address as written, not `link.href`: that would resolve a relative one
        // against k-bench's own address.
        openLink(link.getAttribute("href") ?? "");
      }}
    >
      {parts.map((part, at) =>
        part.kind === "code" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: a part's place is its identity in a snapshot
          <CodeBlock key={at} code={part.code} language={part.language} />
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: a part's place is its identity in a snapshot
          // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitised by DOMPurify in renderMarkdown
          <div key={at} dangerouslySetInnerHTML={{ __html: part.html }} />
        ),
      )}
    </div>
  );
}
