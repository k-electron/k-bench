import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { AccessGuard } from "./access-guard.ts";
import { createApp } from "./app.ts";
import { Attachments } from "./attachments.ts";
import { ChatSockets } from "./chat-sockets.ts";
import { Chats } from "./chats.ts";
import { ClaudeReportIntake, statusLineReadingsDir } from "./claude-report-intake.ts";
import type { InstanceConfig } from "./config.ts";
import { helperAccess, ownAccess } from "./directories.ts";
import { EventSockets } from "./events.ts";
import { Service } from "./service.ts";
import { SessionProgram } from "./session-program.ts";
import { ClaudeSessionStates } from "./session-states.ts";
import { StateFeed } from "./state-feed.ts";
import { Store } from "./store.ts";
import { TerminalSockets } from "./terminal.ts";
import { TmuxDriver } from "./tmux.ts";

export interface ServerOptions {
  /** Folder holding the built front end to serve. Omit to serve the API only. */
  webDir?: string;
  /**
   * How often, in milliseconds, the state feed polls for changes that nothing announces
   * (the feed's default when omitted). Tests make it long, to show that a change was pushed.
   */
  statePollMs?: number;
}

export interface RunningServer {
  port: number;
  /** Stops listening and releases the database. tmux, and so every Session, is untouched. */
  stop(): Promise<void>;
}

/** Boots a server for one instance config. Used by `main.ts` and by the test harness. */
export async function startServer(
  config: InstanceConfig,
  options: ServerOptions = {},
): Promise<RunningServer> {
  const store = new Store(config.dataDir);
  const readingsDir = statusLineReadingsDir(config.dataDir);
  const tmux = new TmuxDriver(config.tmuxSocket, {
    helperStartsTmux: config.helperStartsTmux,
  });
  const program = new SessionProgram({
    program: config.claudeProgram,
    userSettingsDir: config.claudeUserSettingsDir,
    readingsDir,
  });
  const states = new ClaudeSessionStates(tmux, {
    workingQuietMs: config.workingQuietMs,
  });
  const service = new Service(
    store,
    tmux,
    program,
    states,
    config.helperStartsTmux ? helperAccess(tmux) : ownAccess,
  );
  // Anything on the socket that the store does not know is left over: clean it up first.
  await service.reconcile();
  // Conversations and status line readings Claude Sessions reported while k-bench was down.
  const intake = new ClaudeReportIntake(store, tmux, readingsDir);
  await intake.catchUp();
  // A tmux server that outlived the previous k-bench gets this version's hooks.
  await tmux.configure();
  const attachments = new Attachments(tmux, service, states);
  const terminals = new TerminalSockets(attachments);
  const chats = new Chats(tmux, service, states);
  const chatSockets = new ChatSockets(chats);
  const feed = new StateFeed(() => service.getState(), {
    intervalMs: options.statePollMs,
  });
  const events = new EventSockets(feed);
  const bells = tmux.watchBells(() => feed.notify());
  const stateChanges = states.watch(() => feed.notify());
  // Reports are taken in at once, whether or not anyone is viewing.
  const reports = intake.watch(() => feed.notify());

  // The guard sits in front of everything the server answers, so no route or static file
  // (now or added later) can be reached without the allowed login.
  const guard = new AccessGuard(config.allowedLogin);
  const app = createApp(service, chats, {
    webDir: options.webDir,
    pickerRoot: config.pickerRoot,
    onMutation: () => feed.notify(),
  });
  // Requests whose handlers are still running. A handler outlives its connection (closing
  // the sockets does not cancel it), so stopping waits for them before the database closes.
  const inFlight = new Set<Promise<unknown>>();
  const guarded = guard.wrapFetch(app.fetch);
  const server = serve({
    fetch: (request) => {
      const handled = Promise.resolve(guarded(request));
      inFlight.add(handled);
      const forget = () => inFlight.delete(handled);
      handled.then(forget, forget);
      return handled;
    },
    port: config.port,
    hostname: "127.0.0.1",
  }) as Server;
  server.on(
    "upgrade",
    guard.wrapUpgrade((request, socket, head) => {
      if (EventSockets.match(request)) {
        events.handleUpgrade(request, socket, head);
        return;
      }
      const chat = ChatSockets.match(request);
      if (chat) {
        chatSockets.handleUpgrade(request, socket, head, chat);
        return;
      }
      const terminal = TerminalSockets.match(request);
      if (terminal === undefined) {
        socket.destroy();
        return;
      }
      terminals.handleUpgrade(request, socket, head, terminal);
    }),
  );
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  let stopping: Promise<void> | undefined;
  const stop = () => {
    stopping ??= (async () => {
      await bells.stop();
      await stateChanges.stop();
      await reports.stop();
      events.closeAll();
      await chatSockets.stop();
      // From here on no tmux client this server started is running or starting.
      await attachments.stop();
      terminals.closeAll();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      // Nothing may read the database once it is closed: let in-flight reads finish first.
      await feed.close();
      await Promise.allSettled([...inFlight]);
      store.close();
    })();
    return stopping;
  };

  return { port: (server.address() as AddressInfo).port, stop };
}
