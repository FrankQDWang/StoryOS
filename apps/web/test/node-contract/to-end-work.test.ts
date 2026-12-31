import { expect, it } from "vitest";

import type {
  RunTimelineItemInspect, ToolUseInspect,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ShownRun } from "../../src/assistant-run-outcome.ts";
import { toEndWork, type PanelWork } from "../../src/to-end-work.ts";

// The table of the states of 回到底部 (issue 2753).
const run = (timeline: RunTimelineItemInspect[], fields: Partial<ShownRun> = {}): ShownRun => ({ run_id: "run",
  status: "claimed", decision: { kind: "absent" }, skill_uses: [], plan: [], unknown_create_successor: { kind: "absent" },
  unknown_calls: [], timeline, ...fields });
const step = (tool_use: ToolUseInspect): RunTimelineItemInspect =>
  ({ kind: "tool_use", tool_call_id: tool_use.kind, tool_use });
const note: RunTimelineItemInspect = { kind: "work_note", tool_call_id: "note", text: "先读前两章。" };
const subrun = (state: "working" | "completed"): RunTimelineItemInspect =>
  ({ kind: "subrun", subrun: { subrun_id: "subrun", title: "查渡船", state } });
const chapter = (state: "working" | "done") => step({ kind: "chapter_read", state, number: 2 });
const search = (state: "working" | "done") => step({ kind: "keyword_search", state, query: "林舟" });
// A Server of a later release can give a kind that this client does not know.
const later = step(Object.assign<ToolUseInspect, { kind: string }>({ kind: "change_proposal", state: "working" },
  { kind: "image_read" }));
const settled = run([chapter("done")], { status: "completed" });

const panel = (fields: Partial<PanelWork>): PanelWork =>
  ({ works: true, run: run([]), stopping: false, offline: false, textGrows: false, unseen: false, ...fields });
const working = (...timeline: RunTimelineItemInspect[]) => panel({ run: run(timeline) });
const growing = (run_preview: NonNullable<ShownRun["run_preview"]>, ...timeline: RunTimelineItemInspect[]) =>
  panel({ run: run(timeline, { run_preview }), textGrows: true });

it.each([
  ["a stop, before each other state", panel({ stopping: true, offline: true, run: run([chapter("working")]) }), "stops"],
  ["no connection", panel({ offline: true, run: run([chapter("working")]) }), "still"],
  ["a paused Run that can go on", panel({ run: run([chapter("working")], { status: "paused" }) }), "still"],
  ["a Subrun", working(chapter("done"), subrun("working")), "splits"],
  ["a Chapter read", working(search("done"), chapter("working")), "reads"],
  ["a Memory read", working(step({ kind: "memory_read", state: "working" })), "reads"],
  ["a page read", working(step({ kind: "web_fetch", state: "working", urls: ["https://example.com"] })), "reads"],
  ["the load of a Skill", working(step({ kind: "skill_load", state: "working", skill: "a" })), "reads"],
  ["a search by the words", working(search("working")), "searches"],
  ["a search by the sense", working(step({ kind: "hybrid_search", state: "working", question: "谁" })), "searches"],
  ["a search of the Memory", working(step({ kind: "memory_search", state: "working", query: "林舟" })), "searches"],
  ["a search of the web", working(step({ kind: "web_search", state: "working", query: "渡船" })), "searches"],
  ["a change", working(step({ kind: "change_proposal", state: "working" })), "writes"],
  ["a research result", working(step({ kind: "research_result", state: "working" })), "writes"],
  ["the newest of two steps", working(chapter("working"), search("working")), "searches"],
  ["the step that works before a newer done step", working(chapter("working"), search("done")), "reads"],
  ["a step while the answer grows", growing({ answer_text: "他" }, chapter("working")), "reads"],
  ["an answer that grows", growing({ answer_text: "他" }), "writes"],
  ["a change that grows", growing({ change_texts: ["他"] }), "writes"],
  ["an answer that does not grow now", panel({ run: run([], { run_preview: { answer_text: "他" } }) }), "thinks"],
  ["a Work Note that grows", growing({ work_notes: ["先读"] }), "writes"],
  ["a stored Work Note whose last letters come", panel({ run: run([note]), textGrows: true }), "writes"],
  ["only done steps and a Work Note", working(note, chapter("done"), subrun("completed")), "thinks"],
  ["only a step of an unknown kind", working(later), "thinks"],
  ["a queued Run", panel({ run: run([], { status: "queued" }) }), "thinks"],
  ["a send with no Run yet", panel({ run: undefined }), "thinks"],
  ["a Run that works after a result that the author did not see", panel({ unseen: true }), "thinks"],
  ["a result that the author did not see", panel({ works: false, run: settled, unseen: true }), "result"],
  ["an ended Run", panel({ works: false, run: settled }), "rest"],
  ["no Run", panel({ works: false, run: undefined }), "rest"],
] as const)("shows the work of the assistant: %s", (_, given, expected) => {
  expect(toEndWork(given)).toBe(expected);
});
