// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { test } from "vitest";

import { authorUndoInput, serverForFile, type CommandInput, type TestServer } from "../support/http-harness.ts";
import { suggested } from "../support/replacement-suggestion.ts";

const server: TestServer = serverForFile();

const WAITS = [["林舟", 0, "change", undefined, false], ["林舟", 3, "change", undefined, false],
  ["小舟", 0, "change", undefined, false], ["小舟", 4, "keep", "说的是船", false]];

test("a suggested replacement has its places, and the author chooses a side, refuses it, replaces, and takes each one back", async () => {
  const { story, editorSessionId, chapters, result, places, card, refusal, choice, results } = await suggested(server, "Suggestion Novel");
  const { decision_id: _decision, tool_call_id: _call, ...shown } = result;
  assert.deepEqual(shown, { kind: "replacement", summary: "全书找到两种叫法。", state: "waiting", counts: ["2", "1"],
    pairs: [{ text: "林舟", replacement: "林晚" }, { text: "小舟", replacement: "小晚" }] });
  assert.deepEqual(await card(), ["waiting", WAITS]);
  const search = await places({ kind: "search", text: "小舟", replacement: "", choices: [] });
  assert.deepEqual(search.chapters.flatMap(({ blocks }) => blocks.flatMap((each) => each.places.map(({ side }) => side))), ["change", "change"]);

  const chosen = await story.send("chooseReplacementPlace", await choice(1, true));
  assert.deepEqual([chosen.response.effect.kind, chosen.response.receipt.author_action_sequence], ["authoritative_applied", null]);
  const after = ["waiting", [...WAITS.slice(0, 3), ["小舟", 4, "change", "说的是船", true]]];
  assert.deepEqual(await card(), after);

  const refused = (await story.send("refuseReplacement", refusal)).response;
  if (refused.effect.kind !== "authoritative_applied") throw new Error("the refusal must apply");
  assert.deepEqual([await card(), (await results())?.map((each) => each.kind === "replacement" && each.state)], [["refused", []], ["refused"]]);
  const undo = async (expectedFrontier: string) => (await story.send("undoLatestAuthorAction", authorUndoInput(story, { editorSessionId, expectedFrontier,
    expectedRevisionId: (await chapters())[0]!.revision_id }))).response.effect.kind;
  assert.deepEqual([await undo(refused.effect.author_action_sequence), await card()], ["compensated", after]);

  const texts = async () => (await chapters()).map(({ body }) => body);
  const before = await texts();
  const press: CommandInput<"replaceAllMatches"> = { request: { command_schema: "storyos.command.replace-all-matches.request.v1",
    replace_all_matches_input: { editor_session_id: editorSessionId, source: { kind: "suggestion", tool_call_id: result.tool_call_id }, ...story.binding() } } };
  const { effect } = (await story.send("replaceAllMatches", press)).response;
  if (effect.kind !== "authoritative_applied") throw new Error("the press must apply");
  const [replaced] = await results() ?? [];
  assert.deepEqual([effect.replaced_count, await texts(), await card(), replaced?.kind === "replacement" && [replaced.state, replaced.counts]],
    ["4", ["林晚看林晚。", "小晚说，小晚靠岸了。", "雨停了。"], ["replaced", []], ["replaced", ["2", "2"]]]);
  const { effect: second } = (await story.send("replaceAllMatches", press)).response;
  assert.deepEqual(second, { kind: "refused", reason: "suggestion_closed" });
  assert.deepEqual([await undo(effect.author_action_sequence), await texts(), await card()], ["compensated", before, after]);
});
