import { expect, test } from "./harness.ts";
import { answerOffline, drawnAt, printHyperlink, SITE } from "./link-output.ts";

// This runs on the `phone` project: a touch device narrower than the layout breakpoint.

test("tapping a Link, marked or in plain text, opens its address in a new browser tab and leaves the on-screen keyboard down", async ({
  app,
  kbench,
  page,
  context,
}) => {
  await answerOffline(context);
  await app.openDrawer();
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.createSession("project");
  const terminal = app.terminal("session 1");
  // Short, so each is drawn on one row of the phone's narrow terminal: a terminal hyperlink,
  // then a web address printed as plain text.
  const hyperlink = `${SITE}/tapped`;
  await app.runCommand(terminal, printHyperlink(hyperlink, "tap''-me"), "tap-me");
  const plainText = `${SITE}/plain-text`;
  await app.runCommand(terminal, `echo ${SITE}/plain''-text`, "plain-text");
  // The keyboard down, as the owner leaves it after typing.
  const input = terminal.getByRole("textbox", { name: "Terminal input" });
  await input.blur();
  await expect(input).not.toBeFocused();

  for (const [text, address] of [
    ["tap-me", hyperlink],
    ["plain-text", plainText],
  ] as const) {
    const opened = context.waitForEvent("page");
    const link = await drawnAt(terminal, text);
    await page.touchscreen.tap(link.x, link.y);
    await expect(await opened).toHaveURL(address);
  }

  // The terminal input never took focus, so the on-screen keyboard stayed down.
  expect(
    await input.evaluate((field) => field.ownerDocument.activeElement === field),
  ).toBe(false);
});

test("a tap that drifts a little opens the Link it landed on, even just after a drag", async ({
  app,
  kbench,
  page,
  context,
}) => {
  await answerOffline(context);
  await app.openDrawer();
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.createSession("project");
  const terminal = app.terminal("session 1");
  // A Link on every row, so a tap that drifts onto the next row lifts over another Link.
  await app.runCommand(
    terminal,
    `for i in 1 2 3 4 5 6; do echo ${SITE}/drifted''-link-$i; done`,
    "drifted-link-6",
  );
  // Touches made in the page: Chromium holds back a real finger's moves until it has gone
  // further than a tap's reach, where Safari on an iPhone passes every pixel on.
  const touch = (type: "touchstart" | "touchmove" | "touchend", x: number, y: number) =>
    terminal.evaluate(
      (root, { type, x, y }) => {
        const view = root.ownerDocument.defaultView;
        const target = root.ownerDocument.elementFromPoint(x, y);
        if (!view || !target) throw new Error("nothing is drawn at the touch");
        const finger = new view.Touch({ identifier: 1, target, clientX: x, clientY: y });
        const touches = type === "touchend" ? [] : [finger];
        target.dispatchEvent(
          new view.TouchEvent(type, {
            bubbles: true,
            cancelable: true,
            touches,
            targetTouches: touches,
            changedTouches: [finger],
          }),
        );
      },
      { type, x, y },
    );
  /** Lands at `from`, drags `drift` pixels down, then lifts, resting first if `rest`. */
  const drag = async (from: { x: number; y: number }, drift: number, rest: boolean) => {
    await touch("touchstart", from.x, from.y);
    await touch("touchmove", from.x, from.y + drift / 2);
    await touch("touchmove", from.x, from.y + drift);
    // biome-ignore lint/plugin: a finger that rests before lifting starts no glide, which only time shows.
    if (rest) await page.waitForTimeout(150);
    await touch("touchend", from.x, from.y + drift);
  };
  const lineHeight = await terminal.evaluate((root) => {
    const rows = root.querySelectorAll(".xterm-rows > div");
    return (root.querySelector(".xterm-screen")?.clientHeight ?? 0) / rows.length;
  });
  const link = await drawnAt(terminal, "drifted-link-3");
  const box = await terminal.boundingBox();
  if (!box) throw new Error("the terminal is not visible");

  // A drag beside the Links, a pixel short of a line, so it scrolls nothing.
  await drag({ x: box.x + box.width - 16, y: link.y }, lineHeight - 1, true);
  // Then a tap low on the Link that drifts onto the next row before it lifts.
  const opened = context.waitForEvent("page");
  await drag({ x: link.x, y: link.y + lineHeight / 2 - 2 }, 9, false);
  await expect(await opened).toHaveURL(`${SITE}/drifted-link-3`);
});
