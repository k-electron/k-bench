import { MessageSquareIcon, SquareTerminalIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { WorkspaceState } from "../../../src/shared/state-protocol.ts";
import type { PaneView } from "../panes";
import { typingFocused } from "../useKeyboardUp";
import { Chat } from "./Chat";
import { MissingPane } from "./MissingPane";
import { Pane } from "./Pane";
import { TypingKeys } from "./TypingKeys";
import { Button } from "./ui/button";

/**
 * What a Pane shows, in both layouts: its Session's terminal, or why it has none, and over
 * it, for a Claude Session, its Chat, with the floating button at the top right that switches
 * between them. The terminal stays as it is underneath, attached and the same size, so
 * switching redraws nothing. `below` is drawn under the terminal and covered with it: the
 * Phone layout's Extra keys.
 */
export function PaneStack({
  pane,
  workspace,
  workspaces,
  keyboardUp = false,
  below,
}: {
  pane: PaneView;
  /** The Workspace its Session belongs to. */
  workspace: WorkspaceState;
  /** Every Workspace, for the folder picker of a Missing one's Change folder. */
  workspaces: WorkspaceState[];
  /** The on-screen keyboard is up, so the terminal has its few extra keys over it. */
  keyboardUp?: boolean;
  below?: ReactNode;
}) {
  const { session, chat, shows } = pane;
  const stack = useRef<HTMLDivElement>(null);
  // The Session whose Chat has been opened here, which stays drawn behind the terminal.
  const [opened, setOpened] = useState<string>();
  useEffect(() => {
    if (chat.open) setOpened(session?.id);
  }, [chat.open, session?.id]);
  if (!session) return null;

  /**
   * Switches view. The on-screen keyboard stays up if it was: focus moves within the owner's
   * tap, before the browser sees it gone.
   */
  const show = (open: boolean) => {
    const typing = typingFocused();
    flushSync(() => chat.setOpen(open));
    if (!typing) return;
    stack.current
      ?.querySelector<HTMLElement>(open ? "[data-chat-input]" : ".xterm textarea")
      ?.focus();
  };

  return (
    <div ref={stack} className="relative flex h-full min-h-0 flex-1 flex-col">
      <div inert={chat.open} className="flex min-h-0 flex-1 flex-col">
        <div className="relative min-h-0 flex-1">
          {shows === "missing" ? (
            <MissingPane workspace={workspace} workspaces={workspaces} />
          ) : (
            <Pane key={session.id} pane={pane} />
          )}
        </div>
        {below}
      </div>
      {(chat.open || opened === session.id) && (
        <Chat
          key={session.id}
          session={session}
          shows={shows}
          shown={chat.open}
          takesKeyboard={pane.chatKeyboard}
          onTerminal={() => show(false)}
        />
      )}
      {/* Its gaps let touches through to what is under it. */}
      <div className="pointer-events-none absolute top-1 right-1 z-20 flex flex-col items-end gap-1">
        {keyboardUp && !chat.open && <TypingKeys />}
        {chat.offered && (
          <Button
            variant="secondary"
            size="sm"
            className="pointer-events-auto mt-1 mr-1 rounded-full border bg-secondary/80 shadow-md backdrop-blur-sm pointer-coarse:h-9"
            // Pressing it must not take focus, or the on-screen keyboard closes.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => show(!chat.open)}
          >
            {chat.open ? <SquareTerminalIcon /> : <MessageSquareIcon />}
            {chat.open ? "Terminal" : "Chat"}
          </Button>
        )}
      </div>
    </div>
  );
}
