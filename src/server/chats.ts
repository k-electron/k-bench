import { setTimeout as sleep } from "node:timers/promises";
import {
  type ChatChange,
  type ChatInput,
  type ChatMessage,
  type ChatPage,
  isMessage,
  type SendRequest,
  typeable,
} from "../shared/chat-protocol.ts";
import { ConversationFollower, readPageBefore } from "./chat-pages.ts";
import { type PromptBox, promptBox } from "./claude-screen.ts";
import { INTERRUPT, STASH, sendingOf, typingOf } from "./claude-typing.ts";
import { type Service, ServiceError } from "./service.ts";
import {
  ACTIVITY_PANE_OPTIONS,
  type ClaudeSessionStates,
  isWaiting,
  isWorking,
} from "./session-states.ts";
import type { TmuxDriver } from "./tmux.ts";

/** How often an open Chat looks for what is new. */
const LOOK_MS = 300;
/** How many looks in a row must find no prompt box, which a redraw can hide for one. */
const LOOKS_BEFORE_TAKEN = 2;
/** How long sending waits to look again when it finds no prompt box. */
const LOOK_AGAIN_MS = 150;
/**
 * How long after interrupting Claude another interrupt does nothing. Claude Code takes a
 * second Esc as a key of its own, which clears what the owner had typed in the terminal, and
 * the state says Working until the Chat has read of the first.
 */
const STOP_AGAIN_MS = 1_000;

/** What a Session's Claude Code shows: the prompt box, if it takes a message now. */
interface Terminal {
  box: PromptBox | undefined;
  waiting: boolean;
  working: boolean;
}

/**
 * Every Chat: reading a Claude Session's conversation from its transcript file, and sending
 * to it by typing into its terminal (ADR-0013).
 */
export class Chats {
  private readonly tmux: TmuxDriver;
  private readonly service: Service;
  private readonly states: ClaudeSessionStates;
  /** Per Session being typed into, the last of what is to be typed. */
  private readonly typing = new Map<string, Promise<unknown>>();
  /** When each Session was last interrupted, by `performance.now()`. */
  private readonly stopped = new Map<string, number>();

  constructor(tmux: TmuxDriver, service: Service, states: ClaudeSessionStates) {
    this.tmux = tmux;
    this.service = service;
    this.states = states;
  }

  /** The Chat's latest page, or the one before the cursor `before`. */
  async page(sessionId: string, before?: string): Promise<ChatPage> {
    const file = this.service.chatFile(sessionId);
    if ("status" in file) return file;
    if (before !== undefined) return readPageBefore(file.path, before);
    const read = await new ConversationFollower(file.path).read();
    return read.kind === "page" ? read.page : { status: "unreadable" };
  }

  /**
   * Types the message into the Session's prompt box and, to `send` it, presses Enter. The
   * screen is read just before: with anything else there, nothing is typed. Text the owner
   * left in the box is put aside while a message is sent, and comes back.
   */
  async send(sessionId: string, { text, how }: SendRequest): Promise<void> {
    const message = typeable(text);
    if (message.trim() === "" || (how === "send" && !isMessage(message))) {
      throw new ServiceError("invalid", "There is nothing to send");
    }
    await this.inTurn(sessionId, async () => {
      const { box, waiting } = await this.lookTwice(sessionId);
      if (!box || box.shell || waiting) {
        throw new ServiceError("conflict", "Claude Code isn't taking a message now");
      }
      // Claude Code keeps only one text aside, and would forget the first.
      if (how === "send" && box.draft && box.stashed) {
        throw new ServiceError(
          "conflict",
          "The terminal holds unsent text and more put aside; send or clear it there first",
        );
      }
      const keys =
        how === "edit"
          ? typingOf(message)
          : (box.draft ? STASH : "") + sendingOf(message);
      await this.tmux.type(sessionId, keys);
      // It may start a turn, which is another to interrupt.
      if (how === "send") this.stopped.delete(sessionId);
    });
  }

  /** Interrupts Claude, if it is Working and nothing but the prompt box would take the key. */
  async stop(sessionId: string): Promise<void> {
    await this.inTurn(sessionId, async () => {
      const since = performance.now() - (this.stopped.get(sessionId) ?? -Infinity);
      if (since < STOP_AGAIN_MS) return;
      const { box, working } = await this.lookTwice(sessionId);
      if (!box || !working) throw new ServiceError("conflict", "Claude isn't working");
      await this.tmux.type(sessionId, INTERRUPT);
      this.stopped.set(sessionId, performance.now());
    });
  }

  /** Opens a Chat, calling `tell` with everything its viewer is to know until closed. */
  open(sessionId: string, from: string | undefined, viewer: ChatViewer): OpenChat {
    return new OpenChat(sessionId, from, viewer, {
      file: () => this.service.chatFile(sessionId),
      input: async () => {
        const { box, waiting } = await this.look(sessionId);
        const ready = box !== undefined && !box.shell && !waiting;
        return ready ? { ready } : { ready, waiting };
      },
      turn: (turn) => this.states.conversationShows(sessionId, turn),
    });
  }

