import type { HighlighterCore, LanguageInput, ThemedToken } from "shiki/core";
import { createHighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

/**
 * Highlights code by language with shiki. Only `highlighting.ts` imports it, and only with
 * `import()`, so shiki stays out of the page's first load and arrives at idle once a Claude
 * Session is shown, or as a Transcript opens. Each language's grammar is its own chunk,
 * fetched the first time a code block in it shows. Everything is bundled: k-bench never
 * fetches a grammar or theme from elsewhere.
 */

/** The theme the colours come from; the Transcript keeps its own background. */
const THEME = "github-dark-default";

/** A grammar k-bench highlights: shiki's name for it, and how to load it. */
interface Grammar {
  id: string;
  load: () => Promise<{ default: LanguageInput }>;
}

/** The grammars, by every name a code block may give their language. */
const GRAMMARS = new Map<string, Grammar>();
function grammar(id: string, names: string[], load: Grammar["load"]): void {
  for (const name of [id, ...names]) GRAMMARS.set(name, { id, load });
}
grammar("typescript", ["ts", "mts", "cts"], () => import("shiki/langs/typescript.mjs"));
grammar("tsx", [], () => import("shiki/langs/tsx.mjs"));
grammar("javascript", ["js", "mjs", "cjs"], () => import("shiki/langs/javascript.mjs"));
grammar("jsx", [], () => import("shiki/langs/jsx.mjs"));
grammar("json", ["jsonc", "jsonl"], () => import("shiki/langs/json.mjs"));
grammar(
  "shellscript",
  ["sh", "bash", "zsh", "shell", "console"],
  () => import("shiki/langs/shellscript.mjs"),
);
grammar("python", ["py"], () => import("shiki/langs/python.mjs"));
grammar("diff", ["patch"], () => import("shiki/langs/diff.mjs"));
grammar("css", [], () => import("shiki/langs/css.mjs"));
grammar("html", [], () => import("shiki/langs/html.mjs"));
grammar("markdown", ["md"], () => import("shiki/langs/markdown.mjs"));
grammar("yaml", ["yml"], () => import("shiki/langs/yaml.mjs"));
grammar("toml", [], () => import("shiki/langs/toml.mjs"));
grammar("sql", [], () => import("shiki/langs/sql.mjs"));
grammar("go", [], () => import("shiki/langs/go.mjs"));
grammar("rust", ["rs"], () => import("shiki/langs/rust.mjs"));
grammar("swift", [], () => import("shiki/langs/swift.mjs"));

let highlighter: Promise<HighlighterCore> | undefined;
const loaded = new Map<string, Promise<void>>();

/** Loads `wanted` into `core` once, however many code blocks ask for it at once. */
function loadGrammar(core: HighlighterCore, wanted: Grammar): Promise<void> {
  let load = loaded.get(wanted.id);
  if (!load) {
    load = wanted.load().then((module) => core.loadLanguage(module.default));
    loaded.set(wanted.id, load);
  }
  return load;
}

/** shiki with the theme and no grammars yet, started once. */
function core(): Promise<HighlighterCore> {
  highlighter ??= createHighlighterCore({
    themes: [import("shiki/themes/github-dark-default.mjs")],
    langs: [],
    engine: createJavaScriptRegexEngine(),
  });
  return highlighter;
}

/** Starts shiki itself loading, before any code block asks. */
export function warmUp(): void {
  void core();
}

/**
 * `code` split into lines of coloured tokens, or undefined when k-bench doesn't highlight
 * `language`.
 */
export async function highlight(
  code: string,
  language: string,
): Promise<ThemedToken[][] | undefined> {
  const wanted = GRAMMARS.get(language.toLowerCase());
  if (!wanted) return undefined;
  const shiki = await core();
  await loadGrammar(shiki, wanted);
  return shiki.codeToTokens(code, { lang: wanted.id, theme: THEME }).tokens;
}
