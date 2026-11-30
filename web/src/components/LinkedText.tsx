import type { ReactNode } from "react";
import { addressesIn, openLink } from "../links";

/** A run of text, in its own colour when it has one, such as a highlighted token. */
export interface TextPiece {
  text: string;
  color?: string;
}

/** Consecutive pieces of text, all within the Link at `link` in the text's addresses, or none. */
interface Run {
  link: number | undefined;
  pieces: TextPiece[];
}

/** `pieces` cut where Links start and end, so each Link's text is one run. */
function runsOf(pieces: TextPiece[]): { runs: Run[]; addresses: string[] } {
  const links = addressesIn(pieces.map((piece) => piece.text).join(""));
  const runs: Run[] = [];
  let at = 0;
  let next = 0;
  for (const piece of pieces) {
    let from = 0;
    while (from < piece.text.length) {
      while ((links[next]?.end ?? Number.POSITIVE_INFINITY) <= at + from) next++;
      const link = links[next];
      const inLink = link !== undefined && link.start <= at + from;
      const end = link ? (inLink ? link.end : link.start) : Number.POSITIVE_INFINITY;
      const to = Math.min(piece.text.length, end - at);
      const cut = { ...piece, text: piece.text.slice(from, to) };
      const run = inLink ? next : undefined;
      const last = runs.at(-1);
      if (last && last.link === run) last.pieces.push(cut);
      else runs.push({ link: run, pieces: [cut] });
      from = to;
    }
    at += piece.text.length;
  }
  return { runs, addresses: links.map((link) => link.address) };
}

function Piece({ piece }: { piece: TextPiece }) {
  return piece.color ? (
    <span style={{ color: piece.color }}>{piece.text}</span>
  ) : (
    piece.text
  );
}

/**
 * Text in a Transcript that isn't Markdown (code, a tool's output, thinking), with each web
 * address in it a Link that a click or tap opens in a new browser tab, as in Markdown. A
 * file path stays text. Drawn as React elements, never as HTML.
 *
 * Hand-built: shadcn/ui has no link (its Button's `link` variant is a button, not a Link).
 */
export function LinkedText({ pieces }: { pieces: TextPiece[] }): ReactNode {
  const { runs, addresses } = runsOf(pieces);
  return runs.map((run, index) => {
    const address = run.link === undefined ? undefined : addresses[run.link];
    if (address === undefined) {
      return (
        // biome-ignore lint/suspicious/noArrayIndexKey: the runs never move
        <span key={index}>
          {run.pieces.map((piece, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: nor do their pieces
            <Piece key={at} piece={piece} />
          ))}
        </span>
      );
    }
    // In the Link's colour, not its tokens'.
    return (
      <a
        // biome-ignore lint/suspicious/noArrayIndexKey: nor do the runs
        key={index}
        href={address}
        target="_blank"
        rel="noopener noreferrer"
        className="text-primary underline underline-offset-2"
        onClick={(event) => {
          event.preventDefault();
          openLink(address);
        }}
      >
        {run.pieces.map((piece) => piece.text).join("")}
      </a>
    );
  });
}
