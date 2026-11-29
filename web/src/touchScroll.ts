/** What a touch scroll moves: whole lines, the way the wheel does. */
export interface ScrollTarget {
  /** The height in CSS pixels of one line. */
  lineHeight(): number;
  /** Positive scrolls down towards the live screen, negative up into History. */
  scroll(lines: number): void;
}

/** How far back the finger's speed is measured from when it lifts. */
const VELOCITY_WINDOW_MS = 100;
/** A finger that rested this long before lifting was placed, not flicked. */
const REST_BEFORE_LIFT_MS = 50;
/** Slower than this (px/ms) a lift doesn't glide. */
const MIN_GLIDE_SPEED = 0.05;
/** The share of speed a fast glide keeps each millisecond: a little gentler than iOS's normal (0.998), to make up for the distance the settle takes off. */
const DECELERATION_PER_MS = 0.9985;
/**
 * Below this many lines per frame a glide settles to a stop at an even rate, over
 * `SETTLE_MS` from this speed, rather than fading as iOS does. History moves in whole
 * lines, so a slow glide can only step a line every few frames, and iOS's long fade would
 * spend over a second visibly stepping down through those speeds.
 */
const SETTLE_LINES_PER_FRAME = 2;
const SETTLE_MS = 400;
/** A flick this soon after touching down during a glide adds to the glide's speed. */
const STACK_WITHIN_MS = 300;
const FRAME_MS = 1000 / 60;
/** A finger that strays further than this (px, either way) before lifting made no tap. */
const TAP_SLOP_PX = 10;

interface Sample {
  time: number;
  y: number;
}

/**
 * Scrolls `target` by one-finger drags on `element` that follow the finger line by line,
 * and keeps a flick gliding after the finger lifts, slowing as iOS lists do and then settling
 * to an even stop. Another flick
 * the same way while gliding adds to the speed, capped at a screenful of lines per frame.
 * A touch during a glide stops it and is otherwise swallowed: no tap reaches the terminal.
 *
 * Any other touch of one finger that scrolls no line and lifts close to where it landed is a
 * tap, at the point it landed. `tap` may claim it by returning true, and then the browser
 * makes no click of it (no focus, no on-screen keyboard, nothing for the terminal) and the
 * finger's slight drift starts no glide. An unclaimed tap goes on as before.
 * Returns a function that stops listening and ends any glide.
 */
