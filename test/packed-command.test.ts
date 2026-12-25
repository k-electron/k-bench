import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { LOGIN_HEADER } from "./harness/instance.ts";
import {
  cleanUpPacked,
  HEALTHY_TAILSCALE_STATUS,
  type PackedPackage,
  packedPackage,
  packedTempDir,
  runKBench,
  STUB_DNS_NAME,
  Stubs,
  serveStatusOf,
} from "./harness/packed.ts";
import { type PackedServer, startPackedServer } from "./harness/packed-server.ts";
import { pollUntil } from "./harness/poll.ts";
import { testSocketName } from "./harness/socket-leaks.ts";

// Seam 3: the packed `k-bench` command, run as a process (docs/internals/test-seams.md).
let pkg: PackedPackage;
beforeAll(async () => {
  pkg = await packedPackage();
}, 300_000);
afterAll(cleanUpPacked);

describe("the packed k-bench command", () => {
  it("runs at all: compiled JavaScript, no TypeScript, nothing missing", () => {
    const result = runKBench(pkg, ["--version"], { stubs: new Stubs() });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(pkg.version);
  });

  it("serves the built front end from the installed package's server", async () => {
    const dataDir = packedTempDir();
    const port = await freePort();
    const server = spawn(
      process.execPath,
      [join(pkg.packageDir, "dist/js/src/server/main.js")],
      {
        cwd: pkg.packageDir,
        env: {
          PATH: process.env.PATH,
          K_BENCH_DATA_DIR: dataDir,
          K_BENCH_PORT: String(port),
          K_BENCH_TMUX_SOCKET: testSocketName(),
          K_BENCH_ALLOWED_LOGIN: "owner@example.com",
        },
      },
    );
    let log = "";
    server.stdout.on("data", (chunk) => {
      log += chunk;
    });
    server.stderr.on("data", (chunk) => {
      log += chunk;
    });
    try {
      await pollUntil(() => log.includes("listening on"), {
        description: "the server to start",
      }).catch((error) => {
        throw new Error(`${error.message}\nserver output:\n${log}`);
      });
      // The startup line names the version, and the page is the real built front end.
      expect(log).toContain(pkg.version);
      const page = await fetch(`http://127.0.0.1:${port}/`, {
        headers: { [LOGIN_HEADER]: "owner@example.com" },
      });
      expect(page.status).toBe(200);
      expect(await page.text()).toContain('<div id="root">');
    } finally {
      server.kill("SIGTERM");
    }
  });

  describe("install --dry-run", () => {
    it("describes the install and changes nothing", () => {
      const stubs = new Stubs();
      const result = runKBench(
        pkg,
        ["install", "--dry-run", "--login", "owner@example.com"],
        {
          stubs,
        },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("dry run");
      expect(result.stdout).toContain("owner@example.com");
      expect(result.stdout).toContain("--https=443");
      expect(result.stdout).toContain(join(result.home, "Library/LaunchAgents"));
      expect(readdirSync(result.home)).toEqual([]);
      expect(stubs.tailscaleWrites()).toEqual([]);
      expect(stubs.launchctlCalls()).toEqual([]);
    });

    it("fails when tmux is missing, even as a dry run", () => {
      const result = runKBench(pkg, ["install", "--dry-run"], {
        stubs: new Stubs({ tmux: false }),
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(/tmux/);
    });

    it("fails clearly on a Node older than 26, before anything else, even as a dry run", () => {
      const stubs = new Stubs({ nodeVersion: "25.9.0" });
      const result = runKBench(pkg, ["install", "--dry-run"], { stubs });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(/Node/);
      expect(result.stderr).toContain("25.9.0");
      expect(result.stderr).toContain("26");
      expect(result.stdout).not.toContain("would:");
    });

    it("ends with the URL k-bench is reachable at", () => {
      const result = runKBench(pkg, ["install", "--dry-run"], { stubs: new Stubs() });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(`https://${STUB_DNS_NAME}/`);
    });
  });

  describe("install when the HTTPS port is already in use", () => {
    const elsewhere = serveStatusOf([443, "http://127.0.0.1:3000"]);
    const dryRun = (args: string[], serveStatus: unknown) => {
      const stubs = new Stubs({ tailscale: { serveStatus } });
      return {
        stubs,
        result: runKBench(pkg, ["install", "--dry-run", ...args], { stubs }),
      };
    };

    it("stops, names both ways out and changes nothing", () => {
      const { stubs, result } = dryRun([], elsewhere);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("http://127.0.0.1:3000");
      expect(result.stderr).toContain("--https-port");
      expect(result.stderr).toContain("--force");
      expect(result.stdout).not.toContain("would:");
      expect(readdirSync(result.home)).toEqual([]);
      expect(stubs.tailscaleWrites()).toEqual([]);
      expect(stubs.launchctlCalls()).toEqual([]);
    });

    it("goes ahead with --force", () => {
      const { result } = dryRun(["--force"], elsewhere);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("--https=443");
      expect(result.stdout).toContain(`https://${STUB_DNS_NAME}/`);
    });

    it("goes ahead on another port with --https-port, and says where it is", () => {
      const { result } = dryRun(["--https-port", "8443"], elsewhere);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("--https=8443");
      expect(result.stdout).toContain(`https://${STUB_DNS_NAME}:8443/`);
    });

    it("stops on the chosen port too, when that one is taken", () => {
      const { result } = dryRun(
        ["--https-port", "8443"],
        serveStatusOf([8443, "http://127.0.0.1:7690"]),
      );
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("http://127.0.0.1:7690");
    });

    it("reinstalls over k-bench's own entry without --force", () => {
      const { result } = dryRun([], serveStatusOf([443, "http://127.0.0.1:7680"]));
      expect(result.status, result.stderr).toBe(0);
      // Its own entry is updated in place, not removed first.
      expect(result.stdout).not.toContain("remove what is on port");
    });

    it("reinstalls on the second port when k-bench is published on two, without --force", () => {
      // 443 from an earlier install, 8443 from `install --https-port 8443`.
      const { result } = dryRun(
        ["--https-port", "8443"],
        serveStatusOf([443, "http://127.0.0.1:7680"], [8443, "http://127.0.0.1:7680"]),
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).not.toContain("remove what is on port");
    });

    it("stops when another service shares the port with k-bench's address", () => {
      const status = serveStatusOf([443, "http://127.0.0.1:7680"]) as {
        Web: Record<string, { Handlers: Record<string, unknown> }>;
      };
      for (const web of Object.values(status.Web)) {
        web.Handlers["/api"] = { Proxy: "http://127.0.0.1:9000" };
      }
      const { result } = dryRun([], status);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("--force");
    });

    it("stops when the port is a raw TCP forward", () => {
      const { result } = dryRun(["--https-port", "5432"], {
        TCP: { "5432": { TCPForward: "127.0.0.1:5432" } },
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("127.0.0.1:5432");
    });

    it("rejects a port that is not a port", () => {
      const { result } = dryRun(["--https-port", "https"], {});
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("--https-port");
    });
  });

  describe("status", () => {
    const LOGIN = "owner@example.com";
    let server: PackedServer | undefined;
    afterEach(() => server?.stop());

    /**
     * A healthy setup: tmux, a logged-in Tailscale with certificates and k-bench published,
     * a loaded LaunchAgent, an installed app and a real running server. Each part can be
     * broken.
     */
    async function setup(
      broken: {
        tmux?: boolean;
        tailscaleStatus?: unknown;
        launchAgentLoaded?: boolean;
        helperLoaded?: boolean;
        /** What the Helper recorded about folder access. Default: everything allowed. */
        access?: object;
        /** The tmux server Sessions run in, or null. Default: the Helper's, process 71. */
        tmuxPid?: number | null;
        serverUp?: boolean;
        /** The only login the server admits. Default: the logged-in Tailscale user. */
        serverLogin?: string;
      } = {},
    ) {
      server =
        broken.serverUp === false
          ? undefined
          : await startPackedServer(pkg, broken.serverLogin ?? LOGIN);
      const port = server?.port ?? (await freePort());
      const stubs = new Stubs({
        tmux: broken.tmux,
        tailscale: {
          status: broken.tailscaleStatus ?? {
            ...HEALTHY_TAILSCALE_STATUS,
            BackendState: "Running",
            CertDomains: [STUB_DNS_NAME],
          },
          serveStatus: serveStatusOf([443, `http://127.0.0.1:${port}`]),
        },
        launchctl: {
          loaded: [
            ...((broken.launchAgentLoaded ?? true) ? ["com.k-bench.server"] : []),
            ...((broken.helperLoaded ?? true) ? [HELPER_LABEL] : []),
          ],
        },
        tmuxServer:
          broken.tmuxPid === null
            ? undefined
            : { pid: broken.tmuxPid ?? 71, sessions: ["kb-1"] },
      });
      const { home } = homeWithHelper({
        tmuxPid: 71,
        access: broken.access ?? { done: true, folders: { Documents: "allowed" } },
      });
      const appDir = join(home, "Library/Application Support/k-bench/app");
      mkdirSync(appDir, { recursive: true });
      writeFileSync(
        join(appDir, "build-info.json"),
        JSON.stringify({ version: "9.8.7", installedAt: "2026-01-01T00:00:00.000Z" }),
      );
      const result = runKBench(pkg, ["status"], {
        stubs,
        home,
        // Where the throwaway server listens, instead of the Installed instance's 7680.
        env: { K_BENCH_STATUS_PORT: String(port) },
      });
      return { result, stubs };
    }

    it("passes for a healthy setup, shows the version and URL, and changes nothing", async () => {
      const { result, stubs } = await setup();
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(result.stdout).not.toContain("FAIL");
      expect(result.stdout).not.toContain("note");
      expect(result.stdout).toContain("9.8.7");
      expect(result.stdout).toContain(`https://${STUB_DNS_NAME}/`);
      expect(stubs.tailscaleWrites()).toEqual([]);
      expect(stubs.launchctlCalls().every((call) => call.startsWith("print "))).toBe(
        true,
      );
    });

    it("notes folders the owner hasn't allowed, which is no failure", async () => {
      const { result } = await setup({
        access: { done: true, folders: { Documents: "denied", Desktop: "allowed" } },
      });
      expect(result.status, result.stdout).toBe(0);
      expect(result.stdout).toMatch(/note.*Documents/);
      expect(result.stdout).not.toMatch(/note.*Desktop/);
      expect(result.stdout).toMatch(/fix:.*Files & Folders/);
    });

    it("notes that macOS is still waiting for an answer", async () => {
      const { result } = await setup({ access: { done: false, folders: {} } });
      expect(result.status, result.stdout).toBe(0);
      expect(result.stdout).toMatch(/note.*waiting/);
    });

    it("notes Sessions still running outside the Helper", async () => {
      const { result } = await setup({ tmuxPid: 5 });
      expect(result.status, result.stdout).toBe(0);
      expect(result.stdout).toMatch(/note.*1 running Session /);
      expect(result.stdout).toMatch(/fix:.*k-bench restart-sessions/);
    });

    it("fails with a fix when the Helper isn't running, as no Session could start", async () => {
      const { result } = await setup({ helperLoaded: false });
      expect(result.status).not.toBe(0);
      expect(result.stdout).toMatch(/FAIL.*Helper/);
      expect(result.stdout).toContain("k-bench install");
    });

    it("fails with a fix when the Helper has no tmux server running", async () => {
      const { result } = await setup({ tmuxPid: null });
      expect(result.status).not.toBe(0);
      expect(result.stdout).toMatch(/FAIL.*tmux is running/);
      expect(result.stdout).toContain("k-bench install");
    });

    it("fails with a fix when tmux is missing", async () => {
      const { result } = await setup({ tmux: false });
      expect(result.status).not.toBe(0);
      expect(result.stdout).toMatch(/FAIL.*tmux/);
      expect(result.stdout).toContain("brew install tmux");
    });

    it("fails with a fix when Tailscale is not logged in", async () => {
      const { result } = await setup({ tailscaleStatus: { BackendState: "NeedsLogin" } });
      expect(result.status).not.toBe(0);
      expect(result.stdout).toMatch(/FAIL.*logged in/);
      expect(result.stdout).toMatch(/fix:.*log in/i);
    });

    it("fails with a fix when HTTPS certificates are not available", async () => {
      const { result } = await setup({
        tailscaleStatus: { ...HEALTHY_TAILSCALE_STATUS, BackendState: "Running" },
      });
      expect(result.status).not.toBe(0);
      expect(result.stdout).toMatch(/FAIL.*HTTPS/);
      expect(result.stdout).toContain("login.tailscale.com/admin/dns");
    });

    it("fails with a fix when the server does not admit the logged-in Tailscale user", async () => {
      const { result } = await setup({ serverLogin: "someone-else@example.com" });
      expect(result.status).not.toBe(0);
      expect(result.stdout).toMatch(/FAIL.*health check.*refused the login/);
      expect(result.stdout).toContain("k-bench install");
    });

    it("fails with fixes when the LaunchAgent is not loaded and the server is down", async () => {
      const { result } = await setup({ launchAgentLoaded: false, serverUp: false });
      expect(result.status).not.toBe(0);
      expect(result.stdout).toMatch(/FAIL.*LaunchAgent/);
      expect(result.stdout).toMatch(/FAIL.*health check/);
      expect(result.stdout).toContain("k-bench install");
    });
  });
});

describe("the packed k-bench command: uninstall", () => {
  // k-bench published on 8443 beside another service on 443.
  const serveStatus = () => {
    const own = serveStatusOf([8443, "http://127.0.0.1:7680"]) as {
      TCP: object;
      Web: object;
    };
    const other = serveStatusOf([443, "http://127.0.0.1:3000"]) as typeof own;
    return { TCP: { ...own.TCP, ...other.TCP }, Web: { ...own.Web, ...other.Web } };
  };
  const installedStubs = () =>
    new Stubs({
      launchctl: { loaded: true },
      tailscale: { serveStatus: serveStatus() },
      tmuxServer: { pid: 71, sessions: ["kb-1"] },
    });

  /** A HOME laid out as `k-bench install` leaves it. */
  function installedHome() {
    const home = packedTempDir();
    const dataDir = join(home, "Library/Application Support/k-bench");
    const paths = {
      plist: join(home, "Library/LaunchAgents/com.k-bench.server.plist"),
      helperPlist: join(home, "Library/LaunchAgents/com.k-bench.helper.plist"),
      helper: join(dataDir, "helper"),
      app: join(dataDir, "app"),
      database: join(dataDir, "k-bench.db"),
      log: join(home, "Library/Logs/k-bench/k-bench.log"),
    };
    for (const file of [
      paths.plist,
      paths.helperPlist,
      join(paths.helper, "tmux.pid"),
      join(paths.app, "package.json"),
      paths.database,
      paths.log,
    ]) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "x");
    }
    return { home, dataDir, ...paths };
  }

  const endedTmux = (stubs: Stubs) =>
    stubs.tmuxCalls().some((call) => call.includes("kill-server"));

  it("--dry-run says it removes the service and keeps the data, and changes nothing", () => {
    const { home, dataDir, ...paths } = installedHome();
    const stubs = installedStubs();
    const result = runKBench(pkg, ["uninstall", "--dry-run"], { stubs, home });
    expect(result.status, result.stderr).toBe(0);
    // It names what goes, and what stays...
    expect(result.stdout).toContain(paths.plist);
    expect(result.stdout).toContain(paths.app);
    expect(result.stdout).toContain(paths.helperPlist);
    expect(result.stdout).toContain(paths.helper);
    expect(result.stdout).toMatch(/would keep/i);
    expect(result.stdout).toContain(dataDir);
    // ...only k-bench's own entry (8443) of the two on the tailnet...
    expect(result.stdout).toContain("--https=8443 off");
    expect(result.stdout).not.toContain("--https=443");
    // ...and nothing was touched.
    for (const path of Object.values(paths)) expect(existsSync(path), path).toBe(true);
    expect(stubs.tailscaleWrites()).toEqual([]);
    expect(stubs.launchctlCalls().every((call) => call.startsWith("print "))).toBe(true);
    expect(endedTmux(stubs)).toBe(false);
  });

  it("--purge --dry-run says it deletes the data and ends every Session, and changes nothing", () => {
    const { home, dataDir, ...paths } = installedHome();
    const stubs = installedStubs();
    const result = runKBench(pkg, ["uninstall", "--purge", "--dry-run"], {
      stubs,
      home,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/delete.*data/i);
    expect(result.stdout).toContain(dataDir);
    expect(result.stdout).toMatch(/ends? every Session/i);
    for (const path of Object.values(paths)) expect(existsSync(path), path).toBe(true);
    expect(stubs.tailscaleWrites()).toEqual([]);
    expect(endedTmux(stubs)).toBe(false);
  });

  it("--dry-run works, and says there is nothing to remove, when k-bench is not installed", () => {
    for (const args of [["--dry-run"], ["--purge", "--dry-run"]]) {
      const stubs = new Stubs();
      const result = runKBench(pkg, ["uninstall", ...args], { stubs });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toMatch(/no LaunchAgent/i);
      expect(result.stdout).toMatch(/no tailscale serve entry/i);
      expect(result.stdout).toMatch(/no app folder/i);
      expect(readdirSync(result.home)).toEqual([]);
      expect(stubs.tailscaleWrites()).toEqual([]);
    }
  });

  it("removes the service but keeps the data and the Sessions; --purge removes the rest", () => {
    const { home, dataDir, ...paths } = installedHome();
    const stubs = installedStubs();
    const first = runKBench(pkg, ["uninstall"], { stubs, home });
    expect(first.status, first.stderr).toBe(0);
    expect(existsSync(paths.plist)).toBe(false);
    expect(existsSync(paths.app)).toBe(false);
    expect(existsSync(paths.helperPlist)).toBe(false);
    expect(existsSync(paths.helper)).toBe(false);
    expect(existsSync(paths.database)).toBe(true);
    expect(
      stubs
        .launchctlCalls()
        .some((call) => /^bootout .*com\.k-bench\.server$/.test(call)),
    ).toBe(true);
    expect(
      stubs
        .launchctlCalls()
        .some((call) => /^bootout .*com\.k-bench\.helper$/.test(call)),
    ).toBe(true);
    // The other service on 443 is left alone.
    expect(stubs.tailscaleWrites()).toEqual(["serve --https=8443 off"]);
    expect(endedTmux(stubs)).toBe(false);
    expect(first.stdout).toMatch(/kept/i);

    const purge = runKBench(pkg, ["uninstall", "--purge"], { stubs, home });
    expect(purge.status, purge.stderr).toBe(0);
    expect(existsSync(dataDir)).toBe(false);
    expect(existsSync(paths.log)).toBe(false);
    expect(stubs.tmuxCalls()).toContain("-L k-bench kill-server");
  });
});

describe("the packed k-bench command: uninstall with k-bench published on two ports", () => {
  it("removes k-bench's entry on every port, and nothing else", () => {
    // k-bench on 443 and 8443 (an earlier install, then `--https-port 8443`), a service on 10000.
    const stubs = new Stubs({
      launchctl: { loaded: true },
      tailscale: {
        serveStatus: serveStatusOf(
          [443, "http://127.0.0.1:7680"],
          [8443, "http://127.0.0.1:7680"],
          [10000, "http://127.0.0.1:3000"],
        ),
      },
    });
    const result = runKBench(pkg, ["uninstall"], { stubs });
    expect(result.status, result.stderr).toBe(0);
    expect(stubs.tailscaleWrites().sort()).toEqual([
      "serve --https=443 off",
      "serve --https=8443 off",
    ]);
  });
});

const HELPER_LABEL = "com.k-bench.helper";
const dataDirIn = (home: string) => join(home, "Library/Application Support/k-bench");

/** A HOME whose Helper is installed, holding what the Helper itself records. */
function homeWithHelper(
  helper: { access?: object; tmuxPid?: number; version?: string } = {},
) {
  const home = packedTempDir();
  const helperDir = join(dataDirIn(home), "helper");
  mkdirSync(helperDir, { recursive: true });
  cpSync(
    join(pkg.packageDir, "dist/helper/k-bench.app"),
    join(helperDir, "k-bench.app"),
    {
      recursive: true,
    },
  );
  if (helper.version) {
    const plist = join(helperDir, "k-bench.app/Contents/Info.plist");
    execFileSync("plutil", [
      "-replace",
      "CFBundleVersion",
      "-string",
      helper.version,
      plist,
    ]);
  }
  if (helper.access) {
    writeFileSync(join(helperDir, "access.json"), JSON.stringify(helper.access));
  }
  if (helper.tmuxPid) writeFileSync(join(helperDir, "tmux.pid"), `${helper.tmuxPid}\n`);
  return { home, helperDir };
}

describe("the packed k-bench command: the Helper", () => {
  const sessions = ["kb-1", "kb-2", "something-else"];
  const killed = (stubs: Stubs) =>
    stubs.tmuxCalls().filter((call) => call.includes("kill-server")).length;

  it("ships it runnable and with its signature intact", () => {
    const app = join(pkg.packageDir, "dist/helper/k-bench.app");
    execFileSync("codesign", ["--verify", "--strict", app]);
    const run = spawnSync(join(app, "Contents/MacOS/k-bench"), [], { encoding: "utf8" });
    expect(run.stderr).toContain("usage");
  });

  describe("install --dry-run", () => {
    const dryRun = (stubs: Stubs, home?: string) =>
      runKBench(pkg, ["install", "--dry-run"], { stubs, home });

    it("installs it when there is none, or one with another version", () => {
      for (const home of [undefined, homeWithHelper({ version: "0" }).home]) {
        const result = dryRun(new Stubs(), home);
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toMatch(/would: install the Helper/);
        expect(result.stdout).toContain("click Allow");
      }
    });

    it("keeps one of the same version, so the owner's access lasts", () => {
      const { home } = homeWithHelper();
      const result = dryRun(new Stubs({ launchctl: { loaded: true } }), home);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toMatch(/keep the Helper/);
      expect(result.stdout).not.toMatch(/install the Helper/);
    });

    it("says when running Sessions are still outside it, and leaves them running", () => {
      const stubs = new Stubs({ tmuxServer: { pid: 71, sessions } });
      const result = dryRun(stubs);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toMatch(/2 running Sessions/);
      expect(result.stdout).toContain("k-bench restart-sessions");
      expect(killed(stubs)).toBe(0);
    });

    it("says so too when it would replace the Helper they run under", () => {
      const { home } = homeWithHelper({ tmuxPid: 71, version: "0" });
      const stubs = new Stubs({ tmuxServer: { pid: 71, sessions } });
      expect(dryRun(stubs, home).stdout).toMatch(/2 running Sessions/);
    });

    it("says nothing about Sessions that already run under it", () => {
      const { home } = homeWithHelper({ tmuxPid: 71 });
      const stubs = new Stubs({
        tmuxServer: { pid: 71, sessions },
        launchctl: { loaded: true },
      });
      expect(dryRun(stubs, home).stdout).not.toContain("restart-sessions");
    });
  });

  describe("restart-sessions", () => {
    const run = (
      options: {
        input?: string;
        args?: string[];
        loaded?: boolean;
        tmuxPid?: number;
      } = {},
    ) => {
      const stubs = new Stubs({
        tmuxServer: { pid: 71, sessions },
        launchctl: { loaded: options.loaded ?? true },
      });
      const { home } = homeWithHelper({ tmuxPid: options.tmuxPid });
      const result = runKBench(pkg, ["restart-sessions", ...(options.args ?? [])], {
        stubs,
        home,
        input: options.input,
      });
      return { result, stubs };
    };

    it("says how many Sessions it will stop, and stops them once the owner agrees", () => {
      const { result, stubs } = run({ input: "y\n" });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toMatch(/2 running Sessions/);
      expect(killed(stubs)).toBe(1);
    });

    it("stops nothing when the owner says no, or nothing", () => {
      for (const input of ["n\n", "\n", ""]) {
        const { result, stubs } = run({ input });
        expect(result.status).not.toBe(0);
        expect(killed(stubs)).toBe(0);
      }
    });

    it("doesn't ask with --yes", () => {
      const { result, stubs } = run({ args: ["--yes"] });
      expect(result.status, result.stderr).toBe(0);
      expect(killed(stubs)).toBe(1);
    });

    it("stops nothing when the Sessions already run under the Helper", () => {
      const { result, stubs } = run({ tmuxPid: 71, input: "y\n" });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toMatch(/already/);
      expect(killed(stubs)).toBe(0);
    });

    it("stops nothing when the Helper isn't there to start them again", () => {
      const { result, stubs } = run({ loaded: false, input: "y\n" });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("k-bench install");
      expect(killed(stubs)).toBe(0);
    });
  });
});

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolvePort(port));
    });
  });
}
