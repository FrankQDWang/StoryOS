// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { test } from "vitest";

import { authorUndoInput, serverForFile, type TestServer } from "../support/http-harness.ts";
import { suggested } from "../support/replacement-suggestion.ts";

const server: TestServer = serverForFile();

const WAITS = [["林舟", 0, "change", undefined, false], ["林舟", 3, "change", undefined, false],
  ["小舟", 0, "change", undefined, false], ["小舟", 4, "keep", "说的是船", false]];

test("a suggested replacement has its places, and the author chooses a side, refuses it, and takes the refusal back", async () => {
  const { story, editorSessionId, chapters, result, places, card, refusal, choice, results } = await suggested(server, "Suggestion Novel");
  const { decision_id: _decision, tool_call_id: _call, ...shown } = result;
  assert.deepEqual(shown, { kind: "replacement", summary: "全书找到两种叫法。", state: "waiting", counts: ["2", "1"],
    pairs: [{ text: "林舟", replacement: "林晚" }, { text: "小舟", replacement: "小晚" }] });
  assert.deepEqual(await card(), ["waiting", WAITS]);
  const search = await places({ kind: "search", text: "小舟", replacement: "" });
  assert.deepEqual(search.chapters.flatMap(({ blocks }) => blocks.flatMap((each) => each.places.map(({ side }) => side))), ["change", "change"]);

  const chosen = await story.send("chooseReplacementPlace", await choice(1, true));
  assert.deepEqual([chosen.response.effect.kind, chosen.response.receipt.author_action_sequence], ["authoritative_applied", null]);
  const after = ["waiting", [...WAITS.slice(0, 3), ["小舟", 4, "change", "说的是船", true]]];
  assert.deepEqual(await card(), after);

  const refused = (await story.send("refuseReplacement", refusal)).response;
  if (refused.effect.kind !== "authoritative_applied") throw new Error("the refusal must apply");
  assert.deepEqual([await card(), (await results())?.map((each) => each.kind === "replacement" && each.state)], [["refused", []], ["refused"]]);
  const undone = (await story.send("undoLatestAuthorAction", authorUndoInput(story, { editorSessionId,
    expectedFrontier: refused.effect.author_action_sequence, expectedRevisionId: (await chapters())[2]!.revision_id }))).response;
  assert.deepEqual([undone.effect.kind, await card()], ["compensated", after]);
});
