// The packed `k-bench` command as a process: the real package, built with `npm pack`,
// installed into a throwaway prefix, and run with stub `tailscale`, `tmux` and `launchctl`
// programs first on PATH. See docs/internals/test-seams.md (Seam 3).
import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const temporaryFolders: string[] = [];

/** A fresh temp folder, removed by `cleanUpPacked()`. */
export function packedTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "kb-packed-"));
  temporaryFolders.push(dir);
  return dir;
}

export function cleanUpPacked(): void {
  packedPackagePromise = undefined;
  for (const dir of temporaryFolders.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface PackedPackage {
  /** Where `npm install -g --prefix` put the package: the folder holding `dist/`. */
  packageDir: string;
  /** The installed `k-bench` command. */
  bin: string;
  /** The version in the package's package.json. */
  version: string;
}

function npm(args: string[], cwd: string): string {
  // A clean environment: running under pnpm leaves npm_config_* and npm_lifecycle_*
  // variables behind that change what npm does.
  const result = spawnSync("npm", args, {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
  });
  if (result.status !== 0) {
    throw new Error(`npm ${args.join(" ")} failed:\n${result.stdout}\n${result.stderr}`);
  }
  return result.stdout;
}

let packedPackagePromise: Promise<PackedPackage> | undefined;

/**
 * Builds the package from this checkout, packs it and installs the tarball into a temp
 * prefix (never the real one), once per test process. The install fetches the package's
 * dependencies from the npm registry, as a stranger's `npm i -g` does, so it needs the
 * network and takes a while: call it from a `beforeAll` with a generous timeout.
 */
export function packedPackage(): Promise<PackedPackage> {
  packedPackagePromise ??= (async () => {
    const work = packedTempDir();
    const build = spawnSync("pnpm", ["build"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      // Vitest sets NODE_ENV=test, which would build React's development bundle.
      env: { ...process.env, NODE_ENV: "production" },
    });
    if (build.status !== 0) {
      throw new Error(`pnpm build failed:\n${build.stdout}\n${build.stderr}`);
    }
    // --ignore-scripts: `pnpm build` above already did what the package's prepack does.
    const packed = JSON.parse(
      npm(["pack", "--ignore-scripts", "--json", "--pack-destination", work], REPO_ROOT),
    ) as { filename: string }[];
    const tarball = join(work, packed[0]?.filename ?? "missing.tgz");
    const prefix = join(work, "prefix");
    npm(
      [
        "install",
        "--global",
        "--prefix",
        prefix,
        "--no-audit",
        "--no-fund",
        "--loglevel=error",
        tarball,
      ],
      work,
    );
    const packageDir = join(prefix, "lib/node_modules/@k-electron/k-bench");
    const version = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"))
      .version as string;
    return { packageDir, bin: join(prefix, "bin/k-bench"), version };
  })();
  return packedPackagePromise;
}

/** What a stub `tailscale` prints for `status --json` unless a test says otherwise. */
export const HEALTHY_TAILSCALE_STATUS = {
  Self: { UserID: 1, DNSName: "my-mac.example-tailnet.ts.net." },
  User: { "1": { LoginName: "owner@example.com" } },
};

/** The tailnet name in `HEALTHY_TAILSCALE_STATUS`, without the trailing dot. */
export const STUB_DNS_NAME = "my-mac.example-tailnet.ts.net";

/**
 * What `tailscale serve status --json` prints (the shape Tailscale itself prints) when
 * `tailscale serve --bg --https=<port> <proxy>` has been run, once per `[port, proxy]`.
 */
export function serveStatusOf(...services: [port: number, proxy: string][]): unknown {
  return {
    TCP: Object.fromEntries(services.map(([port]) => [String(port), { HTTPS: true }])),
    Web: Object.fromEntries(
      services.map(([port, proxy]) => [
        `${STUB_DNS_NAME}:${port}`,
        { Handlers: { "/": { Proxy: proxy } } },
      ]),
    ),
  };
}

export interface StubOptions {
  /** The Node version the stub `node` reports (`process.versions.node`). Default: the real one. */
  nodeVersion?: string;
  /** `false` leaves tmux off PATH. Default: present. */
  tmux?: boolean;
  /**
   * The tmux server the stub `tmux` answers for, until `kill-server`. Default: none running.
   */
  tmuxServer?: { pid: number; sessions: string[] };
  /** `false` leaves tailscale off PATH. Default: present, logged in, serving nothing. */
  tailscale?:
    | false
    | {
        /** Printed by `tailscale status --json` (an object is stringified). */
        status?: unknown;
        /** Printed by `tailscale serve status --json`. */
        serveStatus?: unknown;
      };
  /** `false` leaves launchctl off PATH. `loaded` is whether `launchctl print` succeeds, or for which labels. */
  launchctl?: false | { loaded?: boolean | string[] };
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * A folder of stub programs to put first on PATH, with bash 3.2-safe (plain `sh`) scripts.
 * - `tailscale` answers `status --json` and `serve status --json` from files a test can
 *   rewrite with `setStatus` and `setServeStatus`. Any other invocation is a change to the
 *   tailnet, and is recorded: `tailscaleWrites()`.
 * - `tmux` records every call (`tmuxCalls()`) and answers what `tmuxServer` says;
 *   `launchctl` records every call (`launchctlCalls()`).
 * - `node` is a link to the running Node (or, with `nodeVersion`, the running Node reporting
 *   that version), so `#!/usr/bin/env node` works with a PATH that holds nothing else (in
 *   particular, no real tmux or tailscale).
 */
export class Stubs {
  readonly dir = packedTempDir();

  constructor(options: StubOptions = {}) {
    const state = this.dir;
    if (options.nodeVersion === undefined) {
      symlinkSync(process.execPath, join(state, "node"));
    } else {
      // The real Node, told to report another version before anything else runs.
      writeFileSync(
        join(state, "node-version.mjs"),
        `Object.defineProperty(process.versions, "node", { value: "${options.nodeVersion}" });\n`,
      );
      this.script(
        "node",
        `exec '${process.execPath}' --import '${state}/node-version.mjs' "$@"`,
      );
    }
    if (options.tmux !== false) {
      const server = options.tmuxServer;
      if (server) writeFileSync(join(state, "tmux-server"), "");
      const sessions = (server?.sessions ?? []).map((name) => `echo '${name}'`);
      this.script(
        "tmux",
        `echo "$*" >> '${state}/tmux.log'
if [ ! -e '${state}/tmux-server' ]; then echo 'no server running' >&2; exit 1; fi
case "$*" in
  *display-message*) echo '${server?.pid}' ;;
  *list-sessions*) ${[":", ...sessions].join("; ")} ;;
  *kill-server*) rm '${state}/tmux-server' ;;
esac`,
      );
    }
    if (options.tailscale !== false) {
      this.setStatus(options.tailscale?.status ?? HEALTHY_TAILSCALE_STATUS);
      this.setServeStatus(options.tailscale?.serveStatus ?? {});
      this.script(
        "tailscale",
        `case "$1" in
  status) cat '${state}/tailscale-status.json'; exit 0 ;;
  serve) if [ "$2" = status ]; then cat '${state}/tailscale-serve-status.json'; exit 0; fi ;;
esac
echo "$*" >> '${state}/tailscale-writes.log'`,
      );
    }
    if (options.launchctl !== false) {
      const loaded = options.launchctl?.loaded ?? false;
      const labels = Array.isArray(loaded) ? loaded : loaded ? ["*"] : [];
      this.script(
        "launchctl",
        `echo "$*" >> '${state}/launchctl.log'
label="\${2##*/}"
if [ "$1" = bootout ]; then touch "${state}/unloaded-$label"; fi
if [ "$1" = print ]; then
  if [ -e "${state}/unloaded-$label" ]; then exit 113; fi
  case "$2" in
    ${labels.map((label) => `*/${label}) exit 0 ;;`).join("\n    ")}
  esac
  exit 113
fi`,
      );
    }
  }

  private script(name: string, body: string): void {
    const path = join(this.dir, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
  }

  setStatus(status: unknown): void {
    writeFileSync(join(this.dir, "tailscale-status.json"), asText(status));
  }

  setServeStatus(serveStatus: unknown): void {
    writeFileSync(join(this.dir, "tailscale-serve-status.json"), asText(serveStatus));
  }

  private lines(file: string): string[] {
    const path = join(this.dir, file);
    return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : [];
  }

  /** The `tailscale` invocations that would have changed the tailnet, as argument lines. */
  tailscaleWrites(): string[] {
    return this.lines("tailscale-writes.log");
  }

  /** Every `launchctl` invocation, as argument lines. */
  launchctlCalls(): string[] {
    return this.lines("launchctl.log");
  }

  /** Every `tmux` invocation, as argument lines. */
  tmuxCalls(): string[] {
    return this.lines("tmux.log");
  }

  /** PATH for a `k-bench` process: the stubs, then only the system tools `env` needs. */
  get path(): string {
    return `${this.dir}:/usr/bin:/bin`;
  }
}

/**
 * Runs the packed `k-bench` with `args`. HOME is a fresh empty folder unless given, so the
 * command cannot touch the real machine; the environment holds nothing else.
 */
export function runKBench(
  pkg: PackedPackage,
  args: string[],
  options: {
    stubs: Stubs;
    home?: string;
    env?: Record<string, string>;
    /** What the owner types. Default: nothing. */
    input?: string;
  },
): SpawnSyncReturns<string> & { home: string } {
  const home = options.home ?? mkHome();
  const result = spawnSync(pkg.bin, args, {
    encoding: "utf8",
    input: options.input ?? "",
    env: { HOME: home, PATH: options.stubs.path, ...options.env },
  });
  return Object.assign(result, { home });
}

function mkHome(): string {
  const home = packedTempDir();
  mkdirSync(home, { recursive: true });
  return home;
}
