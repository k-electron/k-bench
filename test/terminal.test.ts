import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { allowTimeToMisbehave } from "./harness/attachments.ts";
import { createTestInstance } from "./harness/instance.ts";
import { pollUntil } from "./harness/poll.ts";
import { echoCommand, type TerminalClient } from "./harness/terminal.ts";
import { attachedClientCount, typeIntoSession } from "./harness/tmux.ts";

async function bootSession(folderName = "project") {
  const instance = createTestInstance();
  const server = await instance.start();
  const folder = instance.makeFolder(folderName);
  const workspace = await server.createWorkspace({ folder });
  const session = await server.createSession(workspace.id);
  return { instance, server, folder, workspace, session };
}

/** Prints `tag=COLSxROWS` as the shell sees its terminal; the typed text never contains that. */
function sizeProbe(tag: string): string {
  return `printf '%s=%sx%s\\n' ${tag} $(tput cols) $(tput lines)`;
}

let probes = 0;

/**
 * The size the Session's program sees, as `viewer` shows it. The probe is typed through tmux
 * directly, as a program in the background would, so reading never claims the window for
 * any terminal.
 */
async function sizeSeen(
  viewer: TerminalClient,
  socket: string,
  sessionId: string,
): Promise<string> {
  const tag = `probe${++probes}`;
  typeIntoSession(socket, sessionId, sizeProbe(tag));
  const seen = new RegExp(`${tag}=(\\d+x\\d+)`);
  await pollUntil(() => seen.test(viewer.output), { description: `the ${tag} output` });
  return seen.exec(viewer.output)?.[1] ?? "";
}

/** Waits until the Session's program sees `size`; the pane follows the window a moment later. */
async function waitForSize(
  viewer: TerminalClient,
  socket: string,
  sessionId: string,
  size: string,
): Promise<void> {
  await pollUntil(async () => (await sizeSeen(viewer, socket, sessionId)) === size, {
    description: `the program to see ${size}`,
  });
}

