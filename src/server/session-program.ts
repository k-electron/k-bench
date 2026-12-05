/**
 * What a Session runs: the command tmux starts for a stored Session, a login shell or Claude
 * Code (ADR-0005). For a Claude Session that is the flags its Launch options map to, the
 * `--settings` placing k-bench's hooks, and the status line wrapper, run by a launcher script.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_LAUNCH_OPTIONS,
  LAUNCH_CHOICES,
  type LaunchOptions,
  ROLE_LAUNCH_OPTIONS,
} from "../shared/launch-options.ts";
import { conversationHooks, READINGS_CHANNEL } from "./claude-report-intake.ts";
import { activityHooks } from "./session-states.ts";
import type { SessionRow } from "./store.ts";
import { ownerShell } from "./tmux.ts";

/** The `hooks` of Claude Code's settings: each event's hook groups. */
export type Hooks = Record<
  string,
  { matcher?: string; hooks: { type: "command"; command: string }[] }[]
>;

/** Where the status line wrapper finds what it needs on the Host. */
export interface StatusLineSetup {
  /** The folder of the owner's user-level Claude Code settings (`claudeUserSettingsDir`). */
  userSettingsDir: string;
  /** The folder the wrapper leaves each reading in, for k-bench to take (`ClaudeReportIntake`). */
  readingsDir: string;
}

/** How Claude Code is launched on this Host: its program, and its status line's folders. */
export interface ClaudeHost extends StatusLineSetup {
  /** The program a Claude Session runs (`InstanceConfig.claudeProgram`). */
  program: string;
}

/**
 * Reads Launch options from a request. A field left out is Default; a value that is not one
 * of the choices is refused, naming the field (`claude.model`).
 */
export function parseLaunchOptions(
  value: unknown,
): { options: LaunchOptions } | { error: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { error: "claude must be an object" };
  }
  const given = value as Record<string, unknown>;
  const options: LaunchOptions = { ...DEFAULT_LAUNCH_OPTIONS };
  for (const field of ["model", "effort", "advisor"] as const) {
    const choice = given[field];
    if (choice === undefined) continue;
    const choices: readonly unknown[] = LAUNCH_CHOICES[field];
    if (!choices.includes(choice)) {
      return {
        error: `claude.${field} must be one of ${LAUNCH_CHOICES[field].join(", ")}`,
      };
    }
    (options as unknown as Record<string, unknown>)[field] = choice;
  }
  if (given.focusView !== undefined) {
    if (typeof given.focusView !== "boolean") {
      return { error: "claude.focusView must be true or false" };
    }
    options.focusView = given.focusView;
  }
  return { options };
}

/**
 * What a shell Session's pane runs: the owner's shell as a login shell, so their PATH and
 * aliases are present even though launchd provides a bare environment, started in `folder`.
 *
 * The `cd` is needed as well as `new-session -c`: tmux ignores `-c` once the tmux server's own
 * working directory has been deleted, and the shell then starts in that deleted folder. That
 * happens to every server an earlier install started, because upgrading deletes the old app
 * folder, which is the launchd working directory. The folder and shell are passed as
 * arguments, never spliced into the script, so no folder name can break or inject into it.
 * The `cd` runs in zsh with no startup files, not /bin/sh: macOS's /bin/sh is bash, which
 * prints a `getcwd` error when it starts in a deleted folder. A failed `cd` (the folder
 * vanished just now) still starts the shell, as tmux alone would have.
 */
export function shellCommand(folder: string): string[] {
  return [
    "/bin/zsh",
    "-f",
    "-c",
    'cd -- "$1"; exec "$2" -l',
    "zsh",
    folder,
    ownerShell(),
  ];
}

