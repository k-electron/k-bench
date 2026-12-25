// What the `k-bench` commands know about the Helper (ADR-0012): where it is installed, when
// an install must leave it alone, what it recorded about folder access, and whether the
// running Sessions are its own. The Helper itself is `helper/helper.c`.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import {
  launchAgentLoaded,
  launchAgentPlistPath,
  launchdDomain,
  logPath,
  succeeds,
  waitUntil,
} from "./command-lib.ts";
import { launchAgentPlist } from "./install-lib.ts";

/** The label of the Helper's own LaunchAgent. */
export const HELPER_LABEL = "com.k-bench.helper";

/** How long an install waits for the owner to answer macOS's questions about folders. */
const ANSWER_WAIT_MS = 120_000;

/** Where the owner turns a folder on after refusing it. */
export const FOLDER_ACCESS_FIX =
  "open System Settings > Privacy & Security > Files & Folders on this Mac, turn the folders on under k-bench, then run `k-bench install`";

/** The Helper's files, in the data folder but outside `app/`, which every install replaces. */
export function helperPaths(dataDir: string) {
  const dir = join(dataDir, "helper");
  return {
    dir,
    app: join(dir, "k-bench.app"),
    /** Written by the Helper: which protected folders macOS lets it open. */
    access: join(dir, "access.json"),
    /** Written by the Helper: the process ID of the tmux server it started. */
    tmuxPid: join(dir, "tmux.pid"),
    plist: launchAgentPlistPath(HELPER_LABEL),
  };
}

function versionIn(infoPlist: string): string | undefined {
  try {
    const text = readFileSync(infoPlist, "utf8");
    return /<key>CFBundleVersion<\/key>\s*<string>([^<]+)</.exec(text)?.[1];
  } catch {
    return undefined;
  }
}

/**
 * Whether the owner's Helper stays as it is. The access they gave belongs to that exact
 * build, so only another version replaces it, never merely different bytes; and one that is
 * damaged, which macOS wouldn't run.
 */
export function keepsHelper(dataDir: string, packagedInfoPlist: string): boolean {
  const { app } = helperPaths(dataDir);
  const installed = versionIn(join(app, "Contents/Info.plist"));
  return (
    installed !== undefined &&
    installed === versionIn(packagedInfoPlist) &&
    succeeds("codesign", ["--verify", "--strict", app])
  );
}

async function stopHelper(): Promise<void> {
  if (!launchAgentLoaded(HELPER_LABEL)) return;
  succeeds("launchctl", ["bootout", `${launchdDomain()}/${HELPER_LABEL}`]);
  if (!(await waitUntil(() => !launchAgentLoaded(HELPER_LABEL)))) {
    throw new Error("launchd did not stop the Helper");
  }
}

/** Stops the Helper, if it runs, and removes it. The tmux server, so every Session, stays. */
export async function removeHelper(dataDir: string): Promise<void> {
  const { dir, plist } = helperPaths(dataDir);
  await stopHelper();
  rmSync(plist, { force: true });
  rmSync(dir, { recursive: true, force: true });
}

/** Replaces the owner's Helper with the packaged one. `startHelper` then runs it. */
export async function replaceHelper(dataDir: string, packagedApp: string): Promise<void> {
  const { dir, app, tmuxPid } = helperPaths(dataDir);
  await stopHelper();
  // A tmux server an earlier Helper started isn't this one's, which macOS sees as another app.
  rmSync(tmuxPid, { force: true });
  mkdirSync(dir, { recursive: true });
  const staging = `${app}.staging`;
  rmSync(staging, { recursive: true, force: true });
  cpSync(packagedApp, staging, { recursive: true });
  rmSync(app, { recursive: true, force: true });
  renameSync(staging, app);
}

/**
 * Makes sure the installed Helper runs, and has it look at the protected folders again. One
 * that already runs as it should isn't restarted.
 */
