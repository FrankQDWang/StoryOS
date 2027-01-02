/** The replay of one continuation case (issue 2777): a new Project for each attempt, and a request only when it has each pinned source. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { getChapter, getManuscriptTree, getProject, getProjectConversation, getProjectInstruction, listMemoryEntries,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { AuthorEditPrimitive, CreateAgentRunRequest, GetAgentRunResponse,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_PACKAGE, authorEditRequest } from "./acceptance.ts";
import { type Configuration, type Snapshot, type WriterInput, pinnedConfiguration, snapshotDifferences, workingTarget,
} from "./continuation-cases.ts";
import { type AttemptRecord, type Destination, ENDED, type EmbeddingRequest, type OtherRun, type ReplayedRun, type SentRequest, type ToolCall,
  destinationSettings, refusesSubscription } from "./continuation-record.ts";
import { BINDING, TestProject, TestServer, type TestStory, addVolume, createProject, inspectRun, runRequest, runWorker, seedMemoryEntry,
  setCurrentChapterInput, settleRun } from "./http-harness.ts";
import { type ExtraEnv, queryStoryOSPostgres } from "./node-integration.ts";

/** The time limit of one Worker pass. One pass does a whole Run, with each of its model requests. */
export const PASS_LIMIT_MS = 15 * 60_000;

/**
 * The Servers of the attempts of one release package, one for each pair of destinations. The caller of `replayAttempt` makes and
 * stops them.
 */
export class ReplayServers {
  readonly #started = new Map<string, TestServer>();
  readonly packageDirectory: string;

  constructor(packageDirectory = RELEASE_PACKAGE) {
    this.packageDirectory = packageDirectory;
  }

  async with(env: ExtraEnv): Promise<TestServer> {
    const key = JSON.stringify(env);
    const server = this.#started.get(key) ?? await TestServer.start(env, this.packageDirectory);
    this.#started.set(key, server);
    return server;
  }

