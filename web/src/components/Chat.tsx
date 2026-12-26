import { ArrowDownIcon, XIcon } from "lucide-react";
import {
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";
import type { SessionState } from "../../../src/shared/state-protocol.ts";
import { ApiError, api } from "../api";
import { type ChatView, type KeyedTurn, useChat } from "../chatConnection";
import { dismiss, type SentMessage, sendMessage, useOutbox } from "../chatOutbox";
import { blocksOf, currentStep, waitingFor } from "../chatSteps";
import { returnToDraft, useDraft } from "../paneChat";
import type { PaneShows } from "../panes";
import { loadReading } from "../preloadReading";
import { TERMINAL_BACKGROUND } from "../terminalLook";
import { isTouch } from "../touch";
import { useKeptPlace } from "../useKeptPlace";
import { ChatComposer, ReturnToTerminal } from "./ChatComposer";
import { ChatItemView, OwnerMessage } from "./ChatItem";
import { ChatSteps } from "./ChatSteps";
import { IconButton } from "./IconButton";
import { PaneNotice, RestartButton } from "./Pane";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Marker, MarkerContent, MarkerIcon } from "./ui/marker";
import { Spinner } from "./ui/spinner";

/** What a Chat says instead of turns, by why it has none. */
const NOTICES: Record<Exclude<ChatView["status"], "ok" | "loading">, string> = {
  restart: "Restart this Session to see its Chat.",
  shell: "A shell has no Chat.",
  unreadable: "This Chat's file can't be read.",
  changed: "This Chat changed; reload the page.",
};

/** One turn. `live` is whether Claude is still at it. */
const Turn = memo(function Turn({ turn, live }: { turn: KeyedTurn; live: boolean }) {
  const blocks = blocksOf(turn.items);
  return (
    <div data-turn className="flex flex-col gap-2">
      {blocks.map((block, index) => (
        // A turn is only ever added to, so where a block starts is its own. Each is wrapped,
        // so the reader's place can hold on to it.
        <div key={block.at} className="min-w-0">
          {block.kind === "item" ? (
            <ChatItemView item={block.item} />
          ) : (
            <ChatSteps steps={block.steps} live={live && index === blocks.length - 1} />
          )}
        </div>
      ))}
    </div>
  );
});

/** Whether the turn's last block already says what Claude is doing now. */
function saysWhatIsDone(turn: KeyedTurn | undefined): boolean {
  const last = turn && blocksOf(turn.items).at(-1);
  return last?.kind === "steps" && currentStep(last.steps) !== undefined;
}

/** A message the owner sent that the conversation doesn't show yet. */
function Sent({ sent, onDismiss }: { sent: SentMessage; onDismiss: () => void }) {
  return (
    <OwnerMessage
      parts={[{ kind: "text", text: sent.text }]}
      faded
      note={
        sent.unconfirmed && (
          <>
            <span role="status" className="text-status-waiting">
              Not confirmed · check the terminal
            </span>
            <IconButton label="Dismiss" className="size-6" onClick={onDismiss}>
              <XIcon />
            </IconButton>
          </>
        )
      }
    />
  );
}

/**
 * A Claude Session's Chat, covering its terminal, which stays attached underneath: the
 * conversation as Claude Code writes it, and an input that types into the terminal. Once
 * opened it stays drawn while its Pane shows the Session, so switching back finds it as it
 * was; `shown` says whether it is in front.
 */
