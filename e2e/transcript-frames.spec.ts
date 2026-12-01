import { expect, test } from "./harness.ts";

// What each frame shows as a Transcript closes over its Session's terminal.

test("closing a Transcript never shows a blank terminal", async ({ app, kbench }) => {
  await app.createWorkspace(kbench.instance.makeFolder("project"));
  await app.openWorkspace("project");
  const terminal = app.terminal("Prime");
  await app.runCommand(terminal, "before the transcript", "heard: before the transcript");
  await app.transcriptToggle("left").click();
  await expect(app.transcript("Prime")).toBeVisible();

  const recording = await app.recordFrames(
    (document, { transcript, terminal, output }) => ({
      transcript: document.querySelector(`[aria-label="${transcript}"]`) !== null,
      output:
        document
          .querySelector(`[aria-label="${terminal}"]`)
          ?.textContent?.includes(output) ?? false,
    }),
    {
      transcript: "Transcript Prime",
      terminal: "Terminal Prime",
      output: "heard: before the transcript",
    },
  );
  await app.closeTranscript("Prime");
  // biome-ignore lint/plugin: proving no frame goes blank needs a fixed window; nothing signals a frame that never comes.
  await app.page.waitForTimeout(2_000);
  const frames = await recording.stop();

  expect(frames.at(-1)).toEqual({ transcript: false, output: true });
  expect(frames.filter((frame) => !frame.transcript && !frame.output)).toEqual([]);
});
