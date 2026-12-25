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
import { dirname, join } from "node:path";
import { SESSION_PREFIX } from "../src/server/config.ts";
import {
  launchAgentLoaded,
  launchAgentPlistPath,
  launchdDomain,
  logPath,
  succeeds,
  waitUntil,
} from "./command-lib.ts";
import { helperLaunchAgentPlist } from "./install-lib.ts";

/** The label of the Helper's own LaunchAgent. */
export const HELPER_LABEL = "com.k-bench.helper";

/** Inside the Helper app: its program, and the file that holds its version. */
export const HELPER_EXECUTABLE = "Contents/MacOS/k-bench";
export const HELPER_INFO = "Contents/Info.plist";

/** The Installed instance, as far as the Helper is concerned. */
export interface HelperInstance {
  dataDir: string;
  /** The tmux program, by its absolute path. */
  tmux: string;
  tmuxSocket: string;
}

/** How long an install waits for the owner to answer macOS's questions about folders. */
const ANSWER_WAIT_MS = 120_000;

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
 * damaged, which macOS wouldn't run and wouldn't give its access to either.
 */
export function keepsHelper(dataDir: string, packagedInfoPlist: string): boolean {
  const { app } = helperPaths(dataDir);
  const installed = versionIn(join(app, HELPER_INFO));
  return (
    installed !== undefined &&
    installed === versionIn(packagedInfoPlist) &&
    succeeds("codesign", ["--verify", app])
  );
}

async function stopHelper(): Promise<void> {
  if (!launchAgentLoaded(HELPER_LABEL)) return;
  succeeds("launchctl", ["bootout", `${launchdDomain()}/${HELPER_LABEL}`]);
  if (!(await waitUntil(() => !launchAgentLoaded(HELPER_LABEL)))) {
    throw new Error("launchd did not stop the Helper");
  }
}

/** Runs tmux on the instance's socket, never starting a server. Undefined when it failed. */
function runTmux(
  { tmux, tmuxSocket }: Pick<HelperInstance, "tmux" | "tmuxSocket">,
  args: string[],
): string | undefined {
  const { TMUX: _tmux, TMUX_PANE: _pane, ...env } = process.env;
  const result = spawnSync(tmux, ["-N", "-L", tmuxSocket, ...args], {
    encoding: "utf8",
    env,
  });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

/**
 * Has the tmux server end with its last Session, at once if it has none. The Helper's runs
 * without any, which it mustn't once that Helper is gone.
 */
function endServerWhenEmpty(instance: HelperInstance): void {
  runTmux(instance, ["set-option", "-s", "exit-empty", "on"]);
}

/** Ends the tmux server, and so every Session. False when tmux couldn't. */
export function endServer(instance: HelperInstance): boolean {
  return runTmux(instance, ["kill-server"]) !== undefined;
}

/** Stops the Helper, if it runs, and removes it. Running Sessions carry on. */
export async function removeHelper(
  dataDir: string,
  /** Undefined when tmux isn't installed. */
  instance: HelperInstance | undefined,
): Promise<void> {
  const { dir, plist } = helperPaths(dataDir);
  await stopHelper();
  if (instance) endServerWhenEmpty(instance);
  rmSync(plist, { force: true });
  rmSync(dir, { recursive: true, force: true });
}

/** Replaces the owner's Helper with the packaged one. `startHelper` then runs it. */
export async function replaceHelper(
  instance: HelperInstance,
  packagedApp: string,
): Promise<void> {
  const { dir, app, tmuxPid } = helperPaths(instance.dataDir);
  await stopHelper();
  // A tmux server an earlier Helper started isn't this one's, which macOS sees as another app.
  endServerWhenEmpty(instance);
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
export async function startHelper(instance: HelperInstance): Promise<void> {
  const { dir, app, access, plist } = helperPaths(instance.dataDir);
  const contents = helperLaunchAgentPlist({
    label: HELPER_LABEL,
    executable: join(app, HELPER_EXECUTABLE),
    tmux: instance.tmux,
    tmuxSocket: instance.tmuxSocket,
    stateDir: dir,
    home: homedir(),
    logPath: logPath(),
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

/** What the owner should know about their folder access, each with what to do about it. */
export function folderAccessProblems(
  access: FolderAccessReport | undefined,
): Array<{ problem: string; fix: string }> {
  const problems: Array<{ problem: string; fix: string }> = [];
  if (access?.denied.length) {
    problems.push({
      problem: `macOS keeps your Sessions out of ${access.denied.join(", ")}`,
      fix: "open System Settings > Privacy & Security > Files & Folders on this Mac, turn the folders on under k-bench, then run `k-bench install`",
    });
  }
  if (access && !access.done) {
    problems.push({
      problem: "macOS is waiting for an answer on this Mac's screen",
      fix: "click Allow there for each folder you want your Sessions to use",
    });
  }
  return problems;
}

/** Whether a tmux server answers on the instance's socket: without one no Session can run. */
export function serverAnswers(instance: HelperInstance): boolean {
  return serverPid(instance) !== undefined;
}

function serverPid(instance: HelperInstance): string | undefined {
  return runTmux(instance, ["display-message", "-p", "#{pid}"]) || undefined;
}

/**
 * How many running Sessions are outside the Helper: in a tmux server an earlier k-bench, or
 * an earlier Helper, started. They lack its folder access until they are restarted. With
 * `replacing`, as they will be once the Helper has been replaced: all of them.
 */
export function sessionsOutsideHelper(
  instance: HelperInstance,
  { replacing = false }: { replacing?: boolean } = {},
): number {
  const running = serverPid(instance);
  if (!running) return 0;
  const { tmuxPid } = helperPaths(instance.dataDir);
  const own = existsSync(tmuxPid) ? readFileSync(tmuxPid, "utf8").trim() : undefined;
  if (own === running && !replacing) return 0;
  const names = runTmux(instance, ["list-sessions", "-F", "#{session_name}"]) ?? "";
  return names.split("\n").filter((name) => name.startsWith(SESSION_PREFIX)).length;
}

/** "1 running Session" or "2 running Sessions". */
export function describeSessions(count: number): string {
  return `${count} running ${count === 1 ? "Session" : "Sessions"}`;
}
