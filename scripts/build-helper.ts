// Builds the Helper app (ADR-0012) from `helper/` into `dist/helper`, universal and ad hoc
// signed: `pnpm build:helper`. It needs Apple's command line tools, so the npm package ships
// it built.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { HELPER_EXECUTABLE, HELPER_INFO } from "./helper-lib.ts";

const SOURCE = resolve(import.meta.dirname, "../helper");

/** Builds the app in `outDir`, replacing one already there, and returns its path. */
export function buildHelper(outDir: string): string {
  const app = join(outDir, "k-bench.app");
  const executable = join(app, HELPER_EXECUTABLE);
  rmSync(app, { recursive: true, force: true });
  mkdirSync(dirname(executable), { recursive: true });
  copyFileSync(join(SOURCE, "Info.plist"), join(app, HELPER_INFO));
  execFileSync(
    "clang",
    [
      ...["-arch", "arm64", "-arch", "x86_64", "-mmacosx-version-min=13.0"],
      ...["-Os", "-Wall", "-Wextra", "-Werror"],
      ...["-o", executable, join(SOURCE, "helper.c")],
    ],
    { stdio: "inherit" },
  );
  execFileSync("codesign", ["--force", "--sign", "-", app], { stdio: "pipe" });
  return app;
}

if (import.meta.main) buildHelper(resolve("dist/helper"));
