import { FitAddon } from "@xterm/addon-fit";
import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes";
import { type IDisposable, type IEvent, Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";
import type { SessionKind } from "../../../src/shared/state-protocol.ts";
import { clicksOpenLinks, plainTextLinks, tapOpensLink } from "../links";
import { type MirroredField, mirrorTypedLine } from "../mirroredField";
import { useSmartTypingChoice, useSmartTypingOffered } from "../smartTyping";
import {
  createTerminalConnection,
  type PageVisibility,
  type TerminalConnection,
} from "../terminalConnection";
import { applyArmedCtrl, KEYS, registerTerminal } from "../terminalInput";
import {
  TERMINAL_FONT_FAMILY,
  TERMINAL_FONT_SIZE,
  TERMINAL_MINIMUM_CONTRAST_RATIO,
  terminalFontLoaded,
  terminalTheme,
} from "../terminalLook";
import { touchScrolls } from "../touchScroll";
import { useIsPhone } from "../useIsPhone";
import { wheelReports } from "../wheelReports";

/** The terminal WebSocket URL for a path from `terminalPath`. */
function terminalUrl(path: string): string {
  const url = new URL(path, window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

/**
 * Calls `retry` when a phone that slept or regained its network should not wait out the
 * backoff: the page became visible, or the browser went online.
 */
function retryWhenAwake(retry: () => void): () => void {
  const retryIfVisible = () => {
    if (document.visibilityState !== "hidden") retry();
  };
  document.addEventListener("visibilitychange", retryIfVisible);
  window.addEventListener("online", retryIfVisible);
  return () => {
    document.removeEventListener("visibilitychange", retryIfVisible);
    window.removeEventListener("online", retryIfVisible);
  };
}

/** The document's real visibility, for the terminal connection: only a visible page claims a Session's window. */
const documentVisibility: PageVisibility = {
  isVisible: () => document.visibilityState !== "hidden",
  onVisible(listener) {
    const onChange = () => {
      if (document.visibilityState !== "hidden") listener();
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  },
};

/**
 * Calls `listener` with everything the terminal sends, and whether it sent it by itself
 * (answers to tmux's queries) rather than for the owner's key, paste, click or extra key.
 * xterm.js knows which, but says so only internally: its core fires `onUserInput` just
 * before `onData` for the owner's input. Should an xterm.js upgrade move that, everything
 * counts as the owner's (and the phone test of an armed Ctrl through a reconnect fails).
 */
function onTerminalInput(
  terminal: Terminal,
  listener: (data: string, automatic: boolean) => void,
): IDisposable {
  const internals = terminal as unknown as {
    _core?: { coreService?: { onUserInput?: IEvent<void> } };
  };
  const onUserInput = internals._core?.coreService?.onUserInput;
  if (!onUserInput) {
    console.warn("xterm.js no longer reports user input; treating all input as typed");
    return terminal.onData((data) => listener(data, false));
  }
  let fromOwner = false;
  const owner = onUserInput(() => {
    fromOwner = true;
  });
  const sent = terminal.onData((data) => {
    const automatic = !fromOwner;
    fromOwner = false;
    listener(data, automatic);
  });
  return {
    dispose: () => {
      owner.dispose();
      sent.dispose();
    },
  };
}

/**
 * A soft reset (DECSTR), then the start of a synchronized update (DEC mode 2026): what goes
 * before tmux's redraw when it replaces a screen an earlier attach drew. Not a full reset
 * (RIS): that swaps xterm.js's screen buffer, and a swap empties the drawn screen at once,
 * synchronized update or not.
 */
const RESET_AND_HOLD_FRAMES = new TextEncoder().encode("\x1b[!p\x1b[?2026h");

/**
 * The first output of a new attach, `bytes`, prefixed so that it replaces the screen an
 * earlier attach drew with no frame drawn in between. tmux's redraw arrives over several
 * messages, the first of them clearing the screen, so clearing at once and then writing
 * would draw an empty terminal. Instead the reset and the start of a synchronized update go
 * in the same write as the output: xterm.js keeps showing the old screen until tmux ends
 * its redraw's own synchronized update (its `sync` terminal feature, `src/server/tmux.ts`),
 * then draws the new screen whole. Should that end never come, xterm.js draws anyway after
 * a second.
 *
 * The swap relies on xterm.js still being on the alternate screen, where tmux put it, so that
 * tmux's switch to it on attach swaps nothing. A Transcript's pause drops the connection
 * before tmux can leave it; a dropped connection may not have, and then may draw one empty
 * frame.
 */
function replacingScreen(bytes: Uint8Array): Uint8Array {
  const joined = new Uint8Array(RESET_AND_HOLD_FRAMES.length + bytes.length);
  joined.set(RESET_AND_HOLD_FRAMES);
  joined.set(bytes, RESET_AND_HOLD_FRAMES.length);
  return joined;
}

/** Decodes the payload of an OSC 52 clipboard write (`<targets>;<base64>`), or undefined. */
function clipboardText(data: string): string | undefined {
  const payload = data.slice(data.indexOf(";") + 1);
  if (payload === "?" || payload === "") return undefined; // a read request, or a clear
  try {
    const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return undefined;
  }
}

/**
 * xterm.js only lets shift force a browser selection off the Mac; there it wants option.
 * Shift-drag is the documented fallback, so on a Mac the shift mouse-down is replayed as a
 * forced selection.
 */
function shiftDragSelects(element: HTMLElement): () => void {
  if (!/Mac/.test(navigator.platform)) return () => {};
  const onMouseDown = (event: MouseEvent) => {
    if (!event.shiftKey || event.altKey) return;
    event.stopImmediatePropagation();
    event.preventDefault(); // else the browser moves focus away from the terminal
    event.target?.dispatchEvent(
      new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        button: event.button,
        buttons: event.buttons,
        clientX: event.clientX,
        clientY: event.clientY,
        detail: event.detail,
        shiftKey: true,
        altKey: true,
      }),
    );
  };
  element.addEventListener("mousedown", onMouseDown, true);
  return () => element.removeEventListener("mousedown", onMouseDown, true);
}

/**
 * Shift+Enter, with no other modifier, starts a New line: it calls `newLine` instead of
 * letting xterm.js send Enter. The key is caught on its way to the terminal's hidden field,
 * so it works whoever holds xterm.js's single custom key handler (Smart typing takes it),
 * and cancelled, so the field never sees it as a line break either.
 */
function shiftEnterStartsNewLine(element: HTMLElement, newLine: () => void): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    // Like xterm.js, skip keyCode 229 too: WebKit can deliver the Enter that commits an IME
    // composition after compositionend, with isComposing false.
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
    if (!event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    event.stopPropagation();
    event.preventDefault();
    newLine();
  };
  element.addEventListener("keydown", onKeyDown, true);
  return () => element.removeEventListener("keydown", onKeyDown, true);
}

/**
 * xterm.js attached to one Session through a `TerminalConnection`, which owns the WebSocket
 * and reconnects by itself with backoff. This fits the terminal to its container, plugs its
 * input and size into the connection, writes the output, and shows "reconnecting…". While
 * paused it has no connection, and xterm.js keeps its screen until the next one redraws it.
 */
export function TerminalView({
  sessionId,
  kind,
  focused,
  takesFocus = true,
  paused = false,
}: {
  sessionId: string;
  /** What the Session runs; it chooses the keyboard's settings for Smart typing. */
  kind: SessionKind;
  /** Whether it should have the keyboard: the Extra keys, Paste and the one-shot Ctrl go to it. */
  focused: boolean;
  /**
   * Whether it also takes keyboard focus when it becomes `focused`. The Phone layout says no:
   * there focus raises the on-screen keyboard, which only the owner's tap should do.
   */
  takesFocus?: boolean;
  /**
   * Whether to let go of the Session for now (a Transcript covers the terminal), so it isn't
   * viewed and its Bell can be raised. Unpausing attaches again, which clears the Bell.
   */
  paused?: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const terminalRef = useRef<Terminal>(null);
  // The same terminal, for what must run again when it is replaced (the Session changed).
  const [terminal, setTerminal] = useState<Terminal | null>(null);
  const takeFocusRef = useRef(focused && takesFocus);
  takeFocusRef.current = focused && takesFocus;
  // A tap opens a Link only in the Phone layout; elsewhere a Link takes a Cmd-click.
  const phoneRef = useRef(false);
  phoneRef.current = useIsPhone();
  // Smart typing (ADR 0006): offered on an iPhone in the phone layout, and there on or off
  // per Session. A change is applied at once, but the keyboard only reads the field's
  // settings when it opens, and the switch is only reachable with the keyboard down.
  const offered = useSmartTypingOffered();
  const chosen = useSmartTypingChoice(sessionId);
  const smartTyping = offered && chosen;
  const typedLine = useRef<MirroredField>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  // Lets go of the Session, or attaches again, for the terminal open now.
  const connectionRef = useRef<{ pause(): void; resume(): void }>(null);

  useEffect(() => {
    if (focused && takesFocus) terminalRef.current?.focus();
  }, [focused, takesFocus]);

  // The phone's extra keys go to the terminal on screen, as if typed.
  useEffect(() => {
    if (!focused) return;
    return registerTerminal({
      send: (data) => terminalRef.current?.input(data, true),
      paste: (text) => terminalRef.current?.paste(text),
      blur: () => terminalRef.current?.blur(),
      clearTypedLine: () => typedLine.current?.clear(),
    });
  }, [focused]);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    let cancelled = false;
    let stop: (() => void) | undefined;
    // xterm.js measures its cells once, when it opens, so it waits for the font.
    void terminalFontLoaded().then(() => {
      if (!cancelled) stop = start(element);
    });
    return () => {
      cancelled = true;
      stop?.();
    };

    function start(element: HTMLElement): () => void {
      const terminal = new Terminal({
        fontFamily: TERMINAL_FONT_FAMILY,
        fontSize: TERMINAL_FONT_SIZE,
        theme: terminalTheme,
        minimumContrastRatio: TERMINAL_MINIMUM_CONTRAST_RATIO,
        cursorBlink: true,
        scrollback: 0, // tmux keeps the history; the server redraws the screen on attach.
        macOptionClickForcesSelection: true,
        allowProposedApi: true, // the grapheme addon registers a Unicode version
      });
      const fit = new FitAddon();
      terminal.loadAddon(fit);
      // The grapheme addon is marked experimental. k-bench uses it anyway because it makes
      // xterm.js measure emoji, skin tones, flags and joined emoji the way tmux does; without
      // it the browser and tmux disagree on where the cursor is after one (see ADR-0009).
      terminal.loadAddon(new UnicodeGraphemesAddon());
      terminal.open(element);
      fit.fit();

      // tmux copies a mouse selection to the clipboard by sending OSC 52 to its terminal.
      const clipboard = terminal.parser.registerOscHandler(52, (data) => {
        const text = clipboardText(data);
        if (text !== undefined) void navigator.clipboard?.writeText(text).catch(() => {});
        return true;
      });
      const stopShiftDrag = shiftDragSelects(element);
      const linkHover = clicksOpenLinks(terminal, element);
      const stopPlainTextLinks = plainTextLinks(terminal, linkHover);
      // Sent as typed, so an armed Ctrl applies; like any key that isn't text, it ends the
      // line Smart typing mirrors.
      const stopShiftEnter = shiftEnterStartsNewLine(element, () => {
        terminal.input(KEYS.newLine, true);
        typedLine.current?.clear();
      });
      const reports = wheelReports(terminal);
      const stopTouchScroll = touchScrolls(
        element,
        reports,
        (point) => phoneRef.current && tapOpensLink(terminal, point),
      );

      let connection: TerminalConnection | undefined;
      let subscription: (() => void) | undefined;
      // `redraw`: the screen still shows what an earlier connection drew, which tmux's
      // redraw on attach replaces once it arrives.
      const connect = (redraw: boolean) => {
        if (connection) return;
        let stale = redraw;
        connection = createTerminalConnection({
          sessionId,
          size: { cols: terminal.cols, rows: terminal.rows },
          openSocket: (path) => new WebSocket(terminalUrl(path)),
          wake: retryWhenAwake,
          visibility: documentVisibility,
        });
        subscription = connection.subscribe({
          output: (bytes) => {
            terminal.write(stale ? replacingScreen(bytes) : bytes);
            stale = false;
          },
          reconnecting: (on) => {
            setReconnecting(on);
            typedLine.current?.clear(); // a fresh line for the keyboard
            if (!on) stale = true; // tmux is about to redraw the whole screen
          },
        });
      };
      const disconnect = () => {
        subscription?.();
        connection?.close();
        connection = undefined;
        subscription = undefined;
        setReconnecting(false);
        typedLine.current?.clear();
      };
      connectionRef.current = { pause: disconnect, resume: () => connect(true) };
      if (!pausedRef.current) connect(false);

      // An armed Ctrl is for the owner's next key, so the terminal's own answers pass it by.
      // While paused nothing reaches the Session.
      const input = onTerminalInput(terminal, (data, automatic) =>
        connection?.input(automatic ? data : applyArmedCtrl(data), automatic),
      );
      const resized = terminal.onResize(({ cols, rows }) =>
        connection?.resize(cols, rows),
      );
      const observer = new ResizeObserver(() => fit.fit());
      observer.observe(element);
      terminalRef.current = terminal;
      setTerminal(terminal);
      if (takeFocusRef.current) terminal.focus();

      return () => {
        terminalRef.current = null;
        connectionRef.current = null;
        setTerminal(null);
        observer.disconnect();
        input.dispose();
        resized.dispose();
        clipboard.dispose();
        stopShiftDrag();
        stopPlainTextLinks();
        linkHover.dispose();
        stopShiftEnter();
        stopTouchScroll();
        reports.dispose();
        disconnect();
        terminal.dispose();
      };
    }
  }, [sessionId]);

  useEffect(() => {
    if (!terminal) return;
    if (paused) connectionRef.current?.pause();
    else connectionRef.current?.resume();
  }, [terminal, paused]);

  // Smart typing takes over the terminal's hidden field; a new terminal (the Session
  // changed) starts with a fresh one.
  useEffect(() => {
    if (!smartTyping || !terminal) return;
    const mirror = mirrorTypedLine(terminal, kind);
    typedLine.current = mirror ?? null;
    return () => {
      typedLine.current = null;
      mirror?.dispose();
    };
  }, [terminal, kind, smartTyping]);

  return (
    <div className="relative h-full w-full">
      <div ref={container} className="h-full w-full touch-none" />
      {reconnecting && (
        // Top-left: the phone's compact keys sit in the top-right while the keyboard is up.
        <div
          role="status"
          className="absolute top-2 left-2 rounded bg-amber-500 px-2 py-1 text-xs font-medium text-black"
        >
          reconnecting…
        </div>
      )}
    </div>
  );
}
