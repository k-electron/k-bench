import { pollUntil } from "./poll.ts";
import { typeIntoSession } from "./tmux.ts";

/** A shell command that prints `tag=<cols>x<rows>`: the size the program sees. */
export function sizeProbe(tag: string): string {
  return `printf '%s=%sx%s\\n' ${tag} $(tput cols) $(tput lines)`;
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
 */
export async function sizeSeen(
  viewer: OutputViewer,
  socket: string,
  sessionId: string,
): Promise<string> {
  const tag = `probe${++probes}`;
  typeIntoSession(socket, sessionId, sizeProbe(tag));
  const seen = new RegExp(`${tag}=(\\d+x\\d+)`);
  await pollUntil(() => seen.test(viewer.output), {
    description: `the ${tag} output; last output was:\n${viewer.output.slice(-500)}`,
  });
  return seen.exec(viewer.output)?.[1] ?? "";
}

/** Waits until the Session's program sees `size`; the pane follows the window a moment later. */
export async function waitForSize(
  viewer: OutputViewer,
  socket: string,
  sessionId: string,
  size: string,
): Promise<void> {
  await pollUntil(async () => (await sizeSeen(viewer, socket, sessionId)) === size, {
    description: `the program to see ${size}`,
  });
}
