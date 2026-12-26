import { RotateCcwIcon } from "lucide-react";
import { type ComponentProps, type ReactNode, useEffect, useState } from "react";
import { useActions } from "@/useAppState";
import type { SessionState } from "../../../src/shared/state-protocol.ts";
import type { PaneView } from "../panes";
import { preloadReadingWhenIdle } from "../preloadReading";
import { TERMINAL_BACKGROUND } from "../terminalLook";
import { TerminalView } from "./TerminalView";
import { Button } from "./ui/button";

/**
 * A Session's terminal, filling one slot in the main view. A Stopped Session shows Restart in
 * its place, or nothing while it is being started, so its terminal appears as soon as it runs.
 */
export function Pane({ pane }: { pane: PaneView }) {
  const { session, shows } = pane;
  const showsClaudeTerminal = session?.kind === "claude" && shows === "terminal";
  useEffect(() => {
    if (showsClaudeTerminal) preloadReadingWhenIdle();
  }, [showsClaudeTerminal]);

  if (!session) return null;
  return (
    <section
      aria-label={`Terminal ${session.name}`}
      className="h-full min-h-0 p-2"
      style={{ backgroundColor: TERMINAL_BACKGROUND }}
    >
      {shows === "terminal" ? (
        <TerminalView
          sessionId={session.id}
          kind={session.kind}
          focused={pane.keyboard}
          takesFocus={pane.takesFocus}
          covered={pane.chat.open}
        />
      ) : (
        shows === "restart" && <RestartNotice session={session} />
      )}
    </section>
  );
}

/** Centred in a Pane, on the terminal's background: why there is no terminal, and what to do. */
export function PaneNotice({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}

/** Restart for a Stopped Session: a shell starts fresh, a Claude Session resumes. */
function RestartNotice({ session }: { session: SessionState }) {
  return (
    <PaneNotice>
      <p>{session.name} is Stopped.</p>
      <RestartButton session={session} variant="secondary" size="sm" />
    </PaneNotice>
  );
}

/** Starts a Stopped Session again. A refusal shows in the sidebar. */
export function RestartButton({
  session,
  ...rest
}: { session: SessionState } & ComponentProps<typeof Button>) {
  const actions = useActions();
  const [restarting, setRestarting] = useState(false);
  return (
    <Button
      {...rest}
      disabled={restarting}
      onClick={async () => {
        setRestarting(true);
        try {
          await actions.restartSession(session.id);
        } finally {
          setRestarting(false);
        }
      }}
    >
      <RotateCcwIcon />
      Restart
    </Button>
  );
}