/** What a Claude Session is started with. */
interface ClaudeLaunch {
  /** The Claude conversation the Session runs: a UUID k-bench generated at creation. */
  conversationId: string;
  options: LaunchOptions;
  /**
   * `start` is the first launch, which names the conversation (`--session-id`). `resume` is
   * every other, which resumes it (`--resume`) and, when there is nothing to resume, starts
   * it with that same ID.
   */
  mode: "start" | "resume";
}

/** The owner's own status line, from their Claude Code settings. */
interface OwnerStatusLine {
  command: string;
  padding?: number;
  refreshInterval?: number;
}

/**
 * The status line Claude Code would run in `folder` without k-bench: the one in the first of
 * the local, project and user settings that sets one, as Claude Code ranks them. Null when
 * none does, and "unreadable" when any of those files exists but can't be read or parsed, or
 * its status line isn't a command: k-bench then can't tell which one Claude Code would run.
 */
function ownerStatusLine(
  folder: string,
  userSettingsDir: string,
): OwnerStatusLine | null | "unreadable" {
  const files = [
    join(folder, ".claude", "settings.local.json"),
    join(folder, ".claude", "settings.json"),
    join(userSettingsDir, "settings.json"),
  ];
  let found: OwnerStatusLine | null = null;
  for (const file of files) {
    let settings: unknown;
    try {
      settings = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      return "unreadable";
    }
    if (typeof settings !== "object" || settings === null) return "unreadable";
    const statusLine = (settings as { statusLine?: unknown }).statusLine;
    if (statusLine === undefined || found) continue;
    if (typeof statusLine !== "object" || statusLine === null) return "unreadable";
    const { command, padding, refreshInterval } = statusLine as Record<string, unknown>;
    if (typeof command !== "string") return "unreadable";
    found = {
      command,
      ...(typeof padding === "number" ? { padding } : {}),
      ...(typeof refreshInterval === "number" ? { refreshInterval } : {}),
    };
  }
  return found;
}