describe("Terminal WebSocket", () => {
  it("shows the output of a command typed into the Session", async () => {
    const { server, session } = await bootSession();
    const terminal = await server.openTerminal(session.id);

    terminal.run(echoCommand("marker-3f9a1c"));

    await terminal.waitForOutput("marker-3f9a1c");
  });

  it("starts the shell in the Workspace folder", async () => {
    const { server, session, folder } = await bootSession("some-project");
    const terminal = await server.openTerminal(session.id);

    terminal.run("pwd");

    await terminal.waitForOutput(folder);
  });

  it("starts the shell in the Workspace folder when the tmux server's own folder was deleted", async () => {
    // An earlier install started the tmux server from its app folder, and upgrading
    // deleted that folder while the server, and its Sessions, kept running.
    const instance = createTestInstance();
    const doomed = instance.makeFolder("previous-app");
    execFileSync("tmux", ["-L", instance.config.tmuxSocket, "new-session", "-d"], {
      cwd: doomed,
    });
    rmSync(doomed, { recursive: true });
    const server = await instance.start();
    const folder = instance.makeFolder("it's a project");
    const workspace = await server.createWorkspace({ folder });
    const session = await server.createSession(workspace.id);
    const terminal = await server.openTerminal(session.id);

    terminal.run(`printf 'cwd=%s=\\n' "$(pwd -P)"`);

    await terminal.waitForOutput(`cwd=${folder}=`);
    // Nothing that ran before the shell may have complained about starting in the deleted folder.
    expect(terminal.output).not.toContain("getcwd");
  });

  it("starts a login shell with the owner's PATH", async () => {
    const { server, session } = await bootSession();
    const terminal = await server.openTerminal(session.id);

    terminal.run(`printf 'path<%s>\\n' "$PATH"`);

    await terminal.waitForOutput(/path<[^>]*\/usr\/bin[^>]*>/);
  });

  it("changes the size the shell sees when the terminal is resized", async () => {
    const { server, session } = await bootSession();
    const terminal = await server.openTerminal(session.id, { cols: 120, rows: 30 });

    terminal.resize(97, 31);
    terminal.run("stty size");

    await terminal.waitForOutput(/^31 97$/m);
  });

  it("shrugs off nonsense resize messages and keeps serving everyone", async () => {
    const { server, session } = await bootSession();
    const bystander = await server.openTerminal(session.id);
    bystander.run(echoCommand("marker-a17c52"));
    await bystander.waitForOutput("marker-a17c52");
    const misbehaving = await server.openTerminal(session.id);

    for (const [cols, rows] of [
      [-1, 0],
      [0, 0],
      [-5, 24],
      [1e9, 1e9],
    ] as const) {
      misbehaving.resize(cols, rows);
    }
    misbehaving.type("\r");
    bystander.run(echoCommand("marker-b41e07"));

    await bystander.waitForOutput("marker-b41e07");
    // The server did not die: new connections still work, and so does the misbehaving one.
    const fresh = await server.openTerminal(session.id);
    fresh.run(echoCommand("marker-c92d18"));
    await fresh.waitForOutput("marker-c92d18");
    misbehaving.run(echoCommand("marker-d03a29"));
    await misbehaving.waitForOutput("marker-d03a29");
  });

  it("sends nothing to the shell for an empty input message", async () => {
    const { server, session } = await bootSession();
    const first = await server.openTerminal(session.id, { cols: 120, rows: 30 });
    const second = await server.openTerminal(session.id, { cols: 100, rows: 20 });
    first.run(echoCommand("shell-up-6a1b"));
    await first.waitForOutput("shell-up-6a1b");
    // cat -v shows any control byte it receives, such as a stray NUL as ^@.
    // Type only once cat runs: zsh's line editor would read typeahead for itself.
    first.run(`${echoCommand("cat-up-6a1b")}; cat -v`);
    await first.waitForOutput("cat-up-6a1b");
    first.type("ready\r");
    await first.waitForOutput(/^ready\r?\nready$/m);

    second.type("");
    second.type("after\r");

    await second.waitForOutput(/^after$/m);
    expect(second.output).not.toContain("^@");
  });

  it("ends the terminal of an unknown Session", async () => {
    const instance = createTestInstance();
    const server = await instance.start();

    const terminal = await server.openTerminal("no-such-session");

    await terminal.waitForEnded();
  });

  describe("the same Session open on two devices", () => {
    it("shows both of them the output of input sent by either", async () => {
      const { server, session } = await bootSession();
      const phone = await server.openTerminal(session.id, { cols: 50, rows: 20 });
      const laptop = await server.openTerminal(session.id, { cols: 120, rows: 30 });

      // A narrow client sees only the part of a wider window around the cursor, so a long
      // prompt (a CI runner's hostname) would put the output outside the phone's view.
      phone.run(`PS1='$ '; ${echoCommand("from-the-phone-1a2b")}`);
      await phone.waitForOutput("from-the-phone-1a2b");
      await laptop.waitForOutput("from-the-phone-1a2b");

      laptop.run(echoCommand("from-the-laptop-3c4d"));
      await laptop.waitForOutput("from-the-laptop-3c4d");
      await phone.waitForOutput("from-the-laptop-3c4d");
    });

    it("gives the shell the size of whichever client sent input most recently", async () => {
      const { server, session } = await bootSession();
      const phone = await server.openTerminal(session.id, { cols: 50, rows: 20 });
      const laptop = await server.openTerminal(session.id, { cols: 120, rows: 30 });

      phone.run(sizeProbe("phone-size"));
      await phone.waitForOutput(/phone-size=50x20/);

      laptop.run(sizeProbe("laptop-size"));
      await laptop.waitForOutput(/laptop-size=120x30/);

      phone.run(sizeProbe("phone-again"));
      await phone.waitForOutput(/phone-again=50x20/);
    });

    it("keeps the size the shell has when the device that set it disconnects", async () => {
      const { instance, server, session } = await bootSession();
      const socket = instance.config.tmuxSocket;
      const laptop = await server.openTerminal(session.id, { cols: 120, rows: 30 });
      const phone = await server.openTerminal(session.id, { cols: 50, rows: 20 });
      phone.run(`PS1='$ '; ${echoCommand("phone-typed-4d2a")}`);
      await phone.waitForOutput("phone-typed-4d2a");
      await waitForSize(laptop, socket, session.id, "50x20");

      phone.close();
      await pollUntil(() => attachedClientCount(socket, session.id) === 1, {
        description: "the phone's tmux client to detach",
      });
      await allowTimeToMisbehave();

      expect(await sizeSeen(laptop, socket, session.id)).toBe("50x20");
    });

    it("leaves the size alone for a device that attaches without claiming, until it claims", async () => {
      const { instance, server, session } = await bootSession();
      const socket = instance.config.tmuxSocket;
      const laptop = await server.openTerminal(session.id, { cols: 120, rows: 30 });
      await waitForSize(laptop, socket, session.id, "120x30");

      const phone = await server.openTerminal(
        session.id,
        { cols: 50, rows: 20 },
        { claim: false },
      );
      await allowTimeToMisbehave();
      expect(await sizeSeen(laptop, socket, session.id)).toBe("120x30");

      phone.claim();

      await waitForSize(laptop, socket, session.id, "50x20");
    });

    it("follows a resize from the device that set the size, and ignores one from another", async () => {
      const { instance, server, session } = await bootSession();
      const socket = instance.config.tmuxSocket;
      const phone = await server.openTerminal(session.id, { cols: 50, rows: 20 });
      const laptop = await server.openTerminal(session.id, { cols: 120, rows: 30 });
      laptop.run(`PS1='$ '; ${echoCommand("laptop-typed-8e1c")}`);
      await laptop.waitForOutput("laptop-typed-8e1c");
      await waitForSize(laptop, socket, session.id, "120x30");

      phone.resize(60, 22);
      await allowTimeToMisbehave();
      expect(await sizeSeen(laptop, socket, session.id)).toBe("120x30");

      laptop.resize(100, 28);
      await waitForSize(laptop, socket, session.id, "100x28");
    });

    it("keeps the Session usable for the other device when one disconnects", async () => {
      const { server, session } = await bootSession();
      const phone = await server.openTerminal(session.id, { cols: 50, rows: 20 });
      const laptop = await server.openTerminal(session.id, { cols: 120, rows: 30 });
      phone.close();

      laptop.run(echoCommand("still-here-5e6f"));

      await laptop.waitForOutput("still-here-5e6f");
    });
  });
});
