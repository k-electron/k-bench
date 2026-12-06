import { describe, expect, it } from "vitest";
import { revisionOf, type State } from "../src/shared/state-protocol.ts";
import { reorderingWorkspaces } from "../web/src/stateClient.ts";
import { createTestInstance, type TestServer } from "./harness/instance.ts";
import { pollUntil } from "./harness/poll.ts";

/** No poll, so only a change itself can produce a snapshot. */
const NO_POLL = { statePollMs: 600_000 };

function workspaceNames(state: State | undefined): string[] {
  return state?.workspaces.map((w) => w.name) ?? [];
}

/** Creates a Workspace and returns the revision its answer named, as the browser reads it. */
async function createWorkspaceAnswer(server: TestServer, folder: string, name: string) {
  const response = await server.post("/api/workspaces", { folder, name });
  expect(response.status).toBe(201);
  return revisionOf(response.headers);
}

/** A promise the test settles itself, to hold a request back. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("State client", () => {
  it("shows the current state on connect, and a change another client makes", async () => {
    const instance = createTestInstance();
    const server = await instance.start();
    await server.createWorkspace({ folder: instance.makeFolder("one"), name: "one" });

    const client = instance.openStateClient();
    await pollUntil(() => client.state, { description: "the first snapshot" });
    expect(workspaceNames(client.state)).toEqual(["one"]);

    await server.createWorkspace({ folder: instance.makeFolder("two"), name: "two" });
    await pollUntil(() => workspaceNames(client.state).includes("two"), {
      description: "the Workspace another client created",
    });
  });

  it("finishes waiting for a change once it shows, from a pushed snapshot", async () => {
    const instance = createTestInstance();
    const server = await instance.start(NO_POLL);
    const client = instance.openStateClient();
    await pollUntil(() => client.state, { description: "the first snapshot" });

    const revision = await createWorkspaceAnswer(
      server,
      instance.makeFolder("project"),
      "project",
    );
    const shown = await client.whenShown({ revision });

    expect(shown).toBe(true);
    expect(workspaceNames(client.state)).toEqual(["project"]);
  });

  it("reconnects by itself after the server restarts, and waits for changes by the new server's revisions", async () => {
    const instance = createTestInstance();
    const server = await instance.start(NO_POLL);
    const client = instance.openStateClient();
    await pollUntil(() => client.state, { description: "the first snapshot" });
    // Push the revisions seen so far well above where a restarted server begins.
    let seen = 0;
    for (const name of ["a", "b", "c"]) {
      seen = await createWorkspaceAnswer(server, instance.makeFolder(name), name);
    }
    expect(await client.whenShown({ revision: seen })).toBe(true);

    await server.stop();
    const restarted = await instance.start(NO_POLL);
    const revision = await createWorkspaceAnswer(
      restarted,
      instance.makeFolder("after"),
      "after",
    );
    expect(revision).toBeLessThan(seen);

    expect(await client.whenShown({ revision })).toBe(true);
    expect(workspaceNames(client.state)).toContain("after");
  });

  it("gives up waiting for a change whose answer named no revision", async () => {
    const instance = createTestInstance();
    await instance.start(NO_POLL);
    const client = instance.openStateClient({ showTimeoutMs: 200 });
    await pollUntil(() => client.state, { description: "the first snapshot" });

    const shown = await client.whenShown({ revision: revisionOf(new Headers()) });

    expect(shown).toBe(false);
  });

  describe("showing a change before its snapshot has it", () => {
    /** Two Workspaces and a client with its first snapshot. */
    async function twoWorkspaces(options: { showTimeoutMs?: number } = {}) {
      const instance = createTestInstance();
      const server = await instance.start(NO_POLL);
      const a = await server.createWorkspace({
        folder: instance.makeFolder("a"),
        name: "a",
      });
      const b = await server.createWorkspace({
        folder: instance.makeFolder("b"),
        name: "b",
      });
      const client = instance.openStateClient(options);
      await pollUntil(() => client.state, { description: "the first snapshot" });
      return { instance, server, client, a, b };
    }

    /** What reordering sends, answered with the revision the browser reads. */
    async function saveOrder(server: TestServer, ids: string[]) {
      const response = await server.put("/api/workspaces/order", { ids });
      if (!response.ok) throw new Error(`refused: ${response.status}`);
      return { revision: revisionOf(response.headers) };
    }

    it("shows a reorder at once, before its save is answered", async () => {
      const { server, client, a, b } = await twoWorkspaces();
      const gate = deferred<void>();

      const shown = client.showChange({
        apply: reorderingWorkspaces([b.id, a.id]),
        save: gate.promise.then(() => saveOrder(server, [b.id, a.id])),
      });

      expect(workspaceNames(client.state)).toEqual(["b", "a"]);
      gate.resolve();
      expect(await shown).toBe(true);
      expect(workspaceNames(client.state)).toEqual(["b", "a"]);
    });

    it("keeps a reorder shown over a snapshot of another change while its save is held back", async () => {
      const { server, client, a, b } = await twoWorkspaces();
      const gate = deferred<void>();
      const shown = client.showChange({
        apply: reorderingWorkspaces([b.id, a.id]),
        save: gate.promise.then(() => saveOrder(server, [b.id, a.id])),
      });

      await server.patch(`/api/workspaces/${a.id}`, { name: "renamed" });
      await pollUntil(() => workspaceNames(client.state).includes("renamed"), {
        description: "the snapshot of the rename",
      });
      expect(workspaceNames(client.state)).toEqual(["b", "renamed"]);

      gate.resolve();
      expect(await shown).toBe(true);
      expect(workspaceNames(client.state)).toEqual(["b", "renamed"]);
    });

    it("tells subscribers about a reorder as it shows, and leaves the Host's order showing once it is refused", async () => {
      const { client, a, b } = await twoWorkspaces();
      let latest: State | undefined;
      client.subscribe((state) => {
        latest = state;
      });
      const hostOrder = workspaceNames(client.state);
      const refusal = deferred<{ revision: number }>();

      const shown = client.showChange({
        apply: reorderingWorkspaces([b.id, a.id]),
        save: refusal.promise,
      });
      expect(workspaceNames(latest)).toEqual(["b", "a"]);
      refusal.reject(new Error("refused"));

      await expect(shown).rejects.toThrow("refused");
      expect(workspaceNames(latest)).toEqual(hostOrder);
      expect(workspaceNames(client.state)).toEqual(hostOrder);
    });

    it("shows a Workspace another client creates while a reorder is pending, after the reordered ones", async () => {
      const { instance, server, client, a, b } = await twoWorkspaces();
      // The save is held back until the Workspace is known: it lists every Workspace.
      const gate = deferred<string>();
      const shown = client.showChange({
        apply: reorderingWorkspaces([b.id, a.id]),
        save: gate.promise.then((cId) => saveOrder(server, [b.id, a.id, cId])),
      });

      const c = await server.createWorkspace({
        folder: instance.makeFolder("c"),
        name: "c",
      });

      await pollUntil(() => workspaceNames(client.state).includes("c"), {
        description: "the Workspace another client created",
      });
      expect(workspaceNames(client.state)).toEqual(["b", "a", "c"]);
      gate.resolve(c.id);
      expect(await shown).toBe(true);
      expect(workspaceNames(client.state)).toEqual(["b", "a", "c"]);
    });

    it("keeps a change shown past the wait's timeout, until a snapshot has it", async () => {
      const { server, client, a, b } = await twoWorkspaces({ showTimeoutMs: 100 });

      // An answer that named no revision: no snapshot on this connection reaches it.
      const shown = await client.showChange({
        apply: reorderingWorkspaces([b.id, a.id]),
        save: Promise.resolve({ revision: revisionOf(new Headers()) }),
      });

      expect(shown).toBe(false);
      expect(workspaceNames(client.state)).toEqual(["b", "a"]);
      // A snapshot on a connection opened after the answer has it.
      await saveOrder(server, [b.id, a.id]);
      client.resync();
      await pollUntil(() => workspaceNames(client.state).join() === "b,a", {
        description: "the Host's order after a reconnect",
      });
    });
  });
});
