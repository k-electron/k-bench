import { useEffect, useState } from "react";

/** How much the visible height must drop (width unchanged) to count as the keyboard. */
const KEYBOARD_MIN_DROP = 100;

/** What the owner can see of the page: the visual viewport where there is one. */
function visible() {
  const viewport = window.visualViewport;
  return {
    width: viewport?.width ?? window.innerWidth,
    height: viewport?.height ?? window.innerHeight,
    top: viewport?.offsetTop ?? 0,
  };
}

/**
 * Whether keyboard focus is where the owner types to a Session: its terminal (xterm.js types
 * through a hidden textarea) or its Chat's input.
 */
export function typingFocused(): boolean {
  return document.activeElement?.closest(".xterm, [data-chat-input]") != null;
}

/**
 * Whether the phone's on-screen keyboard is up: a terminal or a Chat's input is focused and
 * the visible height has dropped while the width stayed the same (a rotation changes the
 * width, so it is not mistaken for the keyboard). It is the same test on Android, which shrinks the page
 * for the keyboard, and on iPhone, where WebKit lays the keyboard over the page and only the
 * visual viewport shrinks. A hardware keyboard opens nothing, so nothing drops.
 *
 * While it is up, `--app-top` and `--app-height` on the root element hold the visible area
 * the app should fit (iOS also scrolls the page up to reveal the focused field).
 */
export function useKeyboardUp(enabled: boolean): boolean {
  const [up, setUp] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    const root = document.documentElement;
    let baseline = visible();
    let wasUp = false;

    const update = () => {
      const now = visible();
      const focused = typingFocused();
      // The size the page has without a keyboard: followed while neither is focused
      // (so it is the size from just before the keyboard opens), and across rotations.
      if (!focused) baseline = now;
      else if (now.width !== baseline.width) {
        // A rotation. The page's size without a keyboard is unknown now, so if the keyboard
        // was up it stays up (until focus leaves it or the page grows again).
        baseline = wasUp ? { ...now, height: now.height + KEYBOARD_MIN_DROP } : now;
      } else if (now.height > baseline.height)
        baseline = { ...baseline, height: now.height };
      const keyboard = focused && baseline.height - now.height >= KEYBOARD_MIN_DROP;
      wasUp = keyboard;
      setUp(keyboard);
      if (keyboard) {
        root.style.setProperty("--app-top", `${now.top}px`);
        root.style.setProperty("--app-height", `${now.height}px`);
      } else {
        root.style.removeProperty("--app-top");
        root.style.removeProperty("--app-height");
      }
    };

    // Focus moving between a terminal and its Chat leaves one before it reaches the other,
    // and the keyboard stays up through it, so what follows in the same task counts first.
    let left: ReturnType<typeof setTimeout> | undefined;
    const updateSoon = () => {
      clearTimeout(left);
      left = setTimeout(update);
    };

    update();
    const viewport = window.visualViewport;
    window.addEventListener("resize", update);
    viewport?.addEventListener("resize", update);
    viewport?.addEventListener("scroll", update);
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", updateSoon);
    return () => {
      clearTimeout(left);
      window.removeEventListener("resize", update);
      viewport?.removeEventListener("resize", update);
      viewport?.removeEventListener("scroll", update);
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", updateSoon);
      root.style.removeProperty("--app-top");
      root.style.removeProperty("--app-height");
      setUp(false);
    };
  }, [enabled]);

  return up;
}
