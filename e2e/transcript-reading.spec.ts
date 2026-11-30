import type { Locator } from "@playwright/test";
import { type AppPage, expect, type Kbench, test } from "./harness.ts";
import { answerOffline, SITE } from "./link-output.ts";

// A Transcript's text reads and copies well: Markdown, highlighted code, Links and copy
// buttons.

/** The reply the fake Claude Code's `markdown` section holds, as Claude wrote it. */
const REPLY = [
  "## Made-up plan",
  "",
  "- Tidy the made-up notes",
  "- Read notes/plan.md again",
  "",
  "```ts",
  "const answer = 42;",
  "```",
  "",
  "> Run the made-up check:",
  ">",
  "> ```sh",
  "> echo made-up-check",
  "> ```",
  "",
  `The made-up guide is at ${SITE}/guide and <b>not html</b> stays text.`,
].join("\n");

/** Opens the Prime's Transcript on the fake Claude Code's `markdown` section. */
async function openMarkdownReply(app: AppPage, kbench: Kbench): Promise<Locator> {
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.openWorkspace("project");
  await expect(app.marker("sidebar", "Prime", "idle")).toBeVisible();
  kbench.tellClaude("Prime", "transcript markdown");
  await expect(app.terminal("Prime")).toContainText(
    "claude-stub wrote transcript markdown",
  );
  await app.transcriptToggle("left").click();
  const transcript = app.transcript("Prime");
  await expect(transcript).toContainText("Show me the made-up plan.");
  return transcript;
}

/** The colour `text` is drawn in, inside `within`. */
function colourOf(within: Locator, text: string): Promise<string> {
  return within
    .getByText(text, { exact: true })
    .evaluate(
      (element) =>
        element.ownerDocument.defaultView?.getComputedStyle(element).color ?? "",
    );
}

test("a reply reads as Markdown, its code highlighted, even in a quote, with text that would be HTML shown as text", async ({
  app,
  kbench,
}) => {
  const transcript = await openMarkdownReply(app, kbench);

  await expect(transcript.getByRole("heading", { name: "Made-up plan" })).toBeVisible();
  await expect(transcript.getByRole("listitem")).toHaveText([
    "Tidy the made-up notes",
    "Read notes/plan.md again",
  ]);
  await expect(transcript).toContainText("<b>not html</b> stays text");

  // Highlighted: the keyword and the name it declares are drawn in different colours.
  await expect
    .poll(
      async () =>
        (await colourOf(transcript, "const")) !== (await colourOf(transcript, "answer")),
    )
    .toBe(true);
  await expect
    .poll(
      async () =>
        (await colourOf(transcript, "echo")) !==
        (await colourOf(transcript, "made-up-check")),
    )
    .toBe(true);
});

test("a plain click on a Link opens its address in a new browser tab; a file path isn't a Link", async ({
  app,
  kbench,
  context,
}) => {
  await answerOffline(context);
  const transcript = await openMarkdownReply(app, kbench);

  await expect(transcript.getByRole("link", { name: /plan\.md/ })).toHaveCount(0);
  const opened = context.waitForEvent("page");
  await transcript.getByRole("link", { name: `${SITE}/guide` }).click();
  const tab = await opened;
  await expect(tab).toHaveURL(`${SITE}/guide`);
  expect(await tab.evaluate("window.opener")).toBeNull();
  // k-bench itself stays where it was.
  await expect(app.transcript("Prime")).toBeVisible();
});

test("a web address in thinking, a tool call or its output is a Link too; a file path isn't", async ({
  app,
  kbench,
  context,
}) => {
  await answerOffline(context);
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.openWorkspace("project");
  await expect(app.marker("sidebar", "Prime", "idle")).toBeVisible();
  kbench.tellClaude("Prime", "transcript links");
  await expect(app.terminal("Prime")).toContainText("claude-stub wrote transcript links");
  await app.transcriptToggle("left").click();
  const transcript = app.transcript("Prime");
  const link = (address: string) => transcript.getByRole("link", { name: address });

  await transcript.getByText("Thinking", { exact: true }).click();
  await expect(link(`${SITE}/notes`)).toBeVisible();

  await transcript.getByText(`Bash · curl -s ${SITE}/status`).click();
  // The command is highlighted, and its address still one Link.
  await expect(transcript.getByText("curl", { exact: true })).toBeVisible();
  await expect(link(`${SITE}/status`)).toBeVisible();
  await expect(transcript.getByRole("link", { name: /report\.txt/ })).toHaveCount(0);

  const opened = context.waitForEvent("page");
  await link(`${SITE}/report`).click();
  const tab = await opened;
  await expect(tab).toHaveURL(`${SITE}/report`);
  expect(await tab.evaluate("window.opener")).toBeNull();
});

test("copy buttons put a reply's text, and each code block's code, on the clipboard", async ({
  app,
  kbench,
  context,
  page,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const transcript = await openMarkdownReply(app, kbench);
  const clipboard = () => page.evaluate<string>("navigator.clipboard.readText()");

  await transcript.getByRole("button", { name: "Copy reply" }).click();
  await expect.poll(clipboard).toBe(REPLY);

  const copyCode = transcript.getByRole("button", { name: "Copy code" });
  await copyCode.first().click();
  await expect.poll(clipboard).toBe("const answer = 42;");
  // The one in a quote too.
  await copyCode.last().click();
  await expect.poll(clipboard).toBe("echo made-up-check");
});

test("the highlighter loads only once a Transcript opens", async ({
  app,
  kbench,
  page,
}) => {
  // The chunk's file name is the only sign the browser gives of which module arrived: Vite
  // names a lazily loaded chunk after its module, `web/src/shikiHighlighter.ts`.
  const highlighterLoaded = () =>
    page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .some((entry) => /\/shikiHighlighter-[^/]*\.js$/.test(entry.name)),
    );

  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.openWorkspace("project");
  await expect(app.marker("sidebar", "Prime", "idle")).toBeVisible();
  await expect(app.terminal("Prime")).toContainText("claude-stub ready");
  expect(await highlighterLoaded()).toBe(false);

  await app.transcriptToggle("left").click();
  await expect(app.transcript("Prime")).toBeVisible();
  await expect.poll(highlighterLoaded).toBe(true);
});
