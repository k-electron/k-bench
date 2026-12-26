/** Whether this Device is used by touch: Enter belongs to the text, and focus opens a keyboard. */
export function isTouch(): boolean {
  return window.matchMedia("(pointer: coarse)").matches;
}
