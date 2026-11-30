import { useHighlighted } from "../highlighting";
import { TERMINAL_FONT_FAMILY } from "../terminalLook";
import { CopyButton } from "./CopyButton";
import { LinkedText } from "./LinkedText";

/**
 * Code or a program's output in a Transcript, in the terminal's font with its line breaks
 * kept, scrolling sideways rather than wrapping, its web addresses Links, with a button that
 * copies it. `language` names the code's language, when known: code in a language k-bench
 * knows is highlighted once the highlighter has loaded, and plain until then.
 *
 * Hand-built: shadcn/ui has no code block, and this one must draw the highlighter's tokens.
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
          {lines ? (
            lines.map((tokens, row) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a highlighted line has no id
              <span key={row}>
                {row > 0 && "\n"}
                <LinkedText
                  pieces={tokens.map((token) => ({
                    text: token.content,
                    color: token.color,
                  }))}
                />
              </span>
            ))
          ) : (
            <LinkedText pieces={[{ text: code }]} />
          )}
        </code>
      </pre>
      <CopyButton text={code} label="Copy code" className="absolute top-1 right-1" />
    </div>
  );
}
