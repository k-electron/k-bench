/**
 * The owner's Settings: the one definition of their shape, k-bench's defaults and what each
 * may be, used by the server and the browser. Token counts are stored and sent in tokens
 * (150000); thousands are only what the owner reads and types.
 *
 * Imported by the browser too, so this file has no imports and no Node APIs.
 */

/** When Context used turns yellow and red, in tokens. One setting: both are saved together. */
export interface ContextUsedSetting {
  /** A Claude conversation reads yellow from this many tokens. */
  yellowFrom: number;
  /** And red from this many. */
  redFrom: number;
}

/** A pair as it arrives, before `checkContextUsed` says it can be saved. */
export type UncheckedContextUsed = Record<keyof ContextUsedSetting, unknown>;

/** The values in force: what the owner chose, else k-bench's default. */
export interface Settings {
  contextUsed: ContextUsedSetting;
}

export const DEFAULT_SETTINGS: Settings = {
  contextUsed: { yellowFrom: 150_000, redFrom: 250_000 },
};

/** A Context used token count is a whole number of `step`s from `min` to `max`. */
export const CONTEXT_USED_TOKENS = { min: 1_000, max: 1_000_000, step: 1_000 } as const;

export function isContextUsedTokens(value: unknown): value is number {
  const { min, max, step } = CONTEXT_USED_TOKENS;
  return (
    typeof value === "number" &&
    value >= min &&
    value <= max &&
    Number.isInteger(value / step)
  );
}

/**
 * Why a pair can't be saved: which of the two isn't a token count, or, when both are, that
 * yellow isn't below red. Nothing wrong with it gives the pair.
 */
export function checkContextUsed(
  pair: UncheckedContextUsed,
):
  | { setting: ContextUsedSetting }
  | { notTokens: Array<keyof ContextUsedSetting> }
  | { notBelow: true } {
  const { yellowFrom, redFrom } = pair;
  if (!isContextUsedTokens(yellowFrom) || !isContextUsedTokens(redFrom)) {
    const notTokens = (["yellowFrom", "redFrom"] as const).filter(
      (field) => !isContextUsedTokens(pair[field]),
    );
    return { notTokens };
  }
  return yellowFrom < redFrom ? { setting: { yellowFrom, redFrom } } : { notBelow: true };
}
