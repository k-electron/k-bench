import { type MouseEvent, useRef, useState } from "react";
import { ApiError } from "@/api";
import { useActions } from "@/useAppState";
import { useSettings } from "@/useSettings";
import {
  CONTEXT_USED_TOKENS,
  type ContextUsedSetting,
  checkContextUsed,
  DEFAULT_SETTINGS,
} from "../../../src/shared/settings.ts";
import { Button } from "./ui/button";
import { Field, FieldError, FieldLabel } from "./ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "./ui/input-group";

type Name = keyof ContextUsedSetting;

const FIELDS: ReadonlyArray<{ name: Name; label: string }> = [
  { name: "yellowFrom", label: "Yellow from" },
  { name: "redFrom", label: "Red from" },
];

const NOT_A_COUNT = `Enter a whole number from ${(CONTEXT_USED_TOKENS.min / 1000).toLocaleString("en-US")} to ${(CONTEXT_USED_TOKENS.max / 1000).toLocaleString("en-US")}.`;
const NOT_BELOW = "Yellow must be below red.";

/** A token count as its field shows it, in thousands. */
const inThousands = (tokens: number) => String(tokens / 1000);

/** The tokens typed into a field in thousands, or NaN unless it is a whole number. */
const typedTokens = (text: string) =>
  /^\s*\d+\s*$/.test(text) ? Number(text) * 1000 : Number.NaN;

/** The Settings page, which fills the main area. Its title is in the top bar. */
export function SettingsPage() {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-4">
      <ContextUsedSection />
    </div>
  );
}

/**
 * When Context used turns yellow and red. There is no Save button: pressing Enter in a field,
 * or leaving it, saves the pair once the two fit each other, and until then keeps what was
 * typed, so both can be moved in either order. A field with nothing unsaved in it shows the
 * value in force, so a change from another Device reaches it. Typing not saved goes with the
 * page.
 */
function ContextUsedSection() {
  const saved = useSettings().contextUsed;
  const actions = useActions();
  /** What has been typed and not saved. */
  const [typed, setTyped] = useState<Partial<Record<Name, string>>>({});
  const [errors, setErrors] = useState<Partial<Record<Name, string>>>({});
  /** Why the last save or reset failed. */
  const [failure, setFailure] = useState<string>();
  /** The pair the Host will hold once the last change sent lands, while one is on its way. */
  const pending = useRef<ContextUsedSetting>(undefined);
  /** The changes sent so far, so each goes after the one before and they land in order. */
  const changes = useRef<Promise<unknown>>(Promise.resolve());

  const shown = (name: Name) => typed[name] ?? inThousands(saved[name]);

  /** The pair as the fields have it, over `base` where nothing is typed. */
  const typedPair = (base: ContextUsedSetting) => ({
    yellowFrom:
      typed.yellowFrom === undefined ? base.yellowFrom : typedTokens(typed.yellowFrom),
    redFrom: typed.redFrom === undefined ? base.redFrom : typedTokens(typed.redFrom),
  });

  /** Makes a change that leaves `next` in force, and says whether the Host took it. */
  const send = async (next: ContextUsedSetting, change: () => Promise<void>) => {
    pending.current = next;
    const sent = changes.current.then(async () => {
      setFailure(undefined);
      try {
        await change();
        return true;
      } catch (error) {
        setFailure(
          error instanceof ApiError ? error.message : "Couldn't save. Try again.",
        );
        return false;
      }
    });
    changes.current = sent;
    const took = await sent;
    if (pending.current === next) pending.current = undefined;
    return took;
  };

  /** Saves the pair, if `field` has unsaved typing and the two values can be saved. */
  const commit = async (field: Name) => {
    if (typed[field] === undefined) return;
    const next = pending.current ?? saved;
    const checked = checkContextUsed(typedPair(next));
    if ("notTokens" in checked) {
      setErrors(Object.fromEntries(checked.notTokens.map((name) => [name, NOT_A_COUNT])));
      return;
    }
    if ("notBelow" in checked) {
      // Beside the field just typed in, which is the one at fault.
      setErrors({ [field]: NOT_BELOW });
      return;
    }
    setErrors({});
    const committed = typed;
    /** Lets the fields show the value in force again, unless typed in since. */
    const forget = () =>
      setTyped((now) =>
        Object.fromEntries(
          Object.entries(now).filter(([name, text]) => committed[name as Name] !== text),
        ),
      );
    const { setting } = checked;
    // What is already in force, or on its way, isn't sent: leaving a field after Enter sends
    // nothing, and retyping a default chooses nothing.
    if (setting.yellowFrom === next.yellowFrom && setting.redFrom === next.redFrom) {
      if (!pending.current) {
        setFailure(undefined);
        forget();
      }
      return;
    }
    if (await send(setting, () => actions.saveContextUsedSetting(setting))) forget();
  };

  const reset = () => {
    setTyped({});
    setErrors({});
    void send({ ...DEFAULT_SETTINGS.contextUsed }, actions.resetContextUsedSetting);
  };

  /** Whether the two still don't fit, which a change from another Device can put right. */
  const stillNotBelow = "notBelow" in checkContextUsed(typedPair(saved));

  return (
    <section
      aria-labelledby="settings-context-used"
      className="flex max-w-sm flex-col gap-4"
    >
      <h2 id="settings-context-used" className="text-sm font-medium">
        Context used
      </h2>
      {FIELDS.map(({ name, label }) => {
        const id = `settings-context-used-${name}`;
        const error =
          errors[name] === NOT_BELOW && !stillNotBelow ? undefined : errors[name];
        return (
          <Field key={name} data-invalid={error !== undefined} className="gap-1.5">
            <FieldLabel htmlFor={id}>{label}</FieldLabel>
            {/* Important, since a vertical Field stretches its children. */}
            <InputGroup className="w-40!">
              <InputGroupInput
                id={id}
                // Not a number field, which drops what it can't read, so the owner couldn't
                // see what to fix.
                type="text"
                inputMode="numeric"
                autoComplete="off"
                className="tabular-nums"
                value={shown(name)}
                aria-invalid={error !== undefined}
                aria-describedby={`${id}-unit${error === undefined ? "" : ` ${id}-error`}`}
                onChange={(event) => {
                  const text = event.target.value;
                  setTyped((now) => ({ ...now, [name]: text }));
                  // What was said of this value, or of the pair, no longer holds.
                  setErrors((now) =>
                    Object.fromEntries(
                      Object.entries(now).filter(
                        ([other, said]) => other !== name && said !== NOT_BELOW,
                      ),
                    ),
                  );
                }}
                onBlur={() => void commit(name)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void commit(name);
                }}
              />
              <InputGroupAddon align="inline-end">
                <InputGroupText id={`${id}-unit`}>k tokens</InputGroupText>
              </InputGroupAddon>
            </InputGroup>
            {error !== undefined && <FieldError id={`${id}-error`}>{error}</FieldError>}
          </Field>
        );
      })}
      {failure !== undefined && <FieldError>{failure}</FieldError>}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="self-start"
        // Pressing it must not leave the field, which would save what was typed first.
        onMouseDown={(event: MouseEvent) => event.preventDefault()}
        onClick={reset}
      >
        Reset to defaults
      </Button>
    </section>
  );
}
