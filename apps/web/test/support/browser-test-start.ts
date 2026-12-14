import { beforeEach } from "vitest";

import { recordTestStart } from "./browser-command-client.ts";

// The runner of the page sends its test events late, so a test that stops the page can hide its start (#2253).
beforeEach(async ({ task }) => {
  await recordTestStart({ name: task.fullTestName });
});
