import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TestHelper } from "./harness/helper.ts";
import { createTestInstance, otherSessions } from "./harness/instance.ts";
import { pollUntil } from "./harness/poll.ts";
import { echoCommand } from "./harness/terminal.ts";
import {
  killTmuxServer,
  plantTmuxSession,
  tmuxServerPid,
  tmuxSessionNames,
} from "./harness/tmux.ts";

/** An instance whose tmux server only the Helper may start, as the Installed instance's. */
function helperInstance() {
  const instance = createTestInstance({ helperStartsTmux: true });
  const helper = new TestHelper(instance.config.tmuxSocket);
  instance.stopOnDispose(helper);
  const { tmuxSocket: socket } = instance.config;
  return { instance, helper, socket };
}

describe("the Helper", () => {
  it("starts the tmux server that Sessions run in", async () => {
    const { instance, helper, socket } = helperInstance();
    helper.start();
    const server = await instance.start();
    const workspace = await server.createWorkspace({
      folder: instance.makeFolder("app"),
    });

    const session = await server.createSession(workspace.id);

    const terminal = await server.openTerminal(session.id);
    terminal.run(echoCommand("under-the-helper"));
    await terminal.waitForOutput("under-the-helper");
    expect(tmuxServerPid(socket)).toBe(await helper.serverUp());
  });

  it("is waited for by a Session started before it is up, as at login", async () => {
    const { instance, helper } = helperInstance();
    const server = await instance.start();
    const workspace = await server.createWorkspace({
      folder: instance.makeFolder("app"),
    });

    const creating = server.createSession(workspace.id);
    helper.start();

    const session = await creating;
    expect(otherSessions((await server.state()).workspaces[0])).toMatchObject([
      { id: session.id, status: "running" },
    ]);
  });

  it("leaves Sessions running when it crashes, and leaves them alone when it is back", async () => {
    const { helper, socket } = helperInstance();
    helper.start();
    const pid = await helper.serverUp();
    plantTmuxSession(socket, "kb-running");

    await helper.crash();
    expect(tmuxSessionNames(socket)).toEqual(["kb-running"]);
    helper.start();
    await pollUntil(() => helper.access()?.done);

    expect(tmuxSessionNames(socket)).toEqual(["kb-running"]);
    expect(tmuxServerPid(socket)).toBe(pid);
    // It is watching that server: it starts another once that one ends.
    killTmuxServer(socket);
    expect(await helper.serverUp()).not.toBe(pid);
  });

  it("leaves an earlier k-bench's tmux server alone, and takes over once it ends", async () => {
    const { helper, socket } = helperInstance();
    plantTmuxSession(socket, "kb-old");
    const old = tmuxServerPid(socket);
    helper.start();
    await pollUntil(() => helper.access()?.done);
    expect(tmuxServerPid(socket)).toBe(old);
    expect(helper.tmuxPid()).toBeUndefined();

    killTmuxServer(socket);

    expect(await helper.serverUp()).not.toBe(old);
  });

  it("records which protected folders it may read, and looks again when asked", async () => {
    const { helper } = helperInstance();
    const documents = join(helper.home, "Documents");
    mkdirSync(documents);
    mkdirSync(join(helper.home, "Desktop"));
    chmodSync(documents, 0o000);
    helper.start();
    await pollUntil(() => helper.access()?.done);
    // No Downloads or iCloud Drive in this home, so nothing about them.
    expect(helper.access()?.folders).toEqual({ Documents: "denied", Desktop: "allowed" });

    chmodSync(documents, 0o755);
    helper.signal("SIGUSR1");

    await pollUntil(() => helper.access()?.folders.Documents === "allowed");
  });
});

describe("folders, read and made through the Helper", () => {
  async function start() {
    const { instance, helper } = helperInstance();
    helper.start();
    await helper.serverUp();
    const server = await instance.start();
    const list = async (path: string) => {
      const query = `path=${encodeURIComponent(path)}`;
      const response = await server.request(`/api/directories?${query}`);
      const body = (await response.json()) as {
        error?: string;
        directories?: Array<{ name: string; path: string }>;
      };
      return { status: response.status, ...body };
    };
    return { instance, server, list };
  }

  it("lists the same subfolders as without it, whatever they are called", async () => {
    const { instance, list } = await start();
    const parent = instance.makeFolder("parent");
    const odd = `it's #[x] ##[ #{pane_id} #S "$(whoami)" \\ é 日本`;
    for (const name of [odd, "plain", ".hidden"]) mkdirSync(join(parent, name));
    writeFileSync(join(parent, "file.txt"), "not a folder");
    symlinkSync(join(parent, "plain"), join(parent, "link"));
    symlinkSync(join(parent, "gone"), join(parent, "broken link"));
    mkdirSync(join(parent, odd, "inside"));

    const listing = await list(parent);
    expect(listing.directories?.map((d) => d.name)).toEqual([odd, "link", "plain"]);
    expect(listing.directories?.[0]?.path).toBe(join(parent, odd));
    expect((await list(join(parent, odd))).directories?.map((d) => d.name)).toEqual([
      "inside",
    ]);
    expect((await list(join(parent, "plain"))).directories).toEqual([]);
  });

  it("lists a folder with thousands of subfolders", async () => {
    const { instance, list } = await start();
    const parent = instance.makeFolder(`long-${"x".repeat(200)}`);
    for (let i = 0; i < 4_000; i++) mkdirSync(join(parent, `${"y".repeat(100)}-${i}`));

    expect((await list(parent)).directories).toHaveLength(4_000);
  });

  it("waits for the Helper's tmux server, as just after login", async () => {
    const { instance, helper } = helperInstance();
    const server = await instance.start();

    const listing = server.request("/api/directories");
    helper.start();

    expect((await listing).status).toBe(200);
  });

  it("says when a folder can't be read", async () => {
    const { instance, list } = await start();
    const locked = instance.makeFolder("locked");
    chmodSync(locked, 0o000);
    try {
      const listing = await list(locked);
      expect(listing.status).toBe(422);
      expect(listing.error).toContain("Cannot read folder");
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  it("makes a new Workspace's missing folders, and names one it couldn't make", async () => {
    const { instance, server } = await start();
    const folder = join(instance.root, "new's", "#{pid}", "a#[b");
    await server.post("/api/workspaces", { folder, createMissingFolders: true });
    expect((await server.state()).workspaces).toMatchObject([{ folder, missing: false }]);

    const locked = instance.makeFolder("locked");
    chmodSync(locked, 0o555);
    const refused = await server.post("/api/workspaces", {
      folder: join(locked, "app"),
      createMissingFolders: true,
    });
    expect(refused.status).toBe(422);
    const { error } = (await refused.json()) as { error: string };
    expect(error).toContain(join(locked, "app"));
    expect(error).toContain("permission denied");
  });
});

describe("the server without the Helper", () => {
  it("never starts tmux itself, and says what to run", async () => {
    const { instance, socket } = helperInstance();
    const server = await instance.start();
    const workspace = await server.createWorkspace({
      folder: instance.makeFolder("app"),
    });

    const response = await server.post(`/api/workspaces/${workspace.id}/sessions`);

    expect(response.status).toBe(503);
    expect(((await response.json()) as { error: string }).error).toContain(
      "k-bench status",
    );
    expect(() => tmuxServerPid(socket)).toThrow();
  });
});
