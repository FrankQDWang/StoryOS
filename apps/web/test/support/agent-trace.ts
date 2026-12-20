import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { expect, onTestFinished } from "vitest";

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

/** Open the real command before the Worker starts. Keep reading until both pipes close. */
export async function openFollow(directory: string, story: TestStory, run: string, ...flags: string[]) {
  const child = spawn("python3", [command, directory, story.baseUrl, "follow", story.projectId, run, ...flags],
    { timeout: 60_000 });
  const lines: string[] = [];
  let stderr = "";
  createInterface({ input: child.stdout }).on("line", (line: string) => lines.push(line));
  child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
  const end = once(child, "close");
  onTestFinished(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await end;
  });
  // The wait is shorter than one quiet interval. Only a notification can satisfy a change check.
  const until = (seen: (lines: string[]) => boolean) =>
    expect.poll(() => seen(lines), { timeout: 5_000 }).toBe(true);
  child.stdin.end(story.session);
  await until((lines) => lines[0]?.includes(run) === true);
  return {
    until,
    async stop() {
      child.kill();
      await end;
    },
    async closePipe() {
      child.stdout.destroy();
      await until(() => child.exitCode !== null);
      assert.deepEqual(await end, [0, null]);
    },
    async denied() {
      await until(() => child.exitCode !== null);
      assert.deepEqual(await end, [1, null]);
      assert.equal(stderr, "Agent Trace unavailable.\n");
      return lines;
    },
    async done() {
      assert.deepEqual(await end, [0, null]);
      assert.equal(stderr, "");
      assert.doesNotMatch(lines.join("\n"), /private|session-a|SCRIPT:|Kept the narrator voice/i);
      return lines;
    },
  };
}

/** Compare each text record with the fields of its own JSON record. Keep the two references separate. */
export function checkExplanation(explanation: {
  runs: Record<string, unknown>[];
  findings: { facts: Record<string, unknown>; reference: Record<string, unknown> | null; alternative: string }[];
}, text: string) {
  function checkFields(line: string, values: Record<string, unknown>) {
    const fields = Object.fromEntries(line.split(" ").map((field) => field.split("=")));
    const expected = Object.fromEntries(Object.entries(values).map(([key, value]) =>
      [key, Array.isArray(value) ? value.join(",") || "-" : String(value ?? "unknown")]));
    assert.deepEqual(fields, expected);
  }
  const rows = (prefix: string) => text.split("\n").filter((line) => line.startsWith(prefix)).map((line) => line.slice(prefix.length));
  const runs = rows("assessment "), findings = rows("finding ");
  assert.deepEqual([runs.length, findings.length], [explanation.runs.length, explanation.findings.length]);
  explanation.runs.forEach((run, i) => checkFields(runs[i]!, run));
  explanation.findings.forEach(({ facts, reference, alternative, ...subject }, i) => {
    const [record, note] = findings[i]!.split(" alternative=");
    assert.ok(alternative.length > 0);
    assert.equal(note, alternative);
    const [current, prior] = record!.split(" reference ");
    checkFields(current!, { ...subject, ...facts });
    if (reference) checkFields(prior!, reference);
    else assert.equal(prior, undefined);
  });
}
