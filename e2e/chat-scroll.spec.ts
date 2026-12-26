import type { Page } from "@playwright/test";
import { type AppPage, expect, type Kbench, test } from "./harness.ts";

// A Chat opens on its latest turns, and scrolling up loads the turns before them in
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

/** Scrolls the open Chat under the mouse all the way up, as one turn of the wheel. */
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
    if (new URL(request.url()).pathname.endsWith("/chat/page")) {
      pagesAsked.push(request.url());
    }
  });
  const chat = app.chat("Prime");
  const question = (n: number) =>
    chat.getByText(`made-up question ${n}`, { exact: true });

  await app.viewButton("Chat", "left").click();
  await expect(question(45)).toBeInViewport();
  await expect(question(25)).toHaveCount(0);

  // Up to the first turn shown: the page before it loads above, and that turn stays in view.
  await chat.hover();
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
  await chat.hover();
  await scrollToTop(page);
  await expect(question(1)).toBeAttached();
  await scrollToTop(page);
  await expect(question(1)).toBeInViewport();
  for (const n of [1, 5, 6, 25, 26, 45]) await expect(question(n)).toHaveCount(1);

  // Nothing is asked for past the first turn.
  expect(pagesAsked).toHaveLength(2);
  await scrollToTop(page);
  // biome-ignore lint/plugin: proving no page is asked for needs a wait; nothing else would signal it.
  await page.waitForTimeout(500);
  expect(pagesAsked).toHaveLength(2);
});

test("the Chat follows the latest turn until the reader scrolls up, then stays there and offers the way back", async ({
  app,
  kbench,
  page,
}) => {
  await openLongConversation(app, kbench);
  const chat = app.chat("Prime");
  const latest = chat.getByRole("button", { name: "Latest" });
  await app.viewButton("Chat", "left").click();
  await expect(chat.getByText("made-up question 45", { exact: true })).toBeInViewport();
  await expect(latest).toHaveCount(0);

  kbench.tellClaude("Prime", "followed");
  await expect(chat.getByText("Made-up reply to: followed")).toBeInViewport();

  await chat.hover();
  await page.mouse.wheel(0, -1_500);
  await expect(latest).toBeVisible();
  // Looking at the terminal meanwhile adds nothing.
  await app.viewButton("Terminal", "left").click();
  await expect(chat).toBeHidden();
  const resumed = page.waitForEvent("websocket", (ws) => ws.url().includes("/chat"));
  await app.viewButton("Chat", "left").click();
  await (await resumed).waitForEvent("framereceived");
  await expect(latest).toBeVisible();
  await expect(chat.getByText("Made-up reply to: followed")).not.toBeInViewport();
  kbench.tellClaude("Prime", "not followed");
  const more = chat.getByRole("button", { name: "New messages" });
  await expect(more).toBeVisible();
  await expect(chat.getByText("Made-up reply to: not followed")).not.toBeInViewport();

  await more.click();
  await expect(chat.getByText("Made-up reply to: not followed")).toBeInViewport();
  await expect(more).toHaveCount(0);
});

test("an earlier page that fails to load leaves the turns shown and says so, and scrolling up again tries again", async ({
  app,
  kbench,
  page,
}) => {
  await openLongConversation(app, kbench);
  let failing = true;
  await page.route(/\/chat\/page\?before=/, (route) =>
    failing ? route.abort() : route.continue(),
  );
  const chat = app.chat("Prime");
  const question = (n: number) =>
    chat.getByText(`made-up question ${n}`, { exact: true });
  await app.viewButton("Chat", "left").click();
  await expect(question(45)).toBeInViewport();

  await chat.hover();
  await scrollToTop(page);
  await expect(chat).toContainText("Earlier turns couldn't be loaded");
  await expect(question(26)).toBeInViewport();
  await expect(question(45)).toBeAttached();

  failing = false;
  await scrollToTop(page);
  await expect(question(25)).toBeAttached();
  await expect(chat).not.toContainText("Earlier turns couldn't be loaded");
});
