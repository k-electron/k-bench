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

/** A piece of rendered Markdown: sanitised HTML, or a code block to draw as a `CodeBlock`. */
export type MarkdownPart =
  | { kind: "html"; html: string }
  | { kind: "code"; code: string; language?: string };

/**
 * `text` as Markdown, in order. Each code block at the top level is its own part, so it gets
 * highlighting and a copy button; one nested in a list or quote stays plain, inside the HTML.
 */
export function renderMarkdown(text: string): MarkdownPart[] {
  const env = {};
  const tokens = markdown.parse(text, env);
  const parts: MarkdownPart[] = [];
  let from = 0;
  const flush = (to: number) => {
    if (to > from) {
      const html = markdown.renderer.render(
        tokens.slice(from, to),
        markdown.options,
        env,
      );
      parts.push({ kind: "html", html: purify.sanitize(html) });
    }
  };
  tokens.forEach((token, at) => {
    if (token.type !== "fence" || token.level !== 0) return;
    flush(at);
    const language = token.info.trim().split(/\s+/)[0];
    parts.push({
      kind: "code",
      code: token.content.replace(/\n$/, ""),
      language: language || undefined,
    });
    from = at + 1;
  });
  flush(tokens.length);
  return parts;
}
