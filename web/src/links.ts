import type { IBufferRange, ILinkProvider, Terminal } from "@xterm/xterm";

/**
 * Links: web addresses in a Session's output that open in a new browser tab. This is the one
 * place that decides what a Link is, how it opens, and which click opens it.
 */

const ON_A_MAC = /Mac/.test(navigator.platform);

/** Whether `event` holds the modifier that opens a Link: Cmd on a Mac, Ctrl elsewhere. */
export function holdsLinkModifier(event: MouseEvent | KeyboardEvent): boolean {
  return ON_A_MAC ? event.metaKey : event.ctrlKey;
}

/** Whether `address` can be a Link: only http and https make sense away from the Host. */
export function isLinkAddress(address: string): boolean {
  try {
    const { protocol } = new URL(address);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Opens `address` in a new browser tab, with no confirm box and no handle back to k-bench
 * for the new page. Does nothing for an address that can't be a Link.
 */
export function openLink(address: string): void {
  if (isLinkAddress(address)) window.open(address, "_blank", "noopener");
}

/** Where a Link under the pointer is drawn, and its address. */
interface HoveredLink {
  address: string;
  range: IBufferRange;
}

function sameLink(a: HoveredLink, b: HoveredLink): boolean {
  return (
    a.address === b.address &&
    a.range.start.x === b.range.start.x &&
    a.range.start.y === b.range.start.y &&
    a.range.end.x === b.range.end.x &&
    a.range.end.y === b.range.end.y
  );
}

/** What a link provider tells `clicksOpenLinks` as the pointer moves over its links. */
export interface LinkHover {
  /** The pointer is over the Link to `address` drawn at `range`. */
  hover(address: string, range: IBufferRange): void;
  /** The pointer has left that Link. */
  leave(address: string, range: IBufferRange): void;
}

/**
 * Opens a Link in `terminal`, open in `element`, on a Cmd-click (Ctrl-click off a Mac). A
 * plain click or a drag across a Link stays an ordinary click or drag. The terminal's
 * hyperlinks (OSC 8) report their hover here themselves; another link provider passes its
 * links' hover and leave to the returned `LinkHover`.
 *
 * xterm.js reports a click to tmux on mousedown, before its own link handling sees the
 * mouseup, and a Cmd-click is no exception. So the opening click is caught on its way down
 * to the terminal and never reaches it: no mouse report, no focus, no selection. xterm.js's
 * own activation is left to do nothing.
 *
 * The pointer cursor shows over a Link only while the modifier is held (see `index.css`).
 * Returns the `LinkHover` and a function that stops it all.
 */
export function clicksOpenLinks(
  terminal: Terminal,
  element: HTMLElement,
): LinkHover & { dispose(): void } {
  let hovered: HoveredLink | undefined;
  let pressed: HoveredLink | undefined;

  const hover = (address: string, range: IBufferRange) => {
    hovered = { address, range };
  };
  const leave = (address: string, range: IBufferRange) => {
    if (hovered && sameLink(hovered, { address, range })) hovered = undefined;
  };
  terminal.options.linkHandler = {
    activate: () => {},
    hover: (_event, address, range) => hover(address, range),
    leave: (_event, address, range) => leave(address, range),
  };

  const swallow = (event: MouseEvent) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const onMouseDown = (event: MouseEvent) => {
    pressed = undefined;
    if (event.button !== 0 || !hovered || !isLinkAddress(hovered.address)) return;
    if (!holdsLinkModifier(event)) return;
    pressed = hovered;
    swallow(event);
  };
  const onMouseUp = (event: MouseEvent) => {
    if (!pressed) return;
    const link = pressed;
    pressed = undefined;
    swallow(event);
    // Like a button: it opens only if released over the Link it was pressed on.
    if (event.button === 0 && hovered && sameLink(hovered, link)) openLink(link.address);
  };

  const showModifier = (held: boolean) =>
    element.classList.toggle("link-modifier-held", held);
  const onKey = (event: KeyboardEvent) => showModifier(holdsLinkModifier(event));
  const onMouseMove = (event: MouseEvent) => showModifier(holdsLinkModifier(event));
  const onBlur = () => showModifier(false);

  element.addEventListener("mousedown", onMouseDown, true);
  element.addEventListener("mouseup", onMouseUp, true);
  element.addEventListener("mousemove", onMouseMove, true);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("keyup", onKey, true);
  window.addEventListener("blur", onBlur);
  return {
    hover,
    leave,
    dispose: () => {
      element.removeEventListener("mousedown", onMouseDown, true);
      element.removeEventListener("mouseup", onMouseUp, true);
      element.removeEventListener("mousemove", onMouseMove, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKey, true);
      window.removeEventListener("blur", onBlur);
    },
  };
}

/** A cell of a terminal's buffer, 1-based, as xterm.js's link providers count them. */
interface BufferCell {
  x: number;
  y: number;
}

/** The cell of `terminal` drawn at `point` on the page, or undefined if it is off the grid. */
function cellAt(
  terminal: Terminal,
  point: { clientX: number; clientY: number },
): BufferCell | undefined {
  const screen = terminal.element?.querySelector(".xterm-screen");
  if (!screen) return undefined;
  const box = screen.getBoundingClientRect();
  const column = Math.floor(((point.clientX - box.left) / box.width) * terminal.cols);
  const row = Math.floor(((point.clientY - box.top) / box.height) * terminal.rows);
  if (column < 0 || column >= terminal.cols || row < 0 || row >= terminal.rows) {
    return undefined;
  }
  return { x: column + 1, y: row + 1 + terminal.buffer.active.viewportY };
}

/** The link providers xterm.js asks as the pointer moves: its own for hyperlinks (OSC 8) first. */
function linkProviders(terminal: Terminal): ILinkProvider[] {
  const internals = terminal as unknown as {
    _core?: { _linkProviderService?: { linkProviders?: ILinkProvider[] } };
  };
  const providers = internals._core?._linkProviderService?.linkProviders;
  if (!providers) {
    console.warn("xterm.js no longer lists its link providers; a tap opens no Link");
    return [];
  }
  return providers;
}

/**
 * The address of the Link drawn at `cell` in `terminal`, if there is one. xterm.js finds a
 * link only under a hovering pointer, which a finger isn't, so this asks every link provider
 * the terminal has, in xterm.js's order, as a hover would. A provider must answer at once to
 * be heard: a tap is claimed or let through while the finger's lift is still being handled.
 */
function linkAt(terminal: Terminal, cell: BufferCell): string | undefined {
  const at = (position: BufferCell) => position.y * terminal.cols + position.x;
  for (const provider of linkProviders(terminal)) {
    let found: string | undefined;
    provider.provideLinks(cell.y, (links) => {
      for (const link of links ?? []) {
        const { start, end } = link.range;
        if (found === undefined && at(start) <= at(cell) && at(cell) <= at(end)) {
          found = link.text;
        }
        link.dispose?.();
      }
    });
    if (found !== undefined && isLinkAddress(found)) return found;
  }
  return undefined;
}

/**
 * Opens the Link that a tap at `point` lands on in `terminal`. Returns whether there was one,
 * in which case the caller swallows the tap: it must neither focus the terminal (raising the
 * on-screen keyboard) nor reach the Session as a click.
 */
export function tapOpensLink(
  terminal: Terminal,
  point: { clientX: number; clientY: number },
): boolean {
  const cell = cellAt(terminal, point);
  const address = cell && linkAt(terminal, cell);
  if (!address) return false;
  openLink(address);
  return true;
}
