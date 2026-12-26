import {
  ArrowUpIcon,
  CornerUpLeftIcon,
  SquareIcon,
  SquareTerminalIcon,
  TerminalIcon,
} from "lucide-react";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { isMessage } from "../../../src/shared/chat-protocol.ts";
import { useDraft } from "../paneChat";
import { isTouch } from "../touch";
import { IconButton } from "./IconButton";
import { Button } from "./ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupTextarea,
} from "./ui/input-group";
import { Kbd } from "./ui/kbd";
import { Popover, PopoverAnchor, PopoverContent } from "./ui/popover";

/** How long Send is held to open its menu. */
const HOLD_MS = 450;
/** How long after sending Stop, which takes Send's place, ignores a second click meant for it. */
const DOUBLE_CLICK_MS = 500;

// Pressing a button must not take focus from the input, or the on-screen keyboard closes.
const keepFocus = (event: { preventDefault: () => void }) => event.preventDefault();

/**
 * The send button. Held, or right-clicked, it opens a small menu with the other thing to do
 * with the text: finish it in the terminal.
 */
function SendButton({
  disabled,
  onSend,
  onEdit,
  onMenuClosed,
}: {
  disabled: boolean;
  onSend: () => void;
  onEdit: () => void;
  onMenuClosed: () => void;
}) {
  const [menu, setMenu] = useState(false);
  const holding = useRef<ReturnType<typeof setTimeout>>(undefined);
  // The press that opened the menu ends in a click, which isn't one on Send.
  const held = useRef(false);
  const release = () => clearTimeout(holding.current);
  useEffect(() => () => clearTimeout(holding.current), []);

  return (
    <Popover open={menu} onOpenChange={setMenu}>
      <PopoverAnchor asChild>
        <span className="inline-flex">
          <IconButton
            label="Send"
            tooltip={
              <span className="flex items-center gap-1.5">
                Send · hold for more <Kbd>⏎</Kbd>
              </span>
            }
            untold={menu}
            variant="default"
            aria-haspopup="dialog"
            disabled={disabled}
            className="size-8 touch-manipulation rounded-full text-primary-foreground select-none [-webkit-touch-callout:none] hover:text-primary-foreground pointer-coarse:size-9"
            onMouseDown={keepFocus}
            onPointerDown={(event) => {
              held.current = false;
              if (event.button !== 0) return;
              release();
              holding.current = setTimeout(() => {
                held.current = true;
                setMenu(true);
              }, HOLD_MS);
            }}
            onPointerUp={release}
            onPointerLeave={release}
            onPointerCancel={release}
            onContextMenu={(event) => {
              event.preventDefault();
              release();
              held.current = true;
              setMenu(true);
            }}
            onClick={() => {
              if (held.current) held.current = false;
              else onSend();
            }}
          >
            <ArrowUpIcon />
          </IconButton>
        </span>
      </PopoverAnchor>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        aria-label="More ways to send"
        className="w-auto rounded-xl p-1 shadow-xl"
        // The input keeps the keyboard; on touch, losing it would close the on-screen one.
        onOpenAutoFocus={(event) => {
          if (isTouch()) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onMenuClosed();
        }}
      >
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start gap-2 font-normal pointer-coarse:h-11"
          onMouseDown={keepFocus}
          onClick={() => {
            setMenu(false);
            onEdit();
          }}
        >
          <TerminalIcon />
          Edit in terminal
          <Kbd className="ml-4 pointer-coarse:hidden">⌘⇧⏎</Kbd>
        </Button>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The Chat's input. On a computer Enter sends and Shift+Enter starts a new line; by touch
 * Enter starts one, and only Send sends. Cmd+Enter sends everywhere. While Claude works and
 * there is nothing to send, Send is Stop. What is written is kept until it is sent.
 */
export function ChatComposer({
  input,
  sessionId,
  sessionName,
  working,
  connected,
  reconnecting,
  takesKeyboard,
  problem,
  onSend,
  onEdit,
  onStop,
}: {
  input: RefObject<HTMLTextAreaElement | null>;
  sessionId: string;
  sessionName: string;
  /** Claude is Working, so it can be stopped. */
  working: boolean;
  /** The Chat has loaded and the server can be reached. */
  connected: boolean;
  /** The server can't be reached, and is being tried again. */
  reconnecting: boolean;
  /** Its Pane has the keyboard, so Esc is for it when nothing has focus. */
  takesKeyboard: boolean;
  /** Why the last message wasn't sent. */
  problem: string | undefined;
  onSend: (text: string) => void;
  /** Moves the text into the terminal's input instead. */
  onEdit: (text: string) => void;
  onStop: () => void;
}) {
  const [draft, setDraft] = useDraft(sessionId);
  const canSend = connected && isMessage(draft);
  const canStop = connected && working && draft === "";
  const shell = draft.startsWith("!");

  // It grows with what is written, up to its CSS maximum.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the text is what changes its height
  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [input, draft]);

  const sentAt = useRef(-Infinity);
  const send = () => {
    if (!canSend) return;
    sentAt.current = performance.now();
    onSend(draft);
  };
  const edit = () => {
    if (canSend) onEdit(draft);
  };

  // Esc stops Claude from anywhere in the Chat, and after a click on its text, which leaves
  // nothing focused. Held, it is one press.
  const stop = useRef(onStop);
  stop.current = onStop;
  useEffect(() => {
    if (!canStop) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      if (event.repeat || event.defaultPrevented) return;
      const { target } = event;
      const inChat =
        target instanceof Node && input.current?.closest("section")?.contains(target);
      if (!inChat && !(takesKeyboard && target === document.body)) return;
      event.preventDefault();
      stop.current();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [input, canStop, takesKeyboard]);

  return (
    <div className="flex flex-col gap-1.5">
      {problem !== undefined && (
        <p role="alert" className="px-1 text-xs text-destructive">
          {problem}. Your message is still here.
        </p>
      )}
      <InputGroup
        className={cn(
          // The notes take a line of their own, over the text with its button beside it.
          "flex-row! flex-wrap items-end rounded-3xl bg-card shadow-lg",
          shell &&
            "border-status-waiting/60 has-[[data-slot=input-group-control]:focus-visible]:border-status-waiting has-[[data-slot=input-group-control]:focus-visible]:ring-status-waiting/30",
        )}
      >
        {(shell || reconnecting) && (
          <InputGroupAddon align="block-start" className="px-4 pb-0">
            {shell && (
              <InputGroupText className="text-xs text-status-waiting">
                <TerminalIcon /> Runs in shell
              </InputGroupText>
            )}
            {reconnecting && (
              <InputGroupText role="status" className="text-xs">
                reconnecting…
              </InputGroupText>
            )}
          </InputGroupAddon>
        )}
        <InputGroupTextarea
          ref={input}
          data-chat-input
          aria-label={`Message ${sessionName}`}
          placeholder={working ? "Message Claude while it works" : "Message Claude"}
          rows={1}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            // The Enter that commits a composition isn't one to send with; WebKit can report
            // it after the composition ended, as key code 229.
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            const command = event.metaKey || event.ctrlKey;
            if (event.key === "Enter" && command && event.shiftKey) {
              event.preventDefault();
              edit();
            } else if (
              event.key === "Enter" &&
              (command || (!event.shiftKey && !event.altKey && !isTouch()))
            ) {
              event.preventDefault();
              send();
            }
          }}
          // 16px by touch, or an iPhone or iPad zooms the page in on it.
          className="field-sizing-fixed max-h-[min(14rem,35dvh)] min-h-0 overflow-y-auto py-3 pr-2 pl-4 chat-scroller pointer-coarse:text-base"
        />
        <InputGroupAddon align="inline-end" className="p-1.5 has-[>button]:mr-0">
          {working && draft === "" ? (
            <InputGroupButton
              aria-label="Stop"
              title="Stop Claude (Esc)"
              variant="secondary"
              size="icon-sm"
              disabled={!connected}
              className="rounded-full pointer-coarse:size-9"
              onMouseDown={keepFocus}
              onClick={() => {
                if (performance.now() - sentAt.current > DOUBLE_CLICK_MS) onStop();
              }}
            >
              <SquareIcon className="fill-current" />
            </InputGroupButton>
          ) : (
            <SendButton
              disabled={!canSend}
              onSend={send}
              onEdit={edit}
              onMenuClosed={() => input.current?.focus()}
            />
          )}
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}

/** In place of the input, while Claude Code needs its own keys: the way back to it. */
export function ReturnToTerminal({
  reason,
  onReturn,
}: {
  /** Why, when it is known. */
  reason: string | undefined;
  onReturn: () => void;
}) {
  return (
    <div className="flex flex-col items-center gap-2 py-1">
      {reason !== undefined && (
        <p role="status" className="text-sm text-status-waiting">
          {reason}
        </p>
      )}
      <Button className="h-11 w-full max-w-sm rounded-full" onClick={onReturn}>
        {reason === undefined ? <SquareTerminalIcon /> : <CornerUpLeftIcon />}
        Return to terminal
      </Button>
    </div>
  );
}
