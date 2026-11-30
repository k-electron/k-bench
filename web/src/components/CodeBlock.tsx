import { TERMINAL_FONT_FAMILY } from "../terminalLook";

/**
 * Code or a program's output in a Transcript, in the terminal's font with its line breaks
 * kept, scrolling sideways rather than wrapping. `language` names the code's language, when
 * known.
 */
export function CodeBlock({ code }: { code: string; language?: string }) {
  return (
    <pre
      className="overflow-x-auto rounded-md bg-muted/40 p-2 text-xs leading-relaxed"
      style={{ fontFamily: TERMINAL_FONT_FAMILY }}
    >
      <code>{code}</code>
    </pre>
  );
}
