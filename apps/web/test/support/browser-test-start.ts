import { beforeEach, vi } from "vitest";

import { recordTestProgress } from "./browser-command-client.ts";

// Vitest waits 50 ms between two tries of `expect.poll`, and most states of the page come in a few milliseconds (#2580).
vi.setConfig({ expect: { poll: { interval: 10 } } });

// The runner of the page sends its test events late, so a page that stops can hide them (#2253). `onTestFinished`
// runs after each `afterEach` hook of the test, also after a hook that fails.
beforeEach(async ({ task, onTestFinished }) => {
  const test = { id: task.id, name: task.fullTestName };
  onTestFinished(async () => { await recordTestProgress({ step: "end", ...test }); });
  await recordTestProgress({ step: "start", ...test });
});
