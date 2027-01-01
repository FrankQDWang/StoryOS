import * as client from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { runRequest } from "./acceptance.ts";
import { authorEditInput, createStory, drainLeftoverWork, postRun, setCurrentChapterInput, settleRun, type CommandInput, type TestServer } from "./http-harness.ts";

/**
 * A Project of three Chapters whose Run suggests 林舟 → 林晚 and 小舟 → 小晚. The two places of 小舟 have doubt: the first
 * one changes, and the second one stays.
 */
export async function suggested(server: TestServer, title: string) {
  await drainLeftoverWork();
  const story = await createStory(server, { title, assistance: true, chapters: ["第一章", "第二章", "第三章"] });
  const call = { baseUrl: server.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl };
  const { editor_session: { editor_session_id: editorSessionId } } = await story.openEditorSession();
  const chapters = async () => Promise.all(story.chapterIds.map(async (chapterId) =>
    (await client.getChapter({ ...call, chapterId })).chapter.current_revision));
  const [first, second, third] = story.chapterIds as [string, string, string];
  let expectedCurrentChapterId = first;
  // The last Chapter is the open one at the end, so the Run can read each Chapter.
  for (const [index, [chapterId, text]] of ([[first, "林舟看林舟。"], [second, "小舟说，小舟靠岸了。"], [third, "雨停了。"]] as const).entries()) {
    const head = (await client.getChapter({ ...call, chapterId })).chapter.current_revision;
    if (chapterId !== expectedCurrentChapterId) {
      await story.send("setCurrentChapter", setCurrentChapterInput(story, editorSessionId, { chapterId, expectedCurrentChapterId,
        expectedTargetRevisionId: head.revision_id }));
      expectedCurrentChapterId = chapterId;
    }
    await story.send("applyAuthorEdit", authorEditInput(story, { chapterId, editorSessionId, sequence: index + 1, head, from: 0, to: 0, text }));
  }
  const block = (await chapters())[1]!.blocks[0]!.manuscript_block_id;
  const script = JSON.stringify({ summary: "全书找到两种叫法。", pairs: [
    { text: "林舟", replacement: "林晚", places: null },
    { text: "小舟", replacement: "小晚", places: { change: [{ block_id: block, match: 1 }],
      keep: [{ block_id: block, match: 2, reason: "说的是船" }], unsure: [] } }] });
  const created = await postRun(server.baseUrl, story.fetchImpl, story.projectId, story.key(),
    runRequest(third, story.key(), `SCRIPT:propose_replacement ${script}`));
  if (created.effect.kind !== "admitted") throw new Error("the Run must be admitted");
  const runId = created.effect.run_id;
  const run = await settleRun(server.baseUrl, story, runId);
  const [result] = run.results ?? [];
  if (result?.kind !== "replacement") throw new Error("the Run must have a replacement");
  const toolCallId = result.tool_call_id;
  const path = { toolCallId };
  const places = (source: client.ReplacementPlacesSource) => client.readReplacementPlaces({ ...call, request: {
    schema_id: "storyos.query.replacement-places.request.v1", source } });
  /** The state of the card, and each place with its side, its reason, and whether the author chose it. */
  const card = async () => {
    const { state, chapters: shown } = await places({ kind: "suggestion", tool_call_id: toolCallId });
    return [state, shown.flatMap(({ blocks }) => blocks.flatMap(({ text, places: each }) =>
      each.map(({ start, end, side, reason, chosen }) => [text.slice(start, end), start, side, reason?.kind === "assistant" ? reason.text : reason?.kind, chosen])))];
  };
  const refusal: CommandInput<"refuseReplacement"> = { path, request: { command_schema: "storyos.command.refuse-replacement.request.v1",
    refuse_replacement_input: story.binding() } };
  const digest = async () => (await places({ kind: "suggestion", tool_call_id: toolCallId })).chapters.at(-1)!.blocks[0]!.text_digest;
  const choice = async (place: number, change: boolean): Promise<CommandInput<"chooseReplacementPlace">> => ({ path, request: {
    command_schema: "storyos.command.choose-replacement-place.request.v1", choose_replacement_place_input: { chapter_id: second,
      manuscript_block_id: block, text_digest: await digest(), place, change, ...story.binding() } } });
  return { story, call, editorSessionId, chapters, result, places, card, refusal, choice,
    results: async () => (await client.getAgentRun({ ...call, runId })).results };
}