/** `text` as a single-quoted `sh` word, so nothing in it is expanded or run. */
function shellWord(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

/**
 * The status line command every launch sets, which Claude Code runs with its status line
 * input (a JSON object) on stdin. It leaves every input for k-bench in the readings folder,
 * one file per Claude Session named after its id (written beside, then moved in, so k-bench
 * never reads half of one), and signals the channel: each carries the Session's Model and
 * Context used, and some the Usage limits too. The name says whose a reading is even once
 * the Session has stopped. Then it runs the owner's own status line on the same input, so it
 * prints exactly what that prints and exits with its status; with no owner status line it
 * prints nothing.
 *
 * It is plain POSIX `sh` with no `jq`, like the hooks: the server, not the shell, reads the
 * JSON. k-bench's own steps are silenced and can't fail the run. The input is read whole and
 * kept byte for byte: a command substitution drops trailing newlines, so a mark is read after
 * it and dropped. The owner's command, the folder and the file name are single-quoted words,
 * never spliced in as script.
 */
function statusLineCommand(
  owner: string | undefined,
  readingsDir: string,
  sessionId: string,
): string {
  return [
    `input=$(cat; printf x); input=\${input%x};`,
    "{",
    `dir=${shellWord(readingsDir)}; tmp="$dir/.$$.tmp";`,
    `printf '%s' "$input" >"$tmp" && mv -f "$tmp" "$dir"/${shellWord(`${sessionId}.json`)} &&`,
    `tmux wait-for -S ${READINGS_CHANNEL} || rm -f "$tmp";`,
    "} >/dev/null 2>&1;",
    owner === undefined ? "exit 0" : `printf '%s' "$input" | sh -c ${shellWord(owner)}`,
  ].join(" ");
}

/**
 * The `statusLine` every launch sets: the wrapper above around the owner's own status line,
 * with its `padding` and `refreshInterval`. Undefined when the owner's settings can't be
 * read, so their status line, whatever it is, stays in charge and only the readings stop.
 */
function launchStatusLine(
  folder: string,
  sessionId: string,
  setup: StatusLineSetup,
): object | undefined {
  const owner = ownerStatusLine(folder, setup.userSettingsDir);
  if (owner === "unreadable") return undefined;
  return {
    type: "command",
    command: statusLineCommand(owner?.command, setup.readingsDir, sessionId),
    ...(owner?.padding === undefined ? {} : { padding: owner.padding }),
    ...(owner?.refreshInterval === undefined
      ? {}
      : { refreshInterval: owner.refreshInterval }),
  };
}

/** Every hook of `sets`, an event's groups in the order they are given. */
function mergeHooks(...sets: Hooks[]): Hooks {
  const merged: Hooks = {};
  for (const [event, groups] of sets.flatMap((set) => Object.entries(set))) {
    merged[event] = [...(merged[event] ?? []), ...groups];
  }
  return merged;
}

/**
 * The `--settings` every launch passes: k-bench's hooks, its status line, Claude Code's
 * `dark` theme and, with Focus view on, its keys. The theme is fixed, not a Launch option:
 * the owner's own theme may be `light`, which colours some text near-black, unreadable on
 * k-bench's dark terminal. Focus view needs both keys: it does nothing without the
 * fullscreen renderer, and fullscreen is not the default on every machine. `--settings`
 * applies to that launch only and adds to the owner's own settings and hooks, or outranks
 * them (the status line replaces theirs, which the wrapper then runs), leaving their files
 * unchanged.
 */
function launchSettings(focusView: boolean, statusLine: object | undefined): string {
  return JSON.stringify({
    hooks: mergeHooks(conversationHooks(), activityHooks()),
    ...(statusLine ? { statusLine } : {}),
    theme: "dark",
    ...(focusView ? { viewMode: "focus", tui: "fullscreen" } : {}),
  });
}

/**
 * The flags that follow the one naming the conversation. This is where Launch options become
 * flags: a Default option adds nothing. Advisor Off is not a flag (there is none): the
 * launcher sets `CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1` for it. `--settings` is always passed,
 * for k-bench's hooks, its status line and the dark theme.
 */
function launchOptionArguments(
  options: LaunchOptions,
  statusLine: object | undefined,
): string[] {
  const { model, effort, advisor, focusView } = options;
  return [
    ...(model === "default" ? [] : ["--model", model]),
    ...(effort === "default" ? [] : ["--effort", effort]),
    ...(advisor === "default" || advisor === "off" ? [] : ["--advisor", advisor]),
    "--settings",
    launchSettings(focusView, statusLine),
  ];
}

/** Printed, and waited on, when Claude Code exits with an error. */
const ERROR_MESSAGE = "Claude Code exited with an error. Press any key to close.";

/**
 * Runs Claude Code in the folder, then ends the pane on status 0. On any other status it holds
 * the screen, so the error above it can be read, until a key is pressed. There is no shell
 * underneath: whichever way it ends, the pane ends with it.
 *
 * A restart (mode "resume") tries `--resume <conversation ID>` first. Claude Code saves a
 * conversation only after its first message, so with nothing to resume that fails with exit 1
 * and the launcher tries once more with `--session-id <conversation ID>`. This is safe
 * without looking at Claude Code's files (ADR-0005): `--session-id` fails with exit 1 on an
 * ID that already has a conversation, so the two attempts can never both run one conversation
 * and neither can fork or overwrite it. Both attempts get every Launch option, because
 * `--resume` does not restore `--settings`. Advisor Off sets
 * `CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1` for both, because leaving out `--advisor` is not
 * enough when the owner's settings turn the advisor on.
 *
 * Arguments, never script text: the folder, the program, whether the advisor is off (1 or 0),
 * the mode, the conversation ID, then the option flags. It is plain POSIX `sh` (the wait for
 * a key uses `stty` and `dd`, not `read -n`, which zsh spells differently), so it runs the
 * same under macOS's bash-as-sh and any `sh`. The `cd` is repeated because the owner's login
 * startup files may change directory.
 */
const LAUNCHER = `
cd -- "$1"
program=$2
advisor_off=$3
mode=$4
conversation=$5
shift 5
[ "$advisor_off" = 1 ] && export CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1
if [ "$mode" = resume ]; then
  "$program" --resume "$conversation" "$@"
  [ "$?" -eq 0 ] && exit 0
fi
"$program" --session-id "$conversation" "$@"
status=$?
[ "$status" -eq 0 ] && exit 0
printf '\\n%s\\n' '${ERROR_MESSAGE}'
saved=$(stty -g)
stty -icanon -echo min 1 time 0
dd bs=1 count=1 >/dev/null 2>&1
stty "$saved"
exit "$status"
`;

/**
 * What a Claude Session's pane runs, as an argument list for `tmux new-session`.
 *
 * Three programs, each there for a reason:
 * 1. zsh with no startup files changes into `folder`. tmux ignores `-c` once its own working
 *    directory has been deleted (see `shellCommand`), and bash prints a
 *    `getcwd` error then.
 * 2. The owner's login shell (`shell`) runs `exec "$@"`. It only exists to give the launcher
 *    the owner's PATH, so `claude` resolves as in a terminal on the Host, even though
 *    launchd provides a bare environment. It is interactive too, because the Claude Code
 *    installer adds itself to PATH in `.zshrc`, which a login shell alone does not read.
 * 3. `/bin/sh` runs the launcher.
 *
 * The folder, the program and every flag are positional arguments, never spliced into a
 * script, so nothing in them can break or inject into it.
 */
function claudeCommand(input: {
  folder: string;
  shell: string;
  program: string;
  /** The Claude Session's id, which its status line readings are named after. */
  sessionId: string;
  statusLine: StatusLineSetup;
  launch: ClaudeLaunch;
}): string[] {
  const { folder, shell, program, sessionId, statusLine, launch } = input;
  return [
    "/bin/zsh",
    "-f",
    "-c",
    'cd -- "$1"; shift; exec "$@"',
    "zsh",
    folder,
    shell,
    "-l",
    "-i",
    "-c",
    'exec "$@"',
    "kb-login",
    "/bin/sh",
    "-c",
    LAUNCHER,
    "kb-launcher",
    folder,
    program,
    launch.options.advisor === "off" ? "1" : "0",
    launch.mode,
    launch.conversationId,
    ...launchOptionArguments(
      launch.options,
      launchStatusLine(folder, sessionId, statusLine),
    ),
  ];
}

/** What of a stored Session decides what it runs. */
export type ProgramSession = Pick<
  SessionRow,
  "id" | "kind" | "role" | "conversationId" | "launchOptions"
>;

/** Turns a Session into the command tmux runs for it, on every launch. */
export class SessionProgram {
  private readonly host: ClaudeHost;

  constructor(host: ClaudeHost) {
    this.host = host;
  }

  /**
   * The command for `session` in `folder`, by its kind. A Claude Session resumes its
   * conversation, unless `isNew`: the New Session the New Claude dialog makes starts it.
   * A Prime or Worker gets k-bench's current Launch options for its role.
   */
  command(
    session: ProgramSession,
    folder: string,
    { isNew = false }: { isNew?: boolean } = {},
  ): string[] {
    if (session.kind === "shell") return shellCommand(folder);
    const { program, ...statusLine } = this.host;
    return claudeCommand({
      folder,
      shell: ownerShell(),
      program,
      sessionId: session.id,
      statusLine,
      launch: {
        // A Claude Session always has one (`Store.addSession`).
        conversationId: session.conversationId as string,
        mode: isNew ? "start" : "resume",
        // Every Launch option is passed again each time (ADR-0005).
        options: session.role
          ? ROLE_LAUNCH_OPTIONS[session.role]
          : (session.launchOptions ?? DEFAULT_LAUNCH_OPTIONS),
      },
    });
  }
}
