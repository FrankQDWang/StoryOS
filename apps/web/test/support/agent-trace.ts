import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import type { TestStory } from "./http-harness.ts";

const command = fileURLToPath(new URL("../../../../scripts/agent-trace.py", import.meta.url));

export function commandResult(directory: string, story: TestStory, operation: string, args: string[],
  options: { session?: string; origin?: string; project?: string } = {}) {
  const result = spawnSync("python3", [command, directory, options.origin ?? story.baseUrl, operation,
    options.project ?? story.projectId, ...args], { input: options.session ?? story.session,
    encoding: "utf8", timeout: 20_000 });
  assert.doesNotMatch(result.stderr, /private|session-a|session-new|SCRIPT:start_subrun/i);
  if (operation !== "item" || result.status !== 0) {
    assert.doesNotMatch(result.stdout, /private|session-a|session-new|SCRIPT:start_subrun/i);
  }
  return result;
}

export function output(directory: string, story: TestStory, operation: string, ...args: string[]) {
  const result = commandResult(directory, story, operation, args);
  assert.deepEqual([result.status, result.stderr], [0, ""]);
  return result.stdout;
}

export function checkSummary(directory: string, story: TestStory, run: string, kind: string, state: string,
  task: string, evidence: string, parentId: string | null = null, results: string[] = []) {
  const { projectId } = story;
  const json = output(directory, story, "summary", run);
  const text = output(directory, story, "summary", run, "--text");
  assert.deepEqual(JSON.parse(json), {
    kind: "run", project_id: projectId, run_id: run, run_kind: kind, state,
    task_outcome: task, evidence, parent_run_id: parentId, ...(results.length ? { result_kinds: results } : {}),
  });
  assert.equal(text,
    `run ${projectId}/${run} ${kind} ${state} task=${task} evidence=${evidence} parent=${parentId ?? "-"}`
    + (results.length ? ` results=${results.join(",")}` : "") + "\n");
}
