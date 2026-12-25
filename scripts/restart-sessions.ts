// `k-bench restart-sessions`: ends the tmux server an earlier k-bench started, so that the
// Helper starts the next one and Sessions get its folder access (ADR-0012). That stops every
// Session, so it asks first, unless `--yes`. It may be run inside a Session, which ends it
// too, so nothing may be left to do once the server has ended.
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { resolveConfig } from "../src/server/config.ts";
import { launchAgentLoaded, pathDirs, succeeds } from "./command-lib.ts";
import { HELPER_LABEL, runningSessions, sessionsOutsideHelper } from "./helper-lib.ts";
import { findExecutable } from "./install-lib.ts";

/** Asks a yes/no question; anything but yes, the end of input included, is no. */
async function confirmed(question: string): Promise<boolean> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const ended = new Promise<string>((resolve) => prompt.once("close", () => resolve("")));
  const answer = await Promise.race([prompt.question(question), ended]);
  prompt.close();
  return /^y(es)?$/i.test(answer.trim());
}

export async function restartSessions(argv: string[]): Promise<void> {
  const { values: flags } = parseArgs({
    args: argv,
    options: { yes: { type: "boolean", default: false } },
  });
  function fail(message: string): never {
    console.error(`k-bench restart-sessions: ${message}`);
    process.exit(1);
  }

  const config = resolveConfig({ K_BENCH_INSTANCE: "installed" });
  const tmux = findExecutable("tmux", pathDirs());
  if (!tmux) fail("tmux not found. Install it with `brew install tmux`.");
  // Without it, nothing would start tmux again.
  if (!launchAgentLoaded(HELPER_LABEL)) {
    fail("the Helper isn't running. Run `k-bench install` first. Nothing was stopped.");
  }
  const outside = sessionsOutsideHelper({ ...config, tmux });
  if (outside === 0) {
    console.log("Every running Session is already under the Helper: nothing to do.");
    return;
  }
  console.log(
    `This stops ${runningSessions(outside)}, and whatever is running in ${outside === 1 ? "it" : "them"}. ` +
      "They stay listed as Stopped: a Claude Session resumes its conversation when you restart it, and a shell starts fresh.",
  );
  if (!flags.yes && !(await confirmed("Stop them now? [y/N] "))) {
    console.log("\nNothing was stopped.");
    process.exit(1);
  }
  console.log("Stopping them. Open k-bench to start them again.");
  if (!succeeds(tmux, ["-N", "-L", config.tmuxSocket, "kill-server"])) {
    fail("tmux could not stop them.");
  }
}
