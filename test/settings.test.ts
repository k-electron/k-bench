import { describe, expect, it } from "vitest";
import { createTestInstance, type TestServer } from "./harness/instance.ts";
import { writeOldStore } from "./harness/old-store.ts";

// The owner's Settings: kept on the Host, in the state every Device gets, and changed
// through the API.

/** Long enough that the state feed never polls in a test: every snapshot was pushed. */
const NO_POLL = { statePollMs: 600_000 };

const CONTEXT_USED = "/api/settings/context-used";

/** Context used is yellow from 150k tokens and red from 250k until the owner says. */
const DEFAULTS = { contextUsed: { yellowFrom: 150_000, redFrom: 250_000 } };

async function boot() {
  const instance = createTestInstance();
  const server = await instance.start(NO_POLL);
  return { instance, server };
}

async function settingsOf(server: TestServer) {
  return (await server.state()).settings;
}

describe("The owner's Settings", () => {
  it("start at k-bench's defaults", async () => {
    const { server } = await boot();

    expect(await settingsOf(server)).toEqual(DEFAULTS);
  });

  it("keep a saved pair: pushed to every Device at once, and there after a restart", async () => {
    const { instance, server } = await boot();
    const events = await server.openEvents();
    await events.waitForSnapshot(() => true, "the first snapshot");
    const pair = { yellowFrom: 300_000, redFrom: 400_000 };

    const response = await server.put(CONTEXT_USED, pair);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(pair);
    const revision = Number(response.headers.get("State-Revision"));
    const snapshot = await events.waitForSnapshot(
      (state) => state.revision >= revision,
      "the snapshot showing the change",
    );
    expect(snapshot.settings.contextUsed).toEqual(pair);
    await server.stop();
    const restarted = await instance.start(NO_POLL);
    expect((await settingsOf(restarted)).contextUsed).toEqual(pair);
  });

  it("take the smallest and largest token counts", async () => {
    const { server } = await boot();
    const pair = { yellowFrom: 1_000, redFrom: 1_000_000 };

    expect((await server.put(CONTEXT_USED, pair)).status).toBe(200);

    expect((await settingsOf(server)).contextUsed).toEqual(pair);
  });

  it("go back to the defaults when reset, and stay there after a restart", async () => {
    const { instance, server } = await boot();
    await server.put(CONTEXT_USED, { yellowFrom: 300_000, redFrom: 400_000 });

    const response = await server.delete(CONTEXT_USED);

    expect(response.status).toBe(204);
    expect(response.headers.get("State-Revision")).not.toBeNull();
    expect(await settingsOf(server)).toEqual(DEFAULTS);
    await server.stop();
    expect(await settingsOf(await instance.start(NO_POLL))).toEqual(DEFAULTS);
  });

  it.each([
    ["a count below 1,000", { yellowFrom: 0, redFrom: 400_000 }],
    ["a count above 1,000,000", { yellowFrom: 300_000, redFrom: 1_001_000 }],
    ["a count that isn't whole thousands", { yellowFrom: 300_500, redFrom: 400_000 }],
    ["yellow above red", { yellowFrom: 400_000, redFrom: 300_000 }],
    ["yellow equal to red", { yellowFrom: 300_000, redFrom: 300_000 }],
    ["a count as text", { yellowFrom: "300000", redFrom: 400_000 }],
    ["a count left out", { yellowFrom: 300_000 }],
    ["nothing", {}],
  ])("refuse %s with a message, changing nothing", async (_what, body) => {
    const { server } = await boot();
    const saved = { yellowFrom: 100_000, redFrom: 200_000 };
    await server.put(CONTEXT_USED, saved);

    const response = await server.put(CONTEXT_USED, body);

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: expect.stringMatching(/\w/) });
    expect((await settingsOf(server)).contextUsed).toEqual(saved);
  });

  it("refuse a body that isn't JSON, changing nothing", async () => {
    const { server } = await boot();
    const saved = { yellowFrom: 100_000, redFrom: 200_000 };
    await server.put(CONTEXT_USED, saved);

    const response = await server.request(CONTEXT_USED, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: "{yellowFrom",
    });

    expect(response.status).toBe(422);
    expect((await settingsOf(server)).contextUsed).toEqual(saved);
  });

  it("are the defaults after an upgrade, which keeps what was there", async () => {
    const instance = createTestInstance();
    const folder = instance.makeFolder("project");
    writeOldStore(
      instance,
      1,
      `INSERT INTO workspaces VALUES ('w1', 'project', '${folder}', 0);`,
    );

    const state = await (await instance.start()).state();

    expect(state.workspaces.map((w) => w.name)).toEqual(["project"]);
    expect(state.settings).toEqual(DEFAULTS);
  });
});
