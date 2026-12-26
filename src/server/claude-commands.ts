/**
 * What the modules that put commands into a Claude Session's `--settings` share: the hooks'
 * shape and the `sh` the commands are written in. It imports none of them, so none has to
 * import another for these.
 */

/** The `hooks` of Claude Code's settings: each event's hook groups. */
export type Hooks = Record<
  string,
  { matcher?: string; hooks: { type: "command"; command: string }[] }[]
>;

/** Every hook of `sets`, an event's groups in the order they are given. */
export function mergeHooks(...sets: Hooks[]): Hooks {
  const merged: Hooks = {};
  for (const [event, groups] of sets.flatMap((set) => Object.entries(set))) {
    merged[event] = [...(merged[event] ?? []), ...groups];
  }
  return merged;
}

/**
 * A hook command running `steps` as one line of `sh` that prints nothing and exits 0 whatever
 * happens: Claude Code adds what some hooks print to the conversation, and a missing tool must
 * never show in it (ADR-0005).
 */
export function silentHook(...steps: string[]): string {
  return ["{", ...steps, "} >/dev/null 2>&1; exit 0"].join(" ");
}

/** `text` as a single-quoted `sh` word, so nothing in it is expanded or run. */
export function shellWord(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

/** A `sed` script printing the string value of the JSON key `key` on its one line. */
export function sedJsonString(key: string): string {
  return `'s/.*"${key}"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p'`;
}
