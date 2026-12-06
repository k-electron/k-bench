import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ScrollTextIcon,
  SpellCheckIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { SessionState } from "../../../src/shared/state-protocol.ts";
import type { PaneTranscript } from "../panes";
import {
  setSmartTyping,
  useSmartTypingChoice,
  useSmartTypingOffered,
} from "../smartTyping";
import { KEYS, sendKey, toggleCtrl, useCtrlArmed } from "../terminalInput";
import { Button } from "./ui/button";
import { ButtonGroup } from "./ui/button-group";
import { Toggle } from "./ui/toggle";

// Pressing a key must not take focus from the terminal, or the on-screen keyboard closes.
const keepFocus = (event: { preventDefault: () => void }) => event.preventDefault();

const KEY = "h-10 min-w-0 px-0";
// Ctrl, Smart typing and the Transcript fill with the accent while on.
const TOGGLE = cn(
  KEY,
  "data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground",
);

function Key({
  name,
  data,
  disabled,
  children,
}: {
  name: string;
  data: string;
  disabled: boolean;
  children: ReactNode;
}) {
  return (
    <Button
      variant="outline"
      aria-label={name}
      className={KEY}
      disabled={disabled}
      onMouseDown={keepFocus}
      onClick={() => sendKey(data)}
    >
      {children}
    </Button>
  );
}

/**
 * The keys a terminal needs and a phone keyboard lacks. Ctrl is one-shot: it applies to the
 * next key, whether tapped here or typed on the on-screen keyboard. A Claude Session's row
 * then has its Transcript toggle; while the Transcript is open every other key is dimmed and
 * does nothing, so none can reach a Session the owner can't see. Where Smart typing is
 * offered (an iPhone) the row ends with its switch for the Session shown.
 */
export function ExtraKeys({
  session,
  transcript,
}: {
  /** The Session on screen. */
  session: SessionState;
  /** Its Transcript, which covers the terminal while it is open. */
  transcript: PaneTranscript;
}) {
  const sessionId = session.id;
  const transcriptOpen = transcript.open;
  const ctrl = useCtrlArmed();
  const smartTypingOffered = useSmartTypingOffered();
  const smartTyping = useSmartTypingChoice(sessionId);

  return (
    <ButtonGroup
      aria-label="Extra keys"
      // Equal columns: in a flex row the icon keys' padding made them wider than the others.
      className="grid w-full shrink-0 auto-cols-fr grid-flow-col border-t bg-sidebar p-1"
    >
      <Key name="Esc" data={KEYS.esc} disabled={transcriptOpen}>
        ⎋
      </Key>
      <Key name="Tab" data={KEYS.tab} disabled={transcriptOpen}>
        ⇥
      </Key>
      <Key name="Shift Tab" data={KEYS.shiftTab} disabled={transcriptOpen}>
        ⇤
      </Key>
      <Toggle
        variant="outline"
        pressed={ctrl}
        className={TOGGLE}
        disabled={transcriptOpen}
        onMouseDown={keepFocus}
        onPressedChange={toggleCtrl}
      >
        Ctrl
      </Toggle>
      <Key name="Left" data={KEYS.left} disabled={transcriptOpen}>
        <ArrowLeftIcon />
      </Key>
      <Key name="Up" data={KEYS.up} disabled={transcriptOpen}>
        <ArrowUpIcon />
      </Key>
      <Key name="Down" data={KEYS.down} disabled={transcriptOpen}>
        <ArrowDownIcon />
      </Key>
      <Key name="Right" data={KEYS.right} disabled={transcriptOpen}>
        <ArrowRightIcon />
      </Key>
      <Key name="Enter" data={KEYS.enter} disabled={transcriptOpen}>
        ⏎
      </Key>
      {session.kind === "claude" && (
        <Toggle
          variant="outline"
          aria-label="Transcript"
          pressed={transcriptOpen}
          className={TOGGLE}
          onPressedChange={transcript.toggle}
        >
          <ScrollTextIcon />
        </Toggle>
      )}
      {smartTypingOffered && (
        <Toggle
          variant="outline"
          aria-label="Smart typing"
          pressed={smartTyping}
          className={TOGGLE}
          disabled={transcriptOpen}
          onMouseDown={keepFocus}
          onPressedChange={(on) => setSmartTyping(sessionId, on)}
        >
          <SpellCheckIcon />
        </Toggle>
      )}
    </ButtonGroup>
  );
}
