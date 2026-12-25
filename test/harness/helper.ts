import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildHelper } from "../../scripts/build-helper.ts";
import { HELPER_EXECUTABLE } from "../../scripts/helper-lib.ts";
import { pollUntil } from "./poll.ts";
import { tmuxServerPid } from "./tmux.ts";

/**
 * The real Helper (`helper/helper.c`), run on a throwaway tmux socket. Its home folder is a
 * temp one, always: with the owner's, it would ask macOS for their real Documents.
 */
export class TestHelper {
  private static built: string | undefined;
  private process: ChildProcess | undefined;
  private readonly root = realpathSync(mkdtempSync(join(tmpdir(), "kb-helper-")));
  private readonly socket: string;
  readonly home = join(this.root, "home");
  readonly stateDir = join(this.root, "state");

  constructor(socket: string) {
    if (!socket.startsWith("kb-test-")) throw new Error(`not a test socket: ${socket}`);
    this.socket = socket;
    mkdirSync(this.home);
    mkdirSync(this.stateDir);
  }

  /** The Helper app, compiled once per test process. */
  private static app(): string {
    if (!TestHelper.built) {
      const folder = mkdtempSync(join(tmpdir(), "kb-helper-app-"));
      process.once("exit", () => rmSync(folder, { recursive: true, force: true }));
      TestHelper.built = buildHelper(folder);
    }
    return TestHelper.built;
  }

  start(): void {
    this.process = spawn(
      join(TestHelper.app(), HELPER_EXECUTABLE),
      ["tmux", this.socket, this.stateDir],
      { env: { ...process.env, HOME: this.home }, stdio: "ignore" },
    );
  }

  signal(signal: NodeJS.Signals): void {
    this.process?.kill(signal);
  }

  /** Kills the Helper as a crash would, and waits until it has gone. */
  async crash(): Promise<void> {
    const helper = this.process;
    this.process = undefined;
    if (!helper || helper.exitCode !== null || helper.signalCode !== null) return;
    const exited = new Promise((resolve) => helper.once("exit", resolve));
    helper.kill("SIGKILL");
    await exited;
    // So that what is read next is what a restarted Helper found.
    rmSync(join(this.stateDir, "access.json"), { force: true });
  }

  /** What the Helper has recorded about folder access, or undefined before it has. */
  access(): { done: boolean; folders: Record<string, string> } | undefined {
    try {
      return JSON.parse(readFileSync(join(this.stateDir, "access.json"), "utf8"));
    } catch {
      return undefined;
    }
  }

  /** The tmux server the Helper says it started, or undefined. */
  tmuxPid(): string | undefined {
    try {
      return readFileSync(join(this.stateDir, "tmux.pid"), "utf8").trim();
    } catch {
      return undefined;
    }
  }

  /** Waits until the tmux server the Helper started answers; returns its process ID. */
  serverUp(): Promise<string> {
    return pollUntil(
      () => {
        const pid = this.tmuxPid();
        try {
          return pid === tmuxServerPid(this.socket) ? pid : undefined;
        } catch {
          return undefined; // Not up yet.
        }
      },
      { description: "the Helper's tmux server" },
    );
  }

  /** Used as a module an instance stops (`TestInstance.stopOnDispose`). */
  async stop(): Promise<void> {
    await this.crash();
    rmSync(this.root, { recursive: true, force: true });
  }
}