  /** What Claude Code shows, looking again if a redraw may have hidden its prompt box. */
  private async lookTwice(sessionId: string): Promise<Terminal> {
    const first = await this.look(sessionId);
    if (first.box) return first;
    await sleep(LOOK_AGAIN_MS);
    return this.look(sessionId);
  }

  private async look(sessionId: string): Promise<Terminal> {
    const file = this.service.chatFile(sessionId);
    const screen = await this.tmux.screen(sessionId, ACTIVITY_PANE_OPTIONS);
    const isShell = "status" in file && file.status === "shell";
    if (!screen || isShell) return { box: undefined, waiting: false, working: false };
    return {
      box: promptBox(screen),
      waiting: isWaiting(screen.options),
      working: isWorking(screen.options),
    };
  }

  /** Runs `type` once everything already being typed into the Session is in. */
  private async inTurn(sessionId: string, type: () => Promise<void>): Promise<void> {
    const before = this.typing.get(sessionId) ?? Promise.resolve();
    const mine = before.then(type, type);
    const settled = mine.catch(() => undefined);
    this.typing.set(sessionId, settled);
    try {
      await mine;
    } finally {
      if (this.typing.get(sessionId) === settled) this.typing.delete(sessionId);
    }
  }
}

/** Who an open Chat is for. */
interface ChatViewer {
  tell(message: ChatMessage): void;
  /** The Session was deleted. */
  end(): void;
}

/** What an open Chat asks of the Session it is on. */
interface ChatSource {
  file(): { path: string } | { status: "shell" | "restart" };
  input(): Promise<ChatInput>;
  /** The conversation shows a change to Claude's turn that no hook tells of. */
  turn(turn: "started" | "interrupted"): Promise<void>;
}

/**
 * One viewer's open Chat. Claude Code announces neither what it writes nor what it draws, so
 * this looks at both again and again, and tells the viewer what is new.
 */
export class OpenChat {
  private readonly viewer: ChatViewer;
  private readonly source: ChatSource;
  /** Where the viewer's own page starts, until the first page is read. */
  private from: string | undefined;
  private follower: ConversationFollower | undefined;
  /** What was last told, as JSON, for each thing told only when it changes. */
  private readonly told = new Map<ChatMessage["type"], string>();
  private looksTaken = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  /** The last look failed, which is logged once until one doesn't. */
  private failing = false;
  private looking: Promise<void>;
  private readonly sessionId: string;

  constructor(
    sessionId: string,
    from: string | undefined,
    viewer: ChatViewer,
    source: ChatSource,
  ) {
    this.sessionId = sessionId;
    this.from = from;
    this.viewer = viewer;
    this.source = source;
    this.looking = this.lookAgain();
  }

  /** Stops looking; resolves once a look under way has ended. */
  close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.timer);
    return this.looking;
  }

  private async lookAgain(): Promise<void> {
    try {
      await this.lookAtConversation();
      await this.lookAtInput();
      this.failing = false;
    } catch (error) {
      if (this.closed) return;
      if (error instanceof ServiceError && error.kind === "not_found") {
        this.closed = true;
        this.viewer.end();
        return;
      }
      if (!this.failing) {
        console.error(`could not follow the Chat of Session ${this.sessionId}`, error);
      }
      this.failing = true;
    }
    if (this.closed) return;
    this.timer = setTimeout(() => {
      this.looking = this.lookAgain();
    }, LOOK_MS);
    this.timer.unref();
  }

  private async lookAtConversation(): Promise<void> {
    const file = this.source.file();
    if ("status" in file) {
      this.follower = undefined;
      this.tellIfNew({ type: "page", page: file, resumed: false });
      return;
    }
    // Another conversation, as after `/clear`, is another file.
    if (this.follower?.path !== file.path) {
      this.follower = new ConversationFollower(file.path, this.from);
      this.from = undefined;
    }
    const read = await this.follower.read();
    if (read.kind === "page") {
      this.told.delete("page");
      this.tell({ type: "page", page: read.page, resumed: read.resumed });
    }
    const { builder } = this.follower;
    if (read.kind === "added") {
      const changes: ChatChange[] = builder.takeChanges();
      if (changes.length > 0) this.tell({ type: "changes", changes });
    }
    if (read.kind !== "nothing") {
      this.tellIfNew({ type: "queued", messages: builder.queued });
      const turn = builder.takeTurn();
      if (turn) await this.source.turn(turn);
    }
  }

  private async lookAtInput(): Promise<void> {
    const input = await this.source.input();
    this.looksTaken = input.ready ? 0 : this.looksTaken + 1;
    const first = !this.told.has("input");
    if (input.ready || first || this.looksTaken >= LOOKS_BEFORE_TAKEN) {
      this.tellIfNew({ type: "input", input });
    }
  }

  private tellIfNew(message: ChatMessage): void {
    const json = JSON.stringify(message);
    if (this.told.get(message.type) === json) return;
    this.told.set(message.type, json);
    this.tell(message);
  }

  private tell(message: ChatMessage): void {
    if (!this.closed) this.viewer.tell(message);
  }
}
