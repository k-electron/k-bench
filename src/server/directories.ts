import { readdirSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { shellWord } from "./claude-commands.ts";
import { NoTmuxServerError, type TmuxDriver } from "./tmux.ts";

export interface DirectoryListing {
  /** The folder listed. */
  path: string;
  /** Its parent folder, absent at the top of the filesystem. */
  parent?: string;
  /** Its subfolders by name; hidden ones (a leading `.`) only when asked for. */
  directories: Array<{ name: string; path: string }>;
}

/** A path that cannot be listed: not absolute, missing, or not a folder. */
export class DirectoryError extends Error {}

/**
 * What the server does inside the owner's folders that macOS may refuse it. Whether a folder
 * exists isn't here: macOS answers that even for the ones it protects.
 */
export interface FolderAccess {
  /** The names of the folders in `folder`, symlinks to folders included. Throws if unreadable. */
  subfolders(folder: string): Promise<string[]>;
  /** Makes one folder. Throws an error with a `code`, as Node's own does. */
  make(folder: string): Promise<void>;
}

/** The server's own access, which is enough wherever the Helper isn't used. */
export const ownAccess: FolderAccess = {
  subfolders: async (folder) =>
    readdirSync(folder).filter((name) => isDirectory(join(folder, name))),
  make: async (folder) => {
    await mkdir(folder);
  },
};

/** What `mkdir` prints for the failures the owner is told about in words. */
const MKDIR_CODES: ReadonlyArray<[message: string, code: string]> = [
  ["File exists", "EEXIST"],
  ["Not a directory", "ENOTDIR"],
  ["Permission denied", "EACCES"],
  ["Operation not permitted", "EPERM"],
  ["File name too long", "ENAMETOOLONG"],
];

/** The access the owner gave the Helper, which programs run by its tmux server share. */
export function helperAccess(tmux: TmuxDriver): FolderAccess {
  return {
    async subfolders(folder) {
      // The names (each as `./name`) go through tmux as hex, which it can't alter, and end in
      // a null byte, the only one a name can't hold.
      const output = await tmux.runShell(
        `folder=${shellWord(folder)}
cd -- "$folder" 2>/dev/null && ls -f >/dev/null 2>&1 || { echo unreadable; exit 0; }
echo readable
find -L . -mindepth 1 -maxdepth 1 -type d -print0 2>/dev/null | od -An -v -tx1`,
      );
      const [verdict, ...hex] = output.split("\n");
      if (verdict !== "readable") throw new Error(`unreadable: ${folder}`);
      return Buffer.from(hex.join("").replaceAll(" ", ""), "hex")
        .toString()
        .split("\0")
        .filter(Boolean)
        .map((path) => basename(path));
    },
    async make(folder) {
      const output = await tmux.runShell(
        `LC_ALL=C mkdir -- ${shellWord(folder)} 2>&1 && echo made || true`,
      );
      if (output.trim() === "made") return;
      const code = MKDIR_CODES.find(([message]) => output.trimEnd().endsWith(message));
      throw Object.assign(new Error(output.trim()), { code: code?.[1] });
    },
  };
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The subfolders of `path`, for the folder picker. Symlinks to folders count as folders.
 * Hidden folders are left out unless `hidden` is set (for the path field's suggestions).
 */
export async function listDirectories(
  access: FolderAccess,
  path: string,
  { hidden = false }: { hidden?: boolean } = {},
): Promise<DirectoryListing> {
  if (!isAbsolute(path)) throw new DirectoryError(`Path must be absolute: ${path}`);
  const folder = resolve(path);
  if (!isDirectory(folder)) throw new DirectoryError(`Folder does not exist: ${folder}`);
  let names: string[];
  try {
    names = await access.subfolders(folder);
  } catch (error) {
    if (error instanceof NoTmuxServerError) throw error;
    throw new DirectoryError(`Cannot read folder: ${folder}`);
  }
  const directories = names
    .filter((name) => hidden || !name.startsWith("."))
    .sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }))
    .map((name) => ({ name, path: join(folder, name) }));
  const parent = dirname(folder);
  return { path: folder, ...(parent === folder ? {} : { parent }), directories };
}
