// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { test } from "vitest";

import * as client from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { authorEditInput, authorUndoInput, createStory, problemOf, serverForFile, setCurrentChapterInput, settleOnce, type CommandInput, type TestServer }
  from "../support/http-harness.ts";

// The Profile Probe of a command that writes a Revision for each changed Chapter with one Author Action (ADR 0169).
type Choices = Extract<CommandInput<"replaceAllMatches">["request"]["replace_all_matches_input"]["source"], { kind: "search" }>["choices"];
const server: TestServer = serverForFile();

test("replaceAllMatches changes each Chapter, and one Author Undo gives each text back", async () => {
  const story = await createStory(server, { title: "Replace Novel", chapters: ["第一章", "第二章", "第三章"] });
  const call = { baseUrl: server.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl };
  const { editor_session: { editor_session_id: editorSessionId } } = await story.openEditorSession();
  const chapters = async () => Promise.all(story.chapterIds.map(async (chapterId) =>
    (await client.getChapter({ ...call, chapterId })).chapter.current_revision));
  const [first, second, third] = story.chapterIds as [string, string, string];
  let expectedCurrentChapterId = first;
  // The first Chapter is the open one at the end.
  for (const [index, [chapterId, text]] of ([[third, "雨停了。"], [second, "林舟走了。"], [first, "林舟看林舟。"]] as const).entries()) {
    const head = (await client.getChapter({ ...call, chapterId })).chapter.current_revision;
    await story.send("setCurrentChapter", setCurrentChapterInput(story, editorSessionId, { chapterId, expectedCurrentChapterId,
      expectedTargetRevisionId: head.revision_id }));
    expectedCurrentChapterId = chapterId;
    const saved = await story.send("applyAuthorEdit", authorEditInput(story, { chapterId, editorSessionId, sequence: index + 1, head,
      from: 0, to: 0, text }));
    assert.equal(saved.response.effect.kind, "authoritative_applied");
  }
  /** The text, the count, and the export that the author gets. */
  const manuscript = async () => {
    const input: CommandInput<"exportHumanReadableManuscript"> = { request: {
      command_schema: "storyos.command.export-human-readable-manuscript.request.v1",
      export_human_readable_manuscript_input: story.binding() } };
    const { effect } = (await story.send("exportHumanReadableManuscript", input)).response;
    if (effect.kind !== "admitted") throw new Error("the export must be admitted");
    await settleOnce();
    const read = await client.getHumanReadableManuscriptExport({ ...call, exportId: effect.export_id });
    if (read.status !== "ready") throw new Error("the export must be ready");
    return { texts: (await chapters()).map(({ body }) => body), characters: (await client.getStatistics(call)).manuscript, export: read.manuscript_utf8 };
  };
  const [before, revisions] = [await manuscript(), (await chapters()).map((revision) => revision.revision_id)];
  const replacement = (text: string, to: string, choices: Choices = []): CommandInput<"replaceAllMatches"> => ({ request: {
    command_schema: "storyos.command.replace-all-matches.request.v1",
    replace_all_matches_input: { editor_session_id: editorSessionId, source: { kind: "search", text, replacement: to, choices }, ...story.binding() } } });

  const { response, body, command } = await story.send("replaceAllMatches", replacement("林舟", "林舟远"));
  const { effect, receipt, editor_session_state: state, ...rest } = response;
  if (effect.kind !== "authoritative_applied") throw new Error("the replacement must apply");
  const now = await chapters();
  assert.deepEqual([effect.replaced_count, effect.kept_block_ids, now.map((revision) => revision.body)],
    ["3", [], ["林舟远看林舟远。", "林舟远走了。", "雨停了。"]]);
  assert.equal(now[2]!.revision_id, revisions[2]);
  assert.deepEqual([receipt.authoritative_revision_ids, receipt.authoritative_commit_ids.length, receipt.author_action_sequence],
    [now.slice(0, 2).map((revision) => revision.revision_id), 2, effect.author_action_sequence]);
  // The open Chapter goes on from its new text.
  assert.deepEqual([state?.base_snapshot.materialized_revision, state?.author_undo_frontier_sequence], [now[0], effect.author_action_sequence]);
  const changed = await manuscript();
  assert.deepEqual([changed.export.includes("林舟远看林舟远。"), changed.export.includes("林舟远走了。")], [true, true]);
  assert.notDeepEqual(changed.characters, before.characters);

  const repeated = await command.send();
  assert.deepEqual(repeated.response, { ...rest, effect, receipt });
  assert.ok(body.length > repeated.body.length);

  const undone = (await story.send("undoLatestAuthorAction", authorUndoInput(story, { expectedFrontier: effect.author_action_sequence,
    expectedRevisionId: now[0]!.revision_id, editorSessionId }))).response;
  if (undone.effect.kind !== "compensated") throw new Error("the Undo must compensate");
  assert.deepEqual([undone.effect.source_sequence, undone.effect.authoritative_commit_id, undone.receipt.authoritative_commit_ids.length,
    undone.receipt.expected_heads, undone.receipt.prior_heads, undone.receipt.resulting_heads,
    undone.editor_session_state?.base_snapshot.materialized_revision.body], [effect.author_action_sequence, undefined, 2,
    [now[0]!.revision_id], now.slice(0, 2).map((revision) => revision.revision_id),
    (await chapters()).slice(0, 2).map((revision) => revision.revision_id), "林舟看林舟。"]);
  assert.deepEqual(await manuscript(), before);

  // The author keeps the second place of the first Chapter. After an edit of a paragraph, a kept place keeps all of it,
  // also when the last choice of the paragraph is 换 of another place. An identity can have upper-case letters.
  const read = (choices: Choices) => client.readReplacementPlaces({ ...call, request: { schema_id: "storyos.query.replacement-places.request.v1",
    source: { kind: "search", text: "林舟", replacement: "", choices } } });
  const { chapters: [shown, later] } = await read([]);
  const keeps = (block: (typeof shown & {})["blocks"][number], place: number, digest = block.text_digest) =>
    ({ manuscript_block_id: block.manuscript_block_id, text_digest: digest, place, change: false });
  const [own, earlier] = [keeps(shown!.blocks[0]!, 1), shown!.blocks[0]!.text_digest];
  const choices = [{ ...own, manuscript_block_id: own.manuscript_block_id.toUpperCase() }, keeps(later!.blocks[0]!, 0, earlier),
    { ...keeps(later!.blocks[0]!, 1, earlier), change: true }];
  assert.deepEqual((await read(choices)).chapters.flatMap(({ blocks }) => blocks.flatMap(({ places }) => places.map(({ side, chosen, reason }) =>
    [side, chosen, reason?.kind]))), [["change", false, undefined], ["keep", true, undefined], ["unsure", false, "paragraph_changed"]]);
  const kept = (await story.send("replaceAllMatches", replacement("林舟", "林晚", choices))).response.effect;
  if (kept.kind !== "authoritative_applied") throw new Error("the replacement must apply");
  assert.deepEqual([kept.replaced_count, kept.kept_block_ids, (await chapters()).map((revision) => revision.body)],
    ["1", [], ["林晚看林舟。", "林舟走了。", "雨停了。"]]);

  // A choice for a place that the text does not have changes nothing, and a digest of another form is no request.
  const digest = shown!.blocks[0]!.text_digest;
  assert.deepEqual((await read([keeps(later!.blocks[0]!, 1)])).chapters.flatMap(({ blocks }) => blocks.flatMap(({ places }) => places.map(({ side }) => side))),
    ["change", "change"]);
  for (const wrong of ["", digest.slice(7), digest.slice(0, 70), digest.toUpperCase(), `${digest}0`]) {
    const choice = [keeps(later!.blocks[0]!, 0, wrong)];
    for (const request of [() => read(choice), () => story.send("replaceAllMatches", replacement("林舟", "林晚", choice))]) {
      const { status, code } = await problemOf(request());
      assert.deepEqual({ wrong, status, code }, { wrong, status: 400, code: "invalid_request" });
    }
  }

  for (const [text, to] of [["", "a"], ["a\nb", "a"], ["a", "a\u0000"], ["a", "a\nb"], ["a", "b".repeat(1025)]] as const) {
    const { status, code } = await problemOf(story.send("replaceAllMatches", replacement(text, to)));
    assert.deepEqual({ to: to.slice(0, 4), status, code }, { to: to.slice(0, 4), status: 400, code: "invalid_request" });
  }
});
