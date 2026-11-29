import { expect, test } from "./harness.ts";
import { answerOffline, drawnAt, printHyperlink, SITE } from "./link-output.ts";

// This runs on the `phone` project: a touch device narrower than the layout breakpoint.

test("tapping a Link opens its address in a new browser tab and leaves the on-screen keyboard down", async ({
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
  // Short, so it is drawn on one row of the phone's narrow terminal.
  const address = `${SITE}/tapped`;
  await app.runCommand(terminal, printHyperlink(address, "tap''-me"), "tap-me");
  // The keyboard down, as the owner leaves it after typing.
  const input = terminal.getByRole("textbox", { name: "Terminal input" });
  await input.blur();
  await expect(input).not.toBeFocused();

  const opened = context.waitForEvent("page");
  const link = await drawnAt(terminal, "tap-me");
  await page.touchscreen.tap(link.x, link.y);
  const tab = await opened;

  await expect(tab).toHaveURL(address);
  // The terminal input never took focus, so the on-screen keyboard stayed down.
  expect(
    await input.evaluate((field) => field.ownerDocument.activeElement === field),
  ).toBe(false);
});
