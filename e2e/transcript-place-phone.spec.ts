import type { Route } from "@playwright/test";
import { expect, test } from "./harness.ts";

// These run on the `phone` project and on the `iphone` one: WebKit, which every iPhone
// browser is, keeps no reader's place for a page by itself, so the Transcript must.

test("the Transcript stays on the latest turn as its replies finish drawing, and keeps the turn being read in view as the screen narrows", async ({
  app,
  kbench,
  page,
}) => {
  await app.openDrawer();
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  // Loading k-bench opens the Open Workspace on its Prime, with the drawer shut.
  await page.reload();
  const terminal = app.terminal("Prime");
  await expect(terminal).toContainText("claude-stub ready");
  kbench.tellClaude("Prime", "transcript many_turns");
  await expect(terminal).toContainText("claude-stub wrote transcript many_turns");
  kbench.tellClaude("Prime", "transcript markdown");
  await expect(terminal).toContainText("claude-stub wrote transcript markdown");

  // The code that draws Markdown arrives only once the Transcript has drawn the text as it
  // was written, so the latest reply grows after the Transcript opened on it.
  const held: Route[] = [];
  let holding = true;
  await page.route(/\.js$/, (route) => (holding ? held.push(route) : route.continue()));
  await app.extraKey("Transcript").tap();
  const transcript = app.transcript("Prime");
  await expect(transcript).toContainText("Show me the made-up plan.");
  await expect.poll(() => held.length).toBeGreaterThan(0);
  holding = false;
  for (const route of held) await route.continue();

  await expect(transcript.getByRole("heading", { name: "Made-up plan" })).toBeVisible();
  await expect(
    transcript.getByRole("button", { name: "Copy reply" }).last(),
  ).toBeInViewport();

  // Narrowing the screen rewraps every reply above the turn being read; it stays in view.
  const question = transcript.getByText("made-up question 40", { exact: true });
  await question.evaluate((element) => element.scrollIntoView({ block: "start" }));
  // Drawn there, a moment before the screen turns, as a reader would be.
  await expect(question).toBeInViewport();
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("no viewport");
  await page.setViewportSize({ width: 320, height: viewport.height });
  await expect(question).toBeInViewport();
  await expect(
    transcript.getByText("made-up question 39", { exact: true }),
  ).not.toBeInViewport();
});
