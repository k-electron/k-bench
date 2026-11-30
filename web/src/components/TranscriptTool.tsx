import type {
  TranscriptItem,
  TranscriptToolInput,
} from "../../../src/shared/transcript-protocol.ts";
import { TERMINAL_FONT_FAMILY, terminalTheme } from "../terminalLook";
import { CodeBlock } from "./CodeBlock";
import { LinkedText } from "./LinkedText";

type ToolItem = Extract<TranscriptItem, { kind: "tool" }>;

/** A text's lines; none for empty text, such as the file a Write creates. */
function linesOf(text: string): string[] {
  return text === "" ? [] : text.split("\n");
}

/**
 * The lines an edit changed: the lines `before` and `after` share at their start and end
 * stay as context, and everything between is removed and added.
 */
function diffOf(before: string, after: string) {
  const old = linesOf(before);
  const next = linesOf(after);
  let start = 0;
  while (start < old.length && start < next.length && old[start] === next[start]) start++;
  let end = 0;
  while (
    end < old.length - start &&
    end < next.length - start &&
    old[old.length - 1 - end] === next[next.length - 1 - end]
  ) {
    end++;
  }
  return {
    leading: old.slice(0, start),
    removed: old.slice(start, old.length - end),
    added: next.slice(start, next.length - end),
    trailing: old.slice(old.length - end),
  };
}

/** A change to a file as a diff: removed lines red, added lines green, around their context. */
function Diff({ path, before, after }: { path: string; before: string; after: string }) {
  const { leading, removed, added, trailing } = diffOf(before, after);
  const line = "block min-h-[1lh] whitespace-pre px-2 no-underline";
  const context = (lines: string[]) =>
    lines.map((text, index) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: a diff's lines never move
      <span key={index} className={`${line} text-muted-foreground before:content-['_']`}>
        <LinkedText pieces={[{ text }]} />
      </span>
    ));
  return (
    <div className="flex flex-col gap-1">
      <div className="text-muted-foreground break-all">{path}</div>
      <pre
        className="overflow-x-auto rounded-md bg-muted/40 py-2 text-xs leading-relaxed"
        style={{ fontFamily: TERMINAL_FONT_FAMILY }}
      >
        {context(leading)}
        {removed.map((text, index) => (
          <del
            // biome-ignore lint/suspicious/noArrayIndexKey: a diff's lines never move
            key={index}
            className={`${line} before:content-['-']`}
            style={{ color: terminalTheme.red, backgroundColor: "#ff636918" }}
          >
            <LinkedText pieces={[{ text }]} />
          </del>
        ))}
        {added.map((text, index) => (
          <ins
            // biome-ignore lint/suspicious/noArrayIndexKey: a diff's lines never move
            key={index}
            className={`${line} before:content-['+']`}
            style={{ color: terminalTheme.green, backgroundColor: "#62c07318" }}
          >
            <LinkedText pieces={[{ text }]} />
          </ins>
        ))}
        {context(trailing)}
      </pre>
    </div>
  );
}

/** A tool call's input in its form: a command as code, an edit as a diff, else JSON. */
function Input({ input }: { input: TranscriptToolInput }) {
  switch (input.form) {
    case "command":
      return <CodeBlock code={input.command} language="bash" />;
    case "edit":
      return <Diff path={input.path} before={input.before} after={input.after} />;
    case "json":
      return <CodeBlock code={input.json} language="json" />;
  }
}

/**
 * An opened tool call: its input, then what it answered as it printed it, marked when it
 * was an error and noted when the Transcript cut it short.
 */
export function TranscriptTool({ item }: { item: ToolItem }) {
  const { result } = item;
  return (
    <>
      <Input input={item.input} />
      {result && (
        <div className="flex flex-col gap-1">
          <div
            className="text-muted-foreground"
            style={result.isError ? { color: terminalTheme.red } : undefined}
          >
            {result.isError ? "Error" : "Result"}
          </div>
          <CodeBlock code={result.text} />
          {result.truncated && (
            <div className="text-muted-foreground">
              Output cut short; the rest isn't shown.
            </div>
          )}
        </div>
      )}
    </>
  );
}