  async stop(): Promise<void> {
    for (const server of this.#started.values()) await server.stop();
    this.#started.clear();
  }
}

/** The commit of a release package. */
export const commitOf = (packageDirectory: string) =>
  (JSON.parse(readFileSync(join(packageDirectory, "web", "manifest.json"), "utf8")) as { source_commit: string }).source_commit;

export const environment = (packageDirectory: string, model: Destination, embedding?: Destination): ExtraEnv =>
  ({ STORYOS_SKILLS_DIR: join(packageDirectory, "skill-packages"), ...destinationSettings(model, embedding) });

export async function rows<Row>(query: string): Promise<Row[]> {
  return JSON.parse(await queryStoryOSPostgres(`SELECT coalesce(json_agg(row_to_json(q)), '[]') FROM (${query}) AS q`)) as Row[];
}

const scopeOf = (project: TestProject) => ({ baseUrl: project.baseUrl, projectId: project.projectId, fetchImpl: project.fetchImpl });

/** Writes each of these Chapters through one Editor Session, in this order. `current` is the Current Chapter, and then it is the last one of them. */
export async function writeChapters(project: TestProject, current: string, chapters: readonly { chapterId: string; blocks: readonly string[] }[]): Promise<void> {
  const session = await project.openEditorSession();
  const { editor_session_id: editorSessionId } = session.editor_session;
  let sequence = 0;
  const edit = async (primitives: AuthorEditPrimitive[]) => {
    sequence += 1;
    const request = await authorEditRequest({ baseUrl: project.baseUrl }, { prepared: project, session }, primitives,
      { kind: "authoritative" }, String(sequence), (0xe700 + sequence).toString(16));
    const { effect } = (await project.send("applyAuthorEdit", { request })).response;
    if (effect.kind !== "authoritative_applied") throw new Error("the text of a Chapter must apply");
    return effect.authoritative_revision;
  };
  for (const { chapterId, blocks } of chapters) {
    const { chapter: { current_revision: head } } = await getChapter({ ...scopeOf(project), chapterId });
    if (current !== chapterId) {
      await project.send("setCurrentChapter", setCurrentChapterInput(project, editorSessionId, { chapterId,
        expectedCurrentChapterId: current, expectedTargetRevisionId: head.revision_id }));
      current = chapterId;
    }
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

export async function admit(project: TestProject, request: CreateAgentRunRequest): Promise<{ runId: string; conversationId: string }> {
  const { effect } = (await project.send("createAgentRun", { request })).response;
  if (effect.kind !== "admitted") throw new Error("the Run must be admitted");
  return { runId: effect.run_id, conversationId: effect.conversation_id };
}

/**
 * Without a due time, no background Memory work changes the pinned Agent Memory or sends a request. An admission that binds the
 * Project to another destination makes the work due at once, so each Worker pass has this hold before it.
 */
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

/**
 * An admitted Run binds the Project to the destinations and starts its index work. This Run has its own Conversation, and it ends before
 * a Worker claims it.
 */
export async function bindProject(project: TestProject, chapterId: string): Promise<void> {
  const { runId } = await admit(project, runRequest(chapterId, project.key(), "你好。"));
  await project.send("cancelAgentRun", { request: { command_schema: "storyos.command.cancel-agent-run.request.v1",
    cancel_agent_run_input: project.binding() }, path: { runId } });
}

/**
 * Does `work` with no research Tools in this database. A Run has them only when their Registration is active, and the first bound Project
 * writes its row. Then each row that this changed is active again, also after a failure, because the next case needs them.
 */
async function withoutWebResearch<Result>(work: () => Promise<Result>): Promise<Result> {
  const retired = (await queryStoryOSPostgres(`WITH retired AS (UPDATE storyos.tool_registration_revisions SET lifecycle = 'retired'
    WHERE registration_kind = 'mcp_remote' AND lifecycle = 'active' RETURNING tool_registration_revision) SELECT * FROM retired`)).split("\n");
  try {
    return await work();
  } finally {
    await queryStoryOSPostgres(`UPDATE storyos.tool_registration_revisions SET lifecycle = 'active'
      WHERE tool_registration_revision::text = ANY ('{${retired.join(",")}}'::text[])`);
  }
}

/** `complete`: the vectors of each Chapter cover its current text. `none`: the Project has no index work. */
export async function passageIndex(project: TestProject): Promise<Snapshot["passage_index"]> {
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

async function requestsOf(runId: string): Promise<SentRequest[]> {
  const sent = await rows<SentRequest & { payload: string | null }>(`
    SELECT model_attempt_id, payload ->> 'response_reference' AS response_reference, attempt_role AS role, dispatch_state,
           payload ->> 'rejection' AS rejection, payload ->> 'submission' AS submission, payload #>> '{execution_profile,mapping_revision}' AS mapping_revision,
           payload -> 'usage' AS usage, payload #>> '{wire,serialized_payload}' AS payload, decision_position::int AS step,
           (payload #>> '{cache,observed,cached_input_tokens}')::int AS cached_input_tokens,
           payload -> 'first_paragraph_at' AS first_paragraph_at,
           coalesce(jsonb_path_exists(payload, '$.proposed_edit.locations[*].outcome.proposal_id ? (@ != null)'), false) AS suggested
      FROM storyos.model_attempts WHERE run_id = '${runId}'::uuid ORDER BY decision_position, model_attempt_id`);
  return sent.map((each) => ({ ...each, payload: each.payload === null ? null : JSON.parse(each.payload) as unknown }));
}

const toolCallsOf = (runId: string) => rows<ToolCall>(`
  SELECT decision_position::int AS step, function_name, state, refusal, arguments, result_text, work_note FROM storyos.tool_calls
   WHERE run_id = '${runId}'::uuid ORDER BY decision_position, call_position`);

/** Each Run of the Project that there is now. */
export const runIds = async (project: TestProject) =>
  (await rows<{ run_id: string }>(`SELECT run_id FROM storyos.agent_runs WHERE project_id = '${project.projectId}'::uuid`)).map((run) => run.run_id);

/** Each Run of the Project, also one that sent no model request, without the Runs `known`. */
export async function otherRuns(project: TestProject, known: readonly string[]): Promise<OtherRun[]> {
  const found = await rows<Omit<OtherRun, "requests" | "tool_calls">>(`
    SELECT run.run_id, run.run_kind AS kind, subrun.parent_run_id, run.status
      FROM storyos.agent_runs AS run
      LEFT JOIN storyos.subrun_requests AS subrun ON (subrun.project_id, subrun.subrun_run_id) = (run.project_id, run.run_id)
     WHERE run.project_id = '${project.projectId}'::uuid ORDER BY run.run_id`);
  return Promise.all(found.filter(({ run_id: id }) => !known.includes(id)).map(async (run) =>
    ({ ...run, requests: await requestsOf(run.run_id), tool_calls: await toolCallsOf(run.run_id) })));
}

/** Each embedding request of the Project, without the requests `known`. */
export const embeddingRequests = async (project: TestProject, known: readonly string[] = []) => (await rows<EmbeddingRequest>(`
  SELECT embedding_attempt_id, cause, settlement, attempt ->> 'rejection' AS rejection
    FROM storyos.embedding_attempts WHERE project_id = '${project.projectId}'::uuid ORDER BY embedding_attempt_id`))
  .filter(({ embedding_attempt_id: id }) => !known.includes(id));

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
  return { run_id: runId, status: run.status, started_at: run.started_at,
    milliseconds: run.ended_at === undefined ? null : Date.parse(run.ended_at) - Date.parse(run.started_at),
    configuration: { destination: kind === "host_fake" ? kind : "volcengine_agent_plan", ...configuration },
    requests: await requestsOf(runId),
    tool_calls: await toolCallsOf(runId),
    draft: draftOf(run, snapshot) };
}

/** A new Project with assistance and with the manuscript, the Project Instruction, and the Memory of `writer`. Its `volumeId` is the first Volume. */
export async function makeProject(server: TestServer, writer: WriterInput): Promise<TestStory> {
  const project = await createProject(server, { title: writer.project_title });
  await project.send("updateProjectAssistance", { request: { command_schema: "storyos.command.update-project-assistance.request.v1",
    update_project_assistance_input: { availability: "available", expected_assistance_revision: "0", ...project.binding() } } });
  const volumeIds: string[] = [];
  const chapterIds: string[] = [];
  for (const { title, chapters } of writer.volumes) {
    const volume = await addVolume(project, chapters.map((chapter) => chapter.title), title);
    volumeIds.push(volume.volumeId);
    chapterIds.push(...volume.chapterIds);
  }
  // The Chapter of the position comes last, so it is the Current Chapter.
  const last = writer.position.chapter - 1;
  const texts = writer.volumes.flatMap(({ chapters }) => chapters).map(({ blocks }, index) => ({ chapterId: chapterIds[index]!, blocks }));
  await writeChapters(project, chapterIds[0]!, [...texts.filter((_, index) => index !== last), ...texts.filter((_, index) => index === last)]);
  if (writer.project_instruction !== null) {
    await project.send("updateProjectInstruction", { request: { command_schema: "storyos.command.update-project-instruction.request.v1",
      update_project_instruction_input: { text: writer.project_instruction, expected_instruction_revision: "0", ...project.binding() } } });
  }
  for (const [index, { type, ...content }] of writer.memory.entries()) {
    await seedMemoryEntry(project.projectId, type, index + 1, content);
  }
  return Object.assign(project, { volumeId: volumeIds[0]!, chapterIds });
}

/**
 * One attempt of a case. `id` names the case in the record only: no part of it goes into the Project. `make` gives a Project that has
 * the sources of `writer`. The record has only the requests after it.
 */
export async function replayAttempt(servers: ReplayServers, id: string, writer: WriterInput, attempt: number,
  destination: Destination, make = (server: TestServer) => makeProject(server, writer)): Promise<AttemptRecord> {
  const { packageDirectory } = servers;
  const real = environment(packageDirectory, destination, writer.passage_index === "complete" ? destination : undefined);
  const serving = await servers.with(real);
  // The fake model makes the starting Conversation. Then the admission of the request binds the Project to the destination.
  const first = destination === "host_fake" || writer.conversation.length === 0 ? real : environment(packageDirectory, "host_fake");
  const logged = serving.stderr.length;
  const workerLogs: string[] = [];

  const project = await make(await servers.with(first));
  const earlierEmbeddings = (await embeddingRequests(project)).map((each) => each.embedding_attempt_id);
  const { chapterIds } = project;
  const pass = async (extraEnv: ExtraEnv) => {
    await holdMemoryWork(project);
    workerLogs.push(await runWorker(["--once"], { extraEnv, timeoutMs: PASS_LIMIT_MS, packageDirectory }));
  };
  const chapterId = chapterIds[writer.position.chapter - 1]!;
  const conversationId = await startConversation(project, chapterId, writer.conversation, () => pass(first));
  const earlier = await runIds(project);
  const served = new TestProject(serving, project.projectId, project.session);
  const withoutResearch = writer.web_research === "off";
  if (withoutResearch || writer.passage_index === "complete") await bindProject(served, chapterId);
  const send = async () => {
    if (writer.passage_index === "complete") {
      // One pass does the work of one Chapter. A request that gives no vector ends its work, so the state can stay `partial`.
      for (let count = 0; count < chapterIds.length && await passageIndex(project) !== "complete"
        && !refusesSubscription(await embeddingRequests(project)); count += 1) await pass(real);
    }
    const snapshot = await readSnapshot(project, conversationId);
    const target = workingTarget(writer.position, snapshot);
    let run: ReplayedRun | null = null;
    if (target !== undefined && snapshotDifferences(writer, snapshot).length === 0) {
      const { runId } = await admit(served, { command_schema: "storyos.command.create-agent-run.request.v2", create_agent_run_input: {
        conversation: conversationId === undefined ? { kind: "new" } : { kind: "existing", conversation_id: conversationId },
        author_message: { text: writer.request }, working_target: target, instruction: { kind: "absent" }, cause: { kind: "author_request" },
        reasoning_effort: pinnedConfiguration(writer).reasoning_effort, ...BINDING, correlation_id: served.key() } });
      // After the admission, a failure of a pass does not lose the record of the requests that left.
      await settleRun(served.baseUrl, served, runId, ({ status }) => ENDED.includes(status), () => pass(real))
        .catch((error: unknown) => workerLogs.push(String(error)));
      run = await replayedRun(served, runId, snapshot);
    }
    return { snapshot, target, run };
  };
  const { snapshot, target, run } = await (withoutResearch ? withoutWebResearch(send) : send());
  // The work of this Project also stays held during the passes of a later attempt.
  await holdMemoryWork(project);
  return { case: id, attempt, destination, commit: commitOf(packageDirectory), snapshot, working_target: target ?? null, request: writer.request, run,
    other_runs: (await otherRuns(project, [...earlier, ...run === null ? [] : [run.run_id]])).filter(({ requests }) => requests.length > 0),
    embedding_requests: await embeddingRequests(project, earlierEmbeddings),
    logs: { server: serving.stderr.slice(logged), worker: workerLogs.join("") } };
}