export function Chat({
  session,
  shows,
  shown,
  takesKeyboard,
  onTerminal,
}: {
  session: SessionState;
  /** What its Pane shows underneath: whether the Session runs, or why not. */
  shows: PaneShows;
  shown: boolean;
  /** Its input should have the keyboard, and take it by itself. */
  takesKeyboard: boolean;
  /** Shows the terminal instead. */
  onTerminal: () => void;
}) {
  const chat = useChat(session.id, shown);
  const outbox = useOutbox(session.id, chat);
  const [, setDraft] = useDraft(session.id);
  const input = useRef<HTMLTextAreaElement>(null);
  const [problem, setProblem] = useState<string>();
  const working = session.activity === "working";

  // When Markdown and highlighting load: preloadReading.ts.
  useEffect(loadReading, []);

  const ready = chat.status !== "restart" && (chat.input?.ready ?? true);
  const composing = shows === "terminal" && ready;
  useEffect(() => {
    // By touch it would bring up the on-screen keyboard, which carries over from the terminal
    // instead (`PaneStack`).
    if (!shown || !takesKeyboard || !composing || isTouch()) return;
    // Coming back once the terminal is done with, it takes the keyboard only if nothing has it.
    const { activeElement } = document;
    const elsewhere = activeElement?.closest(
      "input, textarea, [role=dialog], [role=menu]",
    );
    if (!elsewhere || elsewhere.closest(".xterm")) input.current?.focus();
  }, [shown, takesKeyboard, composing]);

  const scroller = useRef<HTMLDivElement>(null);
  const place = useKeptPlace(scroller);

  const send = async (text: string) => {
    setProblem(undefined);
    setDraft("");
    place.toLatest();
    setProblem(await sendMessage(session.id, chat, text));
  };
  const edit = async (text: string) => {
    setProblem(undefined);
    setDraft("");
    try {
      await api.sendToChat(session.id, { text, how: "edit" });
      onTerminal();
    } catch (error) {
      returnToDraft(session.id, text);
      setProblem(
        error instanceof ApiError ? error.message : "The server can't be reached",
      );
    }
  };
  const stopping = useRef(false);
  const stop = async () => {
    if (stopping.current) return;
    stopping.current = true;
    // Refused when Claude had just finished, which the Session's state is about to show.
    await api.stopClaude(session.id).catch(() => {});
    stopping.current = false;
  };

  let footer: ReactNode;
  if (shows === "missing") {
    footer = <Closing>This Workspace's folder is missing.</Closing>;
  } else if (shows === "restart") {
    footer = (
      <Closing>
        {session.name} is Stopped.
        <RestartButton session={session} className="h-11 w-full max-w-sm rounded-full" />
      </Closing>
    );
  } else if (shows === "waiting") {
    footer = (
      <Closing>
        <Spinner aria-label="Starting" />
      </Closing>
    );
  } else if (composing) {
    footer = (
      <ChatComposer
        input={input}
        sessionId={session.id}
        sessionName={session.name}
        working={working}
        connected={chat.connected && chat.status !== "loading"}
        reconnecting={chat.lost}
        takesKeyboard={takesKeyboard}
        problem={problem}
        onSend={(text) => void send(text)}
        onEdit={(text) => void edit(text)}
        onStop={() => void stop()}
      />
    );
  } else {
    const waiting = chat.input?.ready === false && chat.input.waiting;
    const items = chat.live.at(-1)?.items ?? [];
    footer = (
      <ReturnToTerminal
        reason={waiting ? waitingFor(items) : undefined}
        onReturn={onTerminal}
      />
    );
  }

  return (
    <section
      aria-label={`Chat ${session.name}`}
      inert={!shown}
      className={cn("absolute inset-0 z-10 flex flex-col text-sm", !shown && "invisible")}
      style={{ backgroundColor: TERMINAL_BACKGROUND }}
    >
      <Conversation
        chat={chat}
        outbox={outbox}
        sessionId={session.id}
        working={working}
        scroller={scroller}
        place={place}
      />
      <div className="shrink-0 px-3 pb-3">
        <div className="mx-auto w-full max-w-3xl">{footer}</div>
      </div>
    </section>
  );
}

/** In place of the input, when nothing can be sent. */
function Closing({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 py-1 text-center text-muted-foreground">
      {children}
    </div>
  );
}

