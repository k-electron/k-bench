import { describe, expect, it } from "vitest";
import {
  createTerminalConnection,
  type TerminalSocket,
} from "../web/src/terminalConnection.ts";
import { allowTimeToMisbehave } from "./harness/attachments.ts";
import { createTestInstance } from "./harness/instance.ts";
import { pollUntil } from "./harness/poll.ts";
import { echoCommand } from "./harness/terminal.ts";
import { attachedClientCount, typeIntoSession } from "./harness/tmux.ts";
import { sizeSeen, waitForSize } from "./harness/window-size.ts";

async function bootSession() {
  const instance = createTestInstance();
  const server = await instance.start();
  const workspace = await server.createWorkspace({
    folder: instance.makeFolder("project"),
  });
  const session = await server.createSession(workspace.id);
  return { instance, server, session };
}

describe("Terminal connection", () => {
  it("delivers input sent the moment it is opened, before the socket is open, to the shell", async () => {
    const { instance, session } = await bootSession();
    const terminal = instance.openTerminalConnection(session.id);

    terminal.run(echoCommand("early-7c1e90"));

    await terminal.waitForOutput("early-7c1e90");
  });

  it("reconnects by itself after the server restarts, reports it, and the shell hears the owner again", async () => {
    const { instance, server, session } = await bootSession();
    const terminal = instance.openTerminalConnection(session.id);
    terminal.run(echoCommand("before-4a8d02"));
    await terminal.waitForOutput("before-4a8d02");

    await server.stop();
    await pollUntil(() => terminal.reconnecting, {
      description: "the reconnecting report",
    });
    await instance.start();
    await pollUntil(() => !terminal.reconnecting, {
      description: "the connection to be back",
    });
    terminal.run(echoCommand("after-b61f35"));

    await terminal.waitForOutput("after-b61f35");
  });

  it("reports that the Session ended when it is deleted, and never connects again", async () => {
    const { instance, server, session } = await bootSession();
    const terminal = instance.openTerminalConnection(session.id);
    terminal.run(echoCommand("alive-93d7e0"));
    await terminal.waitForOutput("alive-93d7e0");

    expect((await server.deleteSession(session.id)).status).toBe(204);
    await pollUntil(() => terminal.ended, { description: "the ended report" });
    const opened = terminal.socketsOpened;
    // biome-ignore lint/style/noRestrictedGlobals: proving that nothing happens takes a wait, several times the backoff
    await new Promise((resolve) => setTimeout(resolve, 400));

    expect(terminal.socketsOpened).toBe(opened);
    expect(terminal.reconnecting).toBe(false);
  });

  it("drops input sent while a retry waits, so it does not reach the shell after the reconnect", async () => {
    const { instance, server, session } = await bootSession();
    // Long enough that the input below is sent well before the first retry starts.
    const terminal = instance.openTerminalConnection(session.id, {
      retryFirstMs: 300,
      retryMaxMs: 300,
    });
    terminal.run(echoCommand("first-0e5c8a"));
    await terminal.waitForOutput("first-0e5c8a");

    await server.stop();
    await pollUntil(() => terminal.reconnecting, {
      description: "the reconnecting report",
    });
    terminal.run(echoCommand("dropped-d24b71"));
    await instance.start();
    await pollUntil(() => !terminal.reconnecting, {
      description: "the connection to be back",
    });
    terminal.run(echoCommand("after-5f3a96"));

    // The shell runs what it hears in order, so by now it would have run the dropped one.
    await terminal.waitForOutput("after-5f3a96");
    expect(terminal.output).not.toContain("dropped-d24b71");
  });

  it("reconnects at once when the page wakes, without waiting out the backoff", async () => {
    const { instance, server, session } = await bootSession();
    let wake: () => void = () => {};
    // A retry delay no test would wait out: only waking can bring the connection back.
    const terminal = instance.openTerminalConnection(session.id, {
      retryFirstMs: 600_000,
      retryMaxMs: 600_000,
      wake: (retry) => {
        wake = retry;
        return () => {};
      },
    });
    terminal.run(echoCommand("awake-1b9e44"));
    await terminal.waitForOutput("awake-1b9e44");

    await server.stop();
    await pollUntil(() => terminal.reconnecting, {
      description: "the reconnecting report",
    });
    await instance.start();
    wake();
    await pollUntil(() => !terminal.reconnecting, {
      description: "the connection to be back",
    });
    terminal.run(echoCommand("again-c70d25"));

    await terminal.waitForOutput("again-c70d25");
  });

  describe("claiming the Session's window", () => {
    /** A page the test shows and hides: the connection's visibility input. */
    function pageOwnedByTest(visible: boolean) {
      let onVisible: () => void = () => {};
      return {
        visibility: {
          isVisible: () => visible,
          onVisible: (listener: () => void) => {
            onVisible = listener;
            return () => {};
          },
        },
        hide: () => {
          visible = false;
        },
        show: () => {
          visible = true;
        },
        /** The page becomes visible, as the browser's visibilitychange says. */
        becomeVisible: () => {
          visible = true;
          onVisible();
        },
      };
    }

    it("claims the window when it opens on a visible page", async () => {
      const { instance, session } = await bootSession();
      const socket = instance.config.tmuxSocket;
      const page = pageOwnedByTest(true);
      const phone = instance.openTerminalConnection(session.id, {
        size: { cols: 50, rows: 20 },
        visibility: page.visibility,
      });

      await waitForSize(phone, socket, session.id, "50x20");
    });

    it("reconnecting on a hidden page leaves the window alone, and on a visible page claims it", async () => {
      const { instance, server, session } = await bootSession();
      const socket = instance.config.tmuxSocket;
      const page = pageOwnedByTest(true);
      const phone = instance.openTerminalConnection(session.id, {
        size: { cols: 50, rows: 20 },
        visibility: page.visibility,
      });
      await waitForSize(phone, socket, session.id, "50x20");
      // Another Device takes the window, then goes away.
      const laptop = instance.openTerminalConnection(session.id, {
        size: { cols: 120, rows: 30 },
      });
      await waitForSize(phone, socket, session.id, "120x30");
      laptop.connection.close();

      page.hide();
      await server.stop();
      await pollUntil(() => phone.reconnecting, {
        description: "the reconnecting report",
      });
      const restarted = await instance.start();
      await pollUntil(() => !phone.reconnecting, {
        description: "the connection to be back",
      });
      await allowTimeToMisbehave();
      expect(await sizeSeen(phone, socket, session.id)).toBe("120x30");

      page.show();
      await restarted.stop();
      await pollUntil(() => phone.reconnecting, {
        description: "the reconnecting report",
      });
      await instance.start();

      await waitForSize(phone, socket, session.id, "50x20");
    });

    it("does not claim, once its socket opens, for a page that was hidden again meanwhile", async () => {
      // A socket the test opens by hand, to hold the connection while it is still opening.
      const sent: string[] = [];
      const socket: TerminalSocket = {
        binaryType: "",
        readyState: 0,
        onopen: null,
        onmessage: null,
        onclose: null,
        send: (data) => {
          sent.push(data);
        },
        close: () => {},
      };
      const page = pageOwnedByTest(false);
      const connection = createTerminalConnection({
        sessionId: "any-session",
        size: { cols: 50, rows: 20 },
        openSocket: () => socket,
        visibility: page.visibility,
      });
      page.becomeVisible();
      connection.input("typed\r");
      page.hide();

      socket.onopen?.({});

      expect(sent.map((frame) => JSON.parse(frame).type)).toEqual(["input"]);
      connection.close();
    });

    it("claims when the page becomes visible, without reconnecting", async () => {
      const { instance, session } = await bootSession();
      const socket = instance.config.tmuxSocket;
      const laptop = instance.openTerminalConnection(session.id, {
        size: { cols: 120, rows: 30 },
      });
      await waitForSize(laptop, socket, session.id, "120x30");
      const page = pageOwnedByTest(false);
      const phone = instance.openTerminalConnection(session.id, {
        size: { cols: 50, rows: 20 },
        visibility: page.visibility,
      });
      await allowTimeToMisbehave();
      expect(await sizeSeen(phone, socket, session.id)).toBe("120x30");

      page.becomeVisible();

      await waitForSize(phone, socket, session.id, "50x20");
      expect(phone.socketsOpened).toBe(1);
    });
  });

  describe("pausing", () => {
    it("lets go of the Session so a Bell rung meanwhile is raised, and resuming clears it", async () => {
      const { instance, server, session } = await bootSession();
      const socket = instance.config.tmuxSocket;
      let wake: () => void = () => {};
      let becomeVisible: () => void = () => {};
      const terminal = instance.openTerminalConnection(session.id, {
        wake: (retry) => {
          wake = retry;
          return () => {};
        },
        visibility: {
          isVisible: () => true,
          onVisible: (listener) => {
            becomeVisible = listener;
            return () => {};
          },
        },
      });
      terminal.run(echoCommand("viewing-2d8f10"));
      await terminal.waitForOutput("viewing-2d8f10");
      const bell = async () =>
        (await server.state()).workspaces
          .flatMap((workspace) => workspace.sessions)
          .find((s) => s.id === session.id)?.bell;

      terminal.connection.pause();
      await pollUntil(() => attachedClientCount(socket, session.id) === 0, {
        description: "the terminal to let go of the Session",
      });
      // A paused terminal has no socket to reconnect or to claim with, so a page that wakes or
      // turns visible attaches nothing.
      wake();
      becomeVisible();
      await allowTimeToMisbehave();
      expect(attachedClientCount(socket, session.id)).toBe(0);
      typeIntoSession(socket, session.id, "printf '\\a'");
      await pollUntil(async () => (await bell()) === true, {
        description: "the Bell to be raised while paused",
      });

      terminal.connection.resume();

      await pollUntil(async () => (await bell()) === false, {
        description: "the Bell to be cleared by resuming",
      });
    });

    it("takes the Session's window, at the latest size, when it resumes on a visible page, and leaves it alone on a hidden one", async () => {
      const { instance, session } = await bootSession();
      const socket = instance.config.tmuxSocket;
      let visible = true;
      const phone = instance.openTerminalConnection(session.id, {
        size: { cols: 50, rows: 20 },
        visibility: { isVisible: () => visible, onVisible: () => () => {} },
      });
      await waitForSize(phone, socket, session.id, "50x20");
      // Another Device takes the window, then goes away.
      const laptop = instance.openTerminalConnection(session.id, {
        size: { cols: 120, rows: 30 },
      });
      await waitForSize(phone, socket, session.id, "120x30");
      laptop.connection.close();

      visible = false;
      phone.connection.pause();
      phone.connection.resume();
      await allowTimeToMisbehave();
      expect(await sizeSeen(phone, socket, session.id)).toBe("120x30");

      // Resized while paused: the next attach is at the new size.
      visible = true;
      phone.connection.pause();
      phone.connection.resize(60, 25);
      phone.connection.resume();

      await waitForSize(phone, socket, session.id, "60x25");
    });

    it("passes on no output from a socket it let go of", () => {
      // Sockets the test delivers on by hand: unlike a browser's, they still do once closed.
      const sockets: TerminalSocket[] = [];
      const connection = createTerminalConnection({
        sessionId: "any-session",
        size: { cols: 50, rows: 20 },
        openSocket: () => {
          const socket: TerminalSocket = {
            binaryType: "",
            readyState: 1,
            onopen: null,
            onmessage: null,
            onclose: null,
            send: () => {},
            close: () => {},
          };
          sockets.push(socket);
          return socket;
        },
      });
      const heard: [string, boolean][] = [];
      connection.subscribe({
        output: (bytes, replacesScreen) => {
          heard.push([new TextDecoder().decode(bytes), replacesScreen]);
        },
      });
      const deliver = (socket: number, text: string) =>
        sockets[socket]?.onmessage?.({ data: new TextEncoder().encode(text).buffer });

      connection.pause();
      deliver(0, "late while paused");
      connection.resume();
      deliver(0, "late after the resume");
      deliver(1, "redraw");

      expect(heard).toEqual([["redraw", true]]);
      connection.close();
    });

    it("marks the first output after a resume, and only that, as replacing the screen", async () => {
      const { instance, session } = await bootSession();
      const terminal = instance.openTerminalConnection(session.id);
      terminal.run(echoCommand("before-9e41c7"));
      await terminal.waitForOutput("before-9e41c7");
      terminal.connection.pause();
      const earlier = terminal.replacingScreen.length;

      terminal.connection.resume();
      terminal.run(echoCommand("after-6a03d8"));
      await terminal.waitForOutput("after-6a03d8");

      const sinceResume = terminal.replacingScreen.slice(earlier);
      expect(sinceResume[0]).toBe(true);
      expect(sinceResume.slice(1)).not.toContain(true);
    });
  });
});
