import { afterEach, beforeEach } from "vitest";

import { recordTestProgress } from "./browser-command-client.ts";

// The runner of the page sends its test events late, so a page that stops can hide them (#2253).
beforeEach(async ({ task }) => {
  await recordTestProgress({ step: "start", id: task.id, name: task.fullTestName });
});
afterEach(async ({ task }) => {
  await recordTestProgress({ step: "end", id: task.id, name: task.fullTestName });
});
