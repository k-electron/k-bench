import { pollUntil } from "./poll.ts";
import { pressEnterInSession, sessionSizes, typeIntoSession } from "./tmux.ts";

/**
 * A shell command that prints `tag=<cols>x<rows>;`: the size the program sees.
 *
 * The `;` marks where the answer ends, so read up to it. tmux can move the cursor instead of
 * sending a newline and redraw a viewer smaller than the window from the top, so with escape
 * sequences removed the next row's text follows the answer directly, and a digit there would
 * read as part of the size.
 */
export function sizeProbe(tag: string): string {
  return `printf '%s=%sx%s;\\n' ${tag} $(tput cols) $(tput lines)`;
}

/** Anything that shows a Session's output: a `TerminalClient` or a `TerminalConnectionProbe`. */
interface OutputViewer {
  readonly output: string;
}

let probes = 0;

/**
 * The size the Session's program sees, as `viewer` shows it. The probe is typed through tmux
 * directly, as a program in the background would, so reading never claims the window for
 * any terminal.
 *
 * After answering, the probe waits for Enter, which holds the cursor beside the answer until
 * the viewer has shown it. tmux shows a viewer smaller than the window only the part around
 * the cursor, so a prompt longer than the viewer is wide would otherwise move the answer out
 * of view, sometimes before it was ever drawn.
 */
export async function sizeSeen(
  viewer: OutputViewer,
  socket: string,
  sessionId: string,
): Promise<string> {
  const tag = `probe${++probes}`;
  typeIntoSession(socket, sessionId, `${sizeProbe(tag)}; read`);
  const seen = new RegExp(`${tag}=(\\d+x\\d+);`);
  await pollUntil(() => seen.test(viewer.output), {
    description: () =>
      `the ${tag} output; last output was:\n${viewer.output.slice(-500)}`,
  });
  pressEnterInSession(socket, sessionId);
  return seen.exec(viewer.output)?.[1] ?? "";
}

/** Waits until the Session's program sees `size`; the pane follows the window a moment later. */
export async function waitForSize(
  viewer: OutputViewer,
  socket: string,
  sessionId: string,
  size: string,
): Promise<void> {
  const answers: string[] = [];
  await pollUntil(
    async () => {
      const answer = await sizeSeen(viewer, socket, sessionId);
      answers.push(answer);
      return answer === size;
    },
    {
      // Tells apart a window k-bench never sized, a pane tmux never passed the size to,
      // and a program that reports a size its terminal doesn't have.
      description: () =>
        `the program to see ${size}; it answered ${answers.length} times, last ${answers.slice(-3).join(", ")}; ${sessionSizes(socket, sessionId)}`,
    },
  );
}
