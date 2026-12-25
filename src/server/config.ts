import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** Every Session is a tmux session named `kb-<session id>` on the instance's socket. */
export const SESSION_PREFIX = "kb-";

/** Everything that differs between the Installed instance, the Dev instance and tests. */
export interface InstanceConfig {
  /** Folder holding the SQLite database. */
  dataDir: string;
  /** tmux socket name (`tmux -L <name>`). */
  tmuxSocket: string;
  /**
   * Whether the Helper starts the tmux server, so this one never may (ADR-0012). Without it,
   * the first Session starts tmux.
   */
  helperStartsTmux: boolean;
  /** Port to listen on, always bound to 127.0.0.1. 0 picks a free port. */
  port: number;
  /** The only tailnet login allowed in. */
  allowedLogin: string;
  /** Folder the folder picker starts at. */
  pickerRoot: string;
  /**
   * The program a Claude Session runs as Claude Code: a name resolved through the owner's
   * login shell, or a path. It exists so tests can point it at a stub; it is not a setting.
   */
  claudeProgram: string;
  /**
   * How long a Working Claude Session must print nothing before it shows Idle, for a turn
   * that ended with no hook, such as one the owner interrupted. It exists so tests can
   * shorten it; it is not a setting.
   */
  workingQuietMs: number;
  /**
   * The folder holding the owner's user-level Claude Code settings (`settings.json`), where a
   * Claude Session looks for the owner's own status line. It exists so tests can point it at
   * a throwaway folder; it is not a setting.
   */
  claudeUserSettingsDir: string;
}

const PRESETS = {
  installed: {
    dataDir: join(homedir(), "Library", "Application Support", "k-bench"),
    tmuxSocket: "k-bench",
    helperStartsTmux: true,
    port: 7680,
  },
  dev: {
    dataDir: resolve(".data"),
    tmuxSocket: "k-bench-dev",
    helperStartsTmux: false,
    port: 7690,
  },
} as const;

function parsePort(value: string | undefined): number | undefined {
  if (value === undefined || value === "") return undefined;
  const port = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      `K_BENCH_PORT must be a whole number from 1 to 65535, got "${value}"`,
    );
  }
  return port;
}

/**
 * Resolves the instance config. `K_BENCH_INSTANCE` picks the preset (`installed` or `dev`,
 * default `dev`, so a stray run can never touch the Installed instance); each value can be
 * overridden by its own variable.
 */
export function resolveConfig(
  env: Record<string, string | undefined> = process.env,
): InstanceConfig {
  const name = env.K_BENCH_INSTANCE ?? "dev";
  if (name !== "installed" && name !== "dev") {
    throw new Error(`K_BENCH_INSTANCE must be "installed" or "dev", got "${name}"`);
  }
  const preset = PRESETS[name];
  return {
    dataDir: resolve(env.K_BENCH_DATA_DIR ?? preset.dataDir),
    tmuxSocket: env.K_BENCH_TMUX_SOCKET ?? preset.tmuxSocket,
    helperStartsTmux: preset.helperStartsTmux,
    port: parsePort(env.K_BENCH_PORT) ?? preset.port,
    allowedLogin: env.K_BENCH_ALLOWED_LOGIN ?? "",
    pickerRoot: resolve(env.K_BENCH_PICKER_ROOT ?? homedir()),
    claudeProgram: "claude",
    workingQuietMs: 15_000,
    claudeUserSettingsDir: join(homedir(), ".claude"),
  };
}
