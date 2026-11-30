import createDOMPurify from "dompurify";
import MarkdownIt from "markdown-it";
import { isLinkAddress } from "./links";

/**
 * Markdown in a Transcript: the owner's messages and Claude's replies, rendered to sanitised
 * HTML. Raw HTML in the text stays text, and only http and https addresses become Links
 * (`GLOSSARY.md`); a file path, or a bare name such as `plan.md`, stays text.
 */

const markdown = new MarkdownIt({ html: false, linkify: true });
// Only addresses with their scheme: `notes/plan.md` would otherwise link to the `.md` domain.
markdown.linkify.set({ fuzzyLink: false, fuzzyEmail: false, fuzzyIP: false });
// An image would load its address as the Transcript opens, with no click: it stays a Link.
markdown.disable("image");

// Its own instance, so its hook touches nothing else that sanitises.
const purify = createDOMPurify(window);
purify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName !== "A") return;
  const address = node.getAttribute("href");
  if (address !== null && isLinkAddress(address)) {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  } else {
    // Relative or any other kind of address: not a Link, just its text.
    node.removeAttribute("href");
  }
});

/** A code block in rendered Markdown, to draw as a `CodeBlock`. */
export interface MarkdownCode {
  code: string;
  language?: string;
}

/**
 * Rendered Markdown: sanitised HTML, holding an empty `data-code-block` element where each
 * code block goes, numbered by its place in `code`.
 */
export interface RenderedMarkdown {
  html: string;
  code: MarkdownCode[];
}

/** What rendering collects as it goes: the code blocks, in order. */
type Collected = { code: MarkdownCode[] };

// Each code block, wherever it is (a list, a quote), is left to `CodeBlock`, so it gets
// highlighting and a copy button.
markdown.renderer.rules.fence = (tokens, at, _options, env) => {
  const { code } = env as Collected;
  const token = tokens[at];
  const language = token?.info.trim().split(/\s+/)[0];
  code.push({
    code: token?.content.replace(/\n$/, "") ?? "",
    language: language || undefined,
  });
  return `<div data-code-block="${code.length - 1}"></div>\n`;
};

/** `text` as Markdown. */
export function renderMarkdown(text: string): RenderedMarkdown {
  const collected: Collected = { code: [] };
  const html = purify.sanitize(markdown.render(text, collected));
  return { html, code: collected.code };
}