export function touchScrolls(
  element: HTMLElement,
  target: ScrollTarget,
  tap: (point: { clientX: number; clientY: number }) => boolean,
): () => void {
  /**
   * Pixels scrolled but not yet a whole line, carried from drag into glide. Each touch
   * starts from none, so a tap's slight drift can't add up with an earlier drag to a line.
   */
  let carry = 0;
  let samples: Sample[] = [];
  let lastY: number | undefined;
  let touchedAt = 0;
  /** Where the current touch landed, while it may still be a tap: until it strays or scrolls. */
  let tapFrom: { clientX: number; clientY: number } | undefined;

  let glideSpeed = 0; // px/ms, in `scroll`'s direction
  let glideFrame: number | undefined;
  let lastFrameAt = 0;
  /** The speed of a glide the current touch stopped, for stacking a flick onto. */
  let stoppedSpeed = 0;

  /** Scrolls by `pixels`, carrying any part of a line; returns how many lines it scrolled. */
  const move = (pixels: number): number => {
    carry += pixels;
    const height = target.lineHeight();
    const lines = Math.trunc(carry / height);
    if (lines === 0) return 0;
    carry -= lines * height;
    target.scroll(lines);
    return lines;
  };

  const maxSpeed = () => element.clientHeight / FRAME_MS;

  const stopGlide = () => {
    if (glideFrame !== undefined) cancelAnimationFrame(glideFrame);
    glideFrame = undefined;
    glideSpeed = 0;
  };

  const glide = (now: number) => {
    const elapsed = Math.min(now - lastFrameAt, 4 * FRAME_MS);
    lastFrameAt = now;
    const settleSpeed = (SETTLE_LINES_PER_FRAME * target.lineHeight()) / FRAME_MS;
    const speed = Math.abs(glideSpeed);
    const slower =
      speed > settleSpeed
        ? speed * DECELERATION_PER_MS ** elapsed
        : speed - (settleSpeed / SETTLE_MS) * elapsed;
    if (slower <= 0) {
      stopGlide();
      return;
    }
    glideSpeed = Math.sign(glideSpeed) * slower;
    move(glideSpeed * elapsed);
    glideFrame = requestAnimationFrame(glide);
  };

  const startGlide = (speed: number) => {
    const cap = maxSpeed();
    glideSpeed = Math.max(-cap, Math.min(cap, speed));
    lastFrameAt = performance.now();
    glideFrame = requestAnimationFrame(glide);
  };

  /** The finger's speed as it lifted, in px/ms in `scroll`'s direction; 0 if it rested. */
  const releaseSpeed = (now: number): number => {
    const recent = samples.filter((sample) => now - sample.time <= VELOCITY_WINDOW_MS);
    const first = recent[0];
    const last = recent[recent.length - 1];
    if (!first || !last || first === last || now - last.time > REST_BEFORE_LIFT_MS) {
      return 0;
    }
    return (first.y - last.y) / Math.max(last.time - first.time, 1);
  };

  const onStart = (event: TouchEvent) => {
    carry = 0;
    stoppedSpeed = 0;
    if (glideFrame !== undefined) {
      stoppedSpeed = glideSpeed;
      stopGlide();
      event.preventDefault(); // no tap, focus or keyboard from a touch that stops a glide
    }
    const touch = event.touches.length === 1 ? event.touches[0] : undefined;
    tapFrom =
      touch && !event.defaultPrevented
        ? { clientX: touch.clientX, clientY: touch.clientY }
        : undefined;
    lastY = touch?.clientY;
    touchedAt = performance.now();
    samples = touch ? [{ time: touchedAt, y: touch.clientY }] : [];
  };

  const onMove = (event: TouchEvent) => {
    const touch = event.touches[0];
    if (lastY === undefined || !touch || event.touches.length !== 1) return;
    event.preventDefault();
    if (
      tapFrom &&
      (Math.abs(touch.clientX - tapFrom.clientX) > TAP_SLOP_PX ||
        Math.abs(touch.clientY - tapFrom.clientY) > TAP_SLOP_PX)
    ) {
      tapFrom = undefined;
    }
    // Dragging down pulls earlier lines into view, as the wheel does when rolled up.
    if (move(lastY - touch.clientY) !== 0) tapFrom = undefined;
    lastY = touch.clientY;
    const now = performance.now();
    samples.push({ time: now, y: touch.clientY });
    samples = samples.filter((sample) => now - sample.time <= VELOCITY_WINDOW_MS);
  };

  const onEnd = (event: TouchEvent) => {
    if (lastY === undefined || event.touches.length > 0) return;
    lastY = undefined;
    const now = performance.now();
    let speed = releaseSpeed(now);
    const stacks =
      Math.sign(speed) === Math.sign(stoppedSpeed) && now - touchedAt <= STACK_WITHIN_MS;
    if (stacks) speed += stoppedSpeed;
    stoppedSpeed = 0;
    const landed = tapFrom;
    tapFrom = undefined;
    if (landed && tap(landed)) event.preventDefault();
    else if (Math.abs(speed) >= MIN_GLIDE_SPEED) startGlide(speed);
  };

  const onCancel = () => {
    lastY = undefined;
    tapFrom = undefined;
    stoppedSpeed = 0;
  };

  element.addEventListener("touchstart", onStart, { passive: false });
  element.addEventListener("touchmove", onMove, { passive: false });
  element.addEventListener("touchend", onEnd, { passive: false });
  element.addEventListener("touchcancel", onCancel);
  return () => {
    stopGlide();
    element.removeEventListener("touchstart", onStart);
    element.removeEventListener("touchmove", onMove);
    element.removeEventListener("touchend", onEnd);
    element.removeEventListener("touchcancel", onCancel);
  };
}
