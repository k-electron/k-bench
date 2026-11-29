import type { IBufferRange, Terminal } from "@xterm/xterm";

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
