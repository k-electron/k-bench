import { useHighlighted } from "../highlighting";
import { TERMINAL_FONT_FAMILY } from "../terminalLook";
import { CopyButton } from "./CopyButton";

/**
 * Code or a program's output in a Transcript, in the terminal's font with its line breaks
 * kept, scrolling sideways rather than wrapping, with a button that copies it. `language`
 * names the code's language, when known: code in a language k-bench knows is highlighted
 * once the highlighter has loaded, and plain until then.
 */
export function CodeBlock({ code, language }: { code: string; language?: string }) {
  const lines = useHighlighted(code, language);
  return (
    <div className="relative">
      <pre
        className="overflow-x-auto rounded-md bg-muted/40 p-2 pr-9 text-xs leading-relaxed"
        style={{ fontFamily: TERMINAL_FONT_FAMILY }}
      >
        <code>
          {lines
            ? lines.map((tokens, row) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a highlighted line has no id
                <span key={row}>
                  {row > 0 && "\n"}
                  {tokens.map((token, at) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: nor does a token
                    <span key={at} style={{ color: token.color }}>
                      {token.content}
                    </span>
                  ))}
                </span>
              ))
            : code}
        </code>
      </pre>
      <CopyButton text={code} label="Copy code" className="absolute top-1 right-1" />
    </div>
  );
}
