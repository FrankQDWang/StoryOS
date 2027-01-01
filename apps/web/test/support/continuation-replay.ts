/** The replay of one continuation case (issue 2777): a new Project for each attempt, and a request only when it has each pinned source. */
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { getChapter, getManuscriptTree, getProject, getProjectConversation, getProjectInstruction, listMemoryEntries,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { AuthorEditPrimitive, CreateAgentRunRequest, GetAgentRunResponse,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { authorEditRequest } from "./acceptance.ts";
import { type Configuration, type Difference, type Position, type ResolvedPosition, type Snapshot, type WriterInput,
  configurationDifferences, pinnedConfiguration, resolvePosition, snapshotDifferences } from "./continuation-cases.ts";
import { BINDING, TestProject, TestServer, addVolume, createProject, inspectRun, runRequest, runWorker, seedMemoryEntry,
  setCurrentChapterInput, settleRun } from "./http-harness.ts";
import { queryStoryOSPostgres } from "./node-integration.ts";

export type Destination = "host_fake" | "volcengine_agent_plan";
const SKILLS_DIR = fileURLToPath(new URL("../../../../target/release-package/skill-packages", import.meta.url));
/** The time limit of one Worker pass. One pass does a whole Run, with each of its model requests. */
const PASS_LIMIT_MS = 15 * 60_000;
const ENDED = ["completed", "refused", "cancelled"];

/** One model request of the Run, as the store has it. The identity of the attempt (UUID v7) gives its time. */
export type SentRequest = { model_attempt_id: string; response_reference: string | null; role: string; dispatch_state: string; mapping_revision: string; usage: unknown; payload: unknown };
export type ReplayedRun = {
  run_id: string;
  status: string;
  /** From the admission of the Run to its end. */
  milliseconds: number | null;
  configuration: Configuration;
  requests: SentRequest[];
  tool_calls: { function_name: string; state: string; refusal: string | null; arguments: unknown; result_text: string | null }[];
  draft: { answer: string | null; candidates: { chapter: number; block: number; text: string }[] };
};
export type AttemptRecord = {
  case: string;
  attempt: number;
  destination: Destination;
  snapshot: Snapshot;
  position: ResolvedPosition | null;
  /** What the request form carries of the position. A caret needs the request form of issue 2779. */
  sent_position: "chapter" | "selection";
  request: string;
  /** The differences of the sources, or, after a request, of the configuration and the end of the Run. */
  differences: Difference[];
  /** `null` when a pinned source was missing or different, so no request left. */
  run: ReplayedRun | null;
  logs: { server: string; worker: string };
};

async function rows<Row>(query: string): Promise<Row[]> {
  return JSON.parse(await queryStoryOSPostgres(`SELECT coalesce(json_agg(row_to_json(q)), '[]') FROM (${query}) AS q`)) as Row[];
}

const scopeOf = (project: TestProject) => ({ baseUrl: project.baseUrl, projectId: project.projectId, fetchImpl: project.fetchImpl });

/** Writes each Chapter through one Editor Session. The Chapter of the position comes last, so it is the Current Chapter. */
async function writeManuscript(project: TestProject, chapterIds: readonly string[], writer: WriterInput): Promise<void> {
  const session = await project.openEditorSession();
  const { editor_session_id: editorSessionId } = session.editor_session;
  const texts = writer.volumes.flatMap(({ chapters }) => chapters.map(({ blocks }) => blocks));
  let current = chapterIds[0]!;
  let sequence = 0;
  const edit = async (primitives: AuthorEditPrimitive[]) => {
    sequence += 1;
    const request = await authorEditRequest({ baseUrl: project.baseUrl }, { prepared: project, session }, primitives,
      { kind: "authoritative" }, String(sequence), (0xe700 + sequence).toString(16));
    const { effect } = (await project.send("applyAuthorEdit", { request })).response;
    if (effect.kind !== "authoritative_applied") throw new Error("the text of a Chapter must apply");
    return effect.authoritative_revision;
  };
  const last = writer.position.chapter - 1;
  for (const index of [...texts.keys()].sort((left, right) => Number(left === last) - Number(right === last))) {
    const { chapter: { current_revision: head } } = await getChapter({ ...scopeOf(project), chapterId: chapterIds[index]! });
    if (current !== chapterIds[index]) {
      await project.send("setCurrentChapter", setCurrentChapterInput(project, editorSessionId, { chapterId: chapterIds[index]!,
        expectedCurrentChapterId: current, expectedTargetRevisionId: head.revision_id }));
      current = chapterIds[index]!;
    }
    const blocks = texts[index]!;
    if (blocks.join("") === "") continue;
    let blockId = head.blocks[0]!.manuscript_block_id;
    await edit([{ kind: "replace_block_selection", manuscript_block_id: blockId, from: 0, to: 0, text: blocks.join("") }]);
    const splits = blocks.slice(0, -1).map((text): AuthorEditPrimitive => {
      const split = { kind: "split_block" as const, manuscript_block_id: blockId, offset: text.length, new_manuscript_block_id: project.key() };
      blockId = split.new_manuscript_block_id;
      return split;
    });
    if (splits.length > 0) await edit(splits);
  }
}

type Admission = CreateAgentRunRequest["create_agent_run_input"];

async function admit(project: TestProject, request: CreateAgentRunRequest): Promise<{ runId: string; conversationId: string }> {
  const { effect } = (await project.send("createAgentRun", { request })).response;
  if (effect.kind !== "admitted") throw new Error("the Run must be admitted");
  return { runId: effect.run_id, conversationId: effect.conversation_id };
}

/** Without a due time, no background Memory work changes the pinned Agent Memory or sends a request. */
const holdMemoryWork = (project: TestProject) => queryStoryOSPostgres(
  `UPDATE storyos.memory_work_schedules SET due_at = NULL WHERE project_id = '${project.projectId}'::uuid`);

/** The fake model ends each turn, and then the turn gets the answer of the case. With no response to continue, the next request has each turn as text. */
async function startConversation(project: TestProject, chapterId: string, turns: WriterInput["conversation"],
  settle: () => Promise<unknown>): Promise<string | undefined> {
  let conversationId: string | undefined;
  for (const { author, assistant } of turns) {
    const turn = await admit(project, runRequest(chapterId, project.key(), author,
      conversationId === undefined ? { kind: "new" } : { kind: "existing", conversation_id: conversationId }));
    conversationId = turn.conversationId;
    assert.equal((await settleRun(project.baseUrl, project, turn.runId, undefined, settle)).status, "completed");
    await queryStoryOSPostgres(`
      UPDATE storyos.tool_calls SET work_note = '${assistant.replaceAll("'", "''")}' WHERE run_id = '${turn.runId}'::uuid AND call_position = 0;
      UPDATE storyos.model_attempts SET payload = payload - 'produced_binding', continuation_binding_id = NULL
       WHERE run_id = '${turn.runId}'::uuid`);
  }
  return conversationId;
}

/** An admitted Run starts the index work of its Project. This Run has its own Conversation, and it ends before a Worker claims it. */
async function startPassageIndex(project: TestProject, chapterId: string): Promise<void> {
  const { runId } = await admit(project, runRequest(chapterId, project.key(), "你好。"));
  await project.send("cancelAgentRun", { request: { command_schema: "storyos.command.cancel-agent-run.request.v1",
    cancel_agent_run_input: project.binding() }, path: { runId } });
}

/** `complete`: the vectors of each Chapter cover its current text. `none`: the Project has no index work. */
async function passageIndex(project: TestProject): Promise<Snapshot["passage_index"]> {
  const [state] = await rows<{ chapters: number; indexed: number; work: number }>(`
    SELECT count(*)::int AS chapters, count(work.chapter_id)::int AS work,
           (count(*) FILTER (WHERE work.completed_generation = work.mark_generation))::int AS indexed
      FROM storyos.manuscript_objects AS chapter
      LEFT JOIN storyos.passage_index_work AS work ON (work.project_id, work.chapter_id) = (chapter.project_id, chapter.manuscript_object_id)
     WHERE chapter.project_id = '${project.projectId}'::uuid AND chapter.object_kind = 'chapter'`);
  return state!.work === 0 ? "none" : state!.indexed === state!.chapters ? "complete" : "partial";
}

/** Reads each pinned source of the Project from the Server. Only the state of the passage index comes from the store. */
export async function readSnapshot(project: TestProject, conversationId?: string): Promise<Snapshot> {
  const scope = scopeOf(project);
  const [read, tree, instruction, memory, conversation] = await Promise.all([getProject(scope), getManuscriptTree(scope),
    getProjectInstruction(scope), listMemoryEntries(scope),
    conversationId === undefined ? undefined : getProjectConversation({ ...scope, conversationId })]);
  const volumes = await Promise.all(tree.volumes.map(async ({ title, chapters }) => ({ title,
    chapters: await Promise.all(chapters.map(async (node) => {
      const { chapter: { current_revision: revision } } = await getChapter({ ...scope, chapterId: node.chapter_id });
      return { chapter_id: node.chapter_id, revision_id: revision.revision_id, title: node.title,
        blocks: revision.blocks.map(({ manuscript_block_id: id, text }) => ({ block_id: id, text })) };
    })) })));
  return { project_id: project.projectId, project_title: read.project.title, project_instruction: instruction.instruction?.text ?? null,
    volumes,
    memory: [...memory.entries].sort((left, right) => Number(left.entry_number) - Number(right.entry_number))
      .map(({ entry_type: type, title, description, text }) => ({ type, title, description, text })),
    conversation: (conversation?.runs ?? []).map(({ author_message: author, results }) =>
      ({ author, assistant: results.flatMap((result) => result.kind === "answer" ? [result.text] : []).join("\n\n") })),
    passage_index: await passageIndex(project) };
}

/** The Working Target that carries the position. This is the one place to change when the request form gets a caret. */
function workingTarget(position: Position, at: ResolvedPosition): NonNullable<Admission["working_target"]> {
  if (position.kind === "caret") return { kind: "current_chapter", chapter_id: at.chapter_id };
  const point = ({ block_id: id, offset }: ResolvedPosition["start"]) => ({ manuscript_block_id: id, offset });
  return { kind: "selection_references", source_chapter_id: at.chapter_id, references: [{ kind: "chapter_text",
    chapter_id: at.chapter_id, base_authoritative_revision_id: at.revision_id,
    coordinate_profile: "storyos.editor.utf16-code-unit.v1", start: point(at.start), end: point(at.end) }] };
}

/** The last candidate text of each Block that the Run proposed, and its answer. */
function draftOf(run: GetAgentRunResponse, snapshot: Snapshot): ReplayedRun["draft"] {
  const chapters = snapshot.volumes.flatMap((volume) => volume.chapters);
  const candidates = new Map<string, ReplayedRun["draft"]["candidates"][number]>();
  const answers: string[] = [];
  for (const result of run.results ?? []) {
    if (result.kind === "answer") answers.push(result.text);
    if (result.kind !== "proposal") continue;
    for (const location of result.locations.filter(({ outcome }) => outcome.kind !== "refused")) {
      const chapter = chapters.findIndex(({ chapter_id: id }) => id === location.chapter_id);
      const block = chapters[chapter]?.blocks.findIndex(({ block_id: id }) => id === location.manuscript_block_id) ?? -1;
      candidates.set(location.manuscript_block_id, { chapter: chapter + 1, block: block + 1, text: location.candidate_text });
    }
  }
  return { answer: answers.length === 0 ? null : answers.join("\n\n"), candidates: [...candidates.values()] };
}

async function replayedRun(project: TestProject, runId: string, snapshot: Snapshot): Promise<ReplayedRun> {
  const run = await inspectRun(project.baseUrl, project, runId);
  const where = `run_id = '${runId}'::uuid`;
  const [facts] = await rows<Omit<Configuration, "destination"> & { kind: string }>(`
    SELECT registration.model_kind AS kind, registration.provider_model_id, run.reasoning_effort,
           (SELECT coalesce(json_agg(tool ->> 'name'), '[]') FROM jsonb_array_elements(
              (SELECT payload #> '{step_snapshot,tool_exposure,tools}' FROM storyos.model_attempts
                WHERE ${where} ORDER BY decision_position, model_attempt_id LIMIT 1)) AS tool) AS tools
      FROM storyos.agent_runs AS run JOIN storyos.model_registration_revisions AS registration USING (model_registration_revision)
     WHERE ${where}`);
  const { kind, ...configuration } = facts!;
  return { run_id: runId, status: run.status,
    milliseconds: run.ended_at === undefined ? null : Date.parse(run.ended_at) - Date.parse(run.started_at),
    configuration: { destination: kind === "host_fake" ? kind : "volcengine_agent_plan", ...configuration },
    requests: (await rows<SentRequest & { payload: string | null }>(`
      SELECT model_attempt_id, payload ->> 'response_reference' AS response_reference, attempt_role AS role, dispatch_state, payload #>> '{execution_profile,mapping_revision}' AS mapping_revision,
             payload -> 'usage' AS usage, payload #>> '{wire,serialized_payload}' AS payload
        FROM storyos.model_attempts WHERE ${where} ORDER BY decision_position, model_attempt_id`))
      .map((sent) => ({ ...sent, payload: sent.payload === null ? null : JSON.parse(sent.payload) as unknown })),
    tool_calls: await rows(`SELECT function_name, state, refusal, arguments, result_text FROM storyos.tool_calls
      WHERE ${where} ORDER BY decision_position, call_position`),
    draft: draftOf(run, snapshot) };
}

/** The pinned configuration on this destination: the fake destination has its own model. */
const configurationOn = (destination: Destination, writer: WriterInput): Configuration => ({ ...pinnedConfiguration(writer),
  ...destination === "host_fake" ? { destination, provider_model_id: "host-fake" } : {} });

/** One attempt of a case. `id` names the case in the record only: no part of it goes into the Project. */
export async function replayAttempt(id: string, writer: WriterInput, attempt: number, destination: Destination): Promise<AttemptRecord> {
  const fake = { STORYOS_SKILLS_DIR: SKILLS_DIR, STORYOS_MODEL_DESTINATION: "host_fake" };
  const real = { ...fake, STORYOS_MODEL_DESTINATION: destination,
    ...writer.passage_index === "complete" ? { STORYOS_EMBEDDING_DESTINATION: destination } : {} };
  const workerLogs: string[] = [];
  const pass = async (extraEnv: Readonly<Record<string, string>>) => {
    workerLogs.push(await runWorker(["--once"], { extraEnv, timeoutMs: PASS_LIMIT_MS }));
  };
  // The fake model makes the starting Conversation. The second Server has the destination of the case.
  const servers: TestServer[] = [];
  const start = async (extraEnv: Readonly<Record<string, string>>) => {
    const server = await TestServer.start(extraEnv);
    servers.push(server);
    return server;
  };
  try {
    const [preparing, serving] = [await start(fake), await start(real)];
    const project = await createProject(preparing, { title: writer.project_title });
    await project.send("updateProjectAssistance", { request: { command_schema: "storyos.command.update-project-assistance.request.v1",
      update_project_assistance_input: { availability: "available", expected_assistance_revision: "0", ...project.binding() } } });
    const chapterIds: string[] = [];
    for (const { title, chapters } of writer.volumes) {
      chapterIds.push(...(await addVolume(project, chapters.map((chapter) => chapter.title), title)).chapterIds);
    }
    await writeManuscript(project, chapterIds, writer);
    if (writer.project_instruction !== null) {
      await project.send("updateProjectInstruction", { request: { command_schema: "storyos.command.update-project-instruction.request.v1",
        update_project_instruction_input: { text: writer.project_instruction, expected_instruction_revision: "0", ...project.binding() } } });
    }
    for (const [index, { type, ...content }] of writer.memory.entries()) {
      await seedMemoryEntry(project.projectId, type, index + 1, content);
    }
    const chapterId = chapterIds[writer.position.chapter - 1]!;
    const conversationId = await startConversation(project, chapterId, writer.conversation, () => pass(fake));
    await holdMemoryWork(project);
    const served = new TestProject(serving, project.projectId, project.session);
    if (writer.passage_index === "complete") {
      await startPassageIndex(served, chapterId);
      // One pass does the work of one Chapter. A request that gives no vector ends its work, so the state can stay `partial`.
      for (let count = 0; count < chapterIds.length && await passageIndex(project) !== "complete"; count += 1) await pass(real);
    }

    const snapshot = await readSnapshot(project, conversationId);
    const position = resolvePosition(writer.position, snapshot);
    const record: AttemptRecord = { case: id, attempt, destination, snapshot, position: position ?? null,
      sent_position: writer.position.kind === "caret" ? "chapter" : "selection", request: writer.request,
      differences: snapshotDifferences(writer, snapshot), run: null, logs: { server: "", worker: "" } };
    if (record.differences.length === 0) {
      const { runId } = await admit(served, { command_schema: "storyos.command.create-agent-run.request.v2", create_agent_run_input: {
        conversation: conversationId === undefined ? { kind: "new" } : { kind: "existing", conversation_id: conversationId },
        author_message: { text: writer.request }, working_target: workingTarget(writer.position, position!),
        instruction: { kind: "absent" }, cause: { kind: "author_request" },
        reasoning_effort: pinnedConfiguration(writer).reasoning_effort, ...BINDING, correlation_id: served.key() } });
      // After the admission, a failure of a pass does not lose the record of the requests that left.
      await settleRun(served.baseUrl, served, runId, ({ status }) => ENDED.includes(status), () => pass(real))
        .catch((error: unknown) => workerLogs.push(String(error)));
      await holdMemoryWork(project);
      record.run = await replayedRun(served, runId, snapshot);
      record.differences = [...configurationDifferences(configurationOn(destination, writer), record.run.configuration),
        ...ENDED.includes(record.run.status) ? [] : [{ part: "end of the Run", state: "missing" as const, expected: ENDED, found: record.run.status }]];
    }
    return { ...record, logs: { server: serving.stderr, worker: workerLogs.join("") } };
  } finally {
    for (const server of servers) await server.stop();
  }
}
