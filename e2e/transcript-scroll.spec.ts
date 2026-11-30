import type { Page } from "@playwright/test";
import { type AppPage, expect, type Kbench, test } from "./harness.ts";

// A Transcript opens on its latest turns, and scrolling up loads the turns before them in
// place, back to the conversation's first.

/** Opens a Workspace whose Prime's conversation holds the 45 turns of `many_turns`. */
async function openLongConversation(app: AppPage, kbench: Kbench): Promise<void> {
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.openWorkspace("project");
  await expect(app.marker("sidebar", "Prime", "idle")).toBeVisible();
  kbench.tellClaude("Prime", "transcript many_turns");
  await expect(app.terminal("Prime")).toContainText(
    "claude-stub wrote transcript many_turns",
  );
}

/** Scrolls the open Transcript under the mouse all the way up, as one turn of the wheel. */
async function scrollToTop(page: Page): Promise<void> {
  await page.mouse.wheel(0, -1_000_000);
}

test("scrolling up loads the earlier turns above, keeping the turn being read in place, and stops at the first turn", async ({
  app,
  kbench,
  page,
}) => {
  await openLongConversation(app, kbench);
  const pagesAsked: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/transcript")) {
      pagesAsked.push(request.url());
    }
  });
  const transcript = app.transcript("Prime");
  const question = (n: number) =>
    transcript.getByText(`made-up question ${n}`, { exact: true });

  await app.transcriptToggle("left").click();
  await expect(question(45)).toBeInViewport();
  await expect(question(25)).toHaveCount(0);

  // Up to the first turn shown: the page before it loads above, and that turn stays in view.
  await transcript.hover();
  await scrollToTop(page);
  await expect(question(25)).toBeAttached();
  await expect(question(26)).toBeInViewport();
  await expect(question(6)).not.toBeInViewport();

  // Narrowing the Pane rewraps every turn above; the turn being read stays in view.
  await question(26).evaluate((element) => element.scrollIntoView({ block: "start" }));
  await expect(question(25)).not.toBeInViewport();
  await app.dragDivider(-300);
  await expect(question(26)).toBeInViewport();
  await expect(question(25)).not.toBeInViewport();

  // On to the conversation's first turn, each turn shown once.
  await transcript.hover();
  await scrollToTop(page);
  await expect(question(1)).toBeAttached();
  await scrollToTop(page);
  await expect(question(1)).toBeInViewport();
  for (const n of [1, 5, 6, 25, 26, 45]) await expect(question(n)).toHaveCount(1);

  // Nothing is asked for past the first turn.
  expect(pagesAsked).toHaveLength(3);
  await scrollToTop(page);
  // biome-ignore lint/plugin: proving no page is asked for needs a wait; nothing else would signal it.
  await page.waitForTimeout(500);
  expect(pagesAsked).toHaveLength(3);
});

test("a Transcript whose file shrank since it opened asks to be reopened as it scrolls up", async ({
  app,
  kbench,
  page,
}) => {
  await openLongConversation(app, kbench);
  const transcript = app.transcript("Prime");
  await app.transcriptToggle("left").click();
  await expect(
    transcript.getByText("made-up question 45", { exact: true }),
  ).toBeVisible();

  kbench.tellClaude("Prime", "shrink-transcript");
  await transcript.hover();
  // The shrink lands a moment later, so keep scrolling up until a page is asked for after it.
  await expect(async () => {
    await scrollToTop(page);
    await expect(transcript).toContainText("This Transcript changed; reopen it.", {
      timeout: 1_000,
    });
  }).toPass();

  await app.closeTranscript("Prime");
  await app.transcriptToggle("left").click();
  await expect(transcript).toContainText("No messages yet");
});

test("an earlier page that fails to load leaves the turns shown and says so, and scrolling up again tries again", async ({
  app,
  kbench,
  page,
}) => {
  await openLongConversation(app, kbench);
  let failing = true;
  await page.route(/\/transcript\?before=/, (route) =>
    failing ? route.abort() : route.continue(),
  );
  const transcript = app.transcript("Prime");
  const question = (n: number) =>
    transcript.getByText(`made-up question ${n}`, { exact: true });
  await app.transcriptToggle("left").click();
  await expect(question(45)).toBeInViewport();

  await transcript.hover();
  await scrollToTop(page);
  await expect(transcript).toContainText("Earlier turns couldn't be loaded");
  await expect(question(26)).toBeInViewport();
  await expect(question(45)).toBeAttached();

  failing = false;
  await scrollToTop(page);
  await expect(question(25)).toBeAttached();
  await expect(transcript).not.toContainText("Earlier turns couldn't be loaded");
});