export async function startHelper(options: {
  dataDir: string;
  tmux: string;
  tmuxSocket: string;
}): Promise<void> {
  const { dir, app, access, plist } = helperPaths(options.dataDir);
  // Not Node's folder, which can change with each Node update, and so restart the Helper.
  const path = [
    dirname(options.tmux),
    ...["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin"],
    ...["/usr/bin", "/bin", "/usr/sbin", "/sbin"],
  ];
  const contents = launchAgentPlist({
    label: HELPER_LABEL,
    program: [join(app, "Contents/MacOS/k-bench"), options.tmux, options.tmuxSocket, dir],
    workingDirectory: homedir(),
    logPath: logPath(),
    env: { PATH: [...new Set(path)].join(delimiter), HOME: homedir() },
  });
  rmSync(access, { force: true });
  const current = existsSync(plist) && readFileSync(plist, "utf8") === contents;
  if (current && launchAgentLoaded(HELPER_LABEL)) {
    succeeds("launchctl", ["kill", "SIGUSR1", `${launchdDomain()}/${HELPER_LABEL}`]);
    return;
  }
  await stopHelper();
  mkdirSync(dirname(plist), { recursive: true });
  mkdirSync(dirname(logPath()), { recursive: true });
  writeFileSync(plist, contents);
  if (!succeeds("launchctl", ["bootstrap", launchdDomain(), plist])) {
    throw new Error("launchd could not start the Helper");
  }
}

/** What macOS lets the Helper open, as it last recorded. */
export interface FolderAccessReport {
  /** Whether it has looked at every folder: until then macOS may be asking the owner. */
  done: boolean;
  allowed: string[];
  denied: string[];
}

/** Undefined when the Helper has recorded nothing. Reading it never makes macOS ask. */
export function readFolderAccess(dataDir: string): FolderAccessReport | undefined {
  try {
    const { done, folders } = JSON.parse(
      readFileSync(helperPaths(dataDir).access, "utf8"),
    ) as { done: boolean; folders: Record<string, string> };
    const named = (answer: string) =>
      Object.keys(folders).filter((name) => folders[name] === answer);
    return { done, allowed: named("allowed"), denied: named("denied") };
  } catch {
    return undefined;
  }
}

/** Waits a while for the owner's answers; returns what is known by then. */
export async function waitForFolderAccess(
  dataDir: string,
): Promise<FolderAccessReport | undefined> {
  await waitUntil(() => readFolderAccess(dataDir)?.done === true, ANSWER_WAIT_MS);
  return readFolderAccess(dataDir);
}

function tmuxOutput(tmux: string, socket: string, args: string[]): string | undefined {
  const { TMUX: _tmux, TMUX_PANE: _pane, ...env } = process.env;
  const result = spawnSync(tmux, ["-N", "-L", socket, ...args], {
    encoding: "utf8",
    env,
  });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

/**
 * How many running Sessions are outside the Helper: in a tmux server an earlier k-bench, or
 * an earlier Helper, started. They lack its folder access until they are restarted.
 */
export function sessionsOutsideHelper(options: {
  dataDir: string;
  tmux: string;
  tmuxSocket: string;
}): number {
  const { tmux, tmuxSocket, dataDir } = options;
  const running = tmuxOutput(tmux, tmuxSocket, ["display-message", "-p", "#{pid}"]);
  if (!running) return 0;
  const { tmuxPid } = helperPaths(dataDir);
  if (existsSync(tmuxPid) && readFileSync(tmuxPid, "utf8").trim() === running) return 0;
  const names = tmuxOutput(tmux, tmuxSocket, ["list-sessions", "-F", "#{session_name}"]);
  return (names ?? "").split("\n").filter((name) => name.startsWith("kb-")).length;
}

/** "1 running Session" or "2 running Sessions". */
export function runningSessions(count: number): string {
  return `${count} running ${count === 1 ? "Session" : "Sessions"}`;
}