/** The conversation, scrolling, with what was sent and what Claude is doing at its end. */
function Conversation({
  chat,
  outbox,
  sessionId,
  working,
  scroller,
  place,
}: {
  chat: ChatView & { loadEarlier: () => void };
  outbox: readonly SentMessage[];
  sessionId: string;
  working: boolean;
  scroller: RefObject<HTMLDivElement | null>;
  place: ReturnType<typeof useKeptPlace>;
}) {
  const { earlier, live, queued, loadEarlier, earlierFailed, conversation } = chat;
  const { atLatest, keep, toLatest, onPress, onScroll } = place;

  // Another conversation is read from its end, as a Chat opens.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another conversation is what asks for it
  useLayoutEffect(toLatest, [conversation, toLatest]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: anything new may move the turns
  useLayoutEffect(keep, [earlier, live, queued, outbox, working, keep]);
  // How far the turns went when the reader left the latest one, to tell whether there is more
  // since.
  const end = `${conversation} ${live.length} ${live.at(-1)?.items.length}`;
  const [leftAt, setLeftAt] = useState(end);
  if (atLatest && leftAt !== end) setLeftAt(end);

  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!scroller.current || !content.current) return;
    const observer = new ResizeObserver(keep);
    observer.observe(scroller.current);
    observer.observe(content.current);
    return () => observer.disconnect();
  }, [scroller, keep]);

  // Scrolling to within a screen of the top loads the turns before, until the first turn.
  // Observing again after each page checks again, in case the page added didn't fill it.
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!scroller.current || !sentinel.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadEarlier();
      },
      { root: scroller.current, rootMargin: "100% 0px 0px 0px" },
    );
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [scroller, loadEarlier]);

  // After the turns before failed to load, any move up asks again: a scroll up, or a wheel
  // or a drag up at the top, where nothing scrolls.
  const movedUp = useCallback(() => {
    if (earlierFailed) loadEarlier();
  }, [earlierFailed, loadEarlier]);
  const lastTop = useRef(0);
  const touchY = useRef<number | null>(null);

  const last = live.at(-1);
  const nothing =
    earlier.length + live.length + queued.length + outbox.length === 0 && !working;

  return (
    <div className="relative min-h-0 flex-1">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: it only notes the reader's place; the controls inside are their own */}
      <div
        ref={scroller}
        className="h-full overflow-y-auto overscroll-contain chat-scroller [overflow-anchor:none]"
        onScroll={() => {
          const top = scroller.current?.scrollTop ?? 0;
          if (onScroll() && top < lastTop.current) movedUp();
          lastTop.current = top;
        }}
        onPointerDown={onPress}
        onKeyDown={onPress}
        onWheel={(event) => {
          if (event.deltaY >= 0) return;
          onPress();
          movedUp();
        }}
        onTouchStart={(event) => {
          touchY.current = event.touches[0]?.clientY ?? null;
        }}
        onTouchMove={(event) => {
          const y = event.touches[0]?.clientY;
          if (touchY.current !== null && y !== undefined && y > touchY.current + 8)
            movedUp();
        }}
      >
        {/* Room at the top for the button that switches to the terminal, over it. */}
        <div
          ref={content}
          className="mx-auto flex min-h-full w-full max-w-3xl flex-col gap-4 px-4 pt-12 pb-4"
        >
          {earlierFailed && (
            <p role="status" className="text-center text-xs text-muted-foreground">
              Earlier turns couldn't be loaded. Scroll up to try again.
            </p>
          )}
          {chat.before !== null && <div ref={sentinel} className="h-px shrink-0" />}
          {earlier.map((turn) => (
            <Turn key={turn.key} turn={turn} live={false} />
          ))}
          {live.map((turn) => (
            <Turn key={turn.key} turn={turn} live={working && turn === last} />
          ))}
          {queued.map(({ id, text }, at) => (
            <div key={id ?? at}>
              <OwnerMessage
                parts={[{ kind: "text", text }]}
                faded
                note={<Badge variant="outline">Queued</Badge>}
              />
            </div>
          ))}
          {outbox.map((sent) => (
            <Sent
              key={sent.id}
              sent={sent}
              onDismiss={() => dismiss(sessionId, sent.id)}
            />
          ))}
          {working && !saysWhatIsDone(last) && (
            <Marker role="status" className="text-xs">
              <MarkerIcon className="size-3">
                <Spinner className="size-3" />
              </MarkerIcon>
              <MarkerContent className="chat-shimmer">Working…</MarkerContent>
            </Marker>
          )}
        </div>
      </div>
      {chat.status === "loading" && (
        // Drawn only once the load has taken a moment, so a quick one doesn't flash it.
        <div className="pointer-events-none absolute inset-0 flex animate-in items-center justify-center fade-in-0 fill-mode-both delay-300">
          <Spinner aria-label="Loading Chat" className="size-6 text-muted-foreground" />
        </div>
      )}
      {chat.status !== "loading" && chat.status !== "ok" && (
        <div className="absolute inset-0">
          <PaneNotice>{NOTICES[chat.status]}</PaneNotice>
        </div>
      )}
      {chat.status === "ok" && nothing && (
        <div className="pointer-events-none absolute inset-0">
          <PaneNotice>No messages yet.</PaneNotice>
        </div>
      )}
      <Button
        variant="secondary"
        size="sm"
        inert={atLatest}
        className={cn(
          "absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full border shadow-md transition-[opacity,translate,visibility] duration-150",
          atLatest && "invisible translate-y-2 opacity-0",
        )}
        onMouseDown={(event) => event.preventDefault()}
        onClick={toLatest}
      >
        <ArrowDownIcon />
        {leftAt === end ? "Latest" : "New messages"}
      </Button>
    </div>
  );
}
