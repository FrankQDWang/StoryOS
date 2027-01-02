/**
 * The replay of a manuscript one Chapter at a time (issue 2810), with the background Memory work of the product. The Server and the
 * Worker do each capture and each pass by their own rules. Only the clock moves: a wait of the schedule becomes an earlier time of
 * each stored fact that the schedule reads.
 */
import { execFile, execFileSync } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { promisify } from "node:util";

import type { Snapshot } from "./continuation-cases.ts";
import { type Destination, type EmbeddingRequest, type OtherRun, limitRefusal, lostConnection, refusesSubscription } from "./continuation-record.ts";
import { PASS_LIMIT_MS, type ReplayServers, admit, bindProject, commitOf, embeddingRequests, environment, makeProject, otherRuns, passageIndex, readSnapshot, rows,
  runIds, writeChapters } from "./continuation-replay.ts";
import { TestProject, type TestServer, type TestStory, createChapterInput, runRequest, runWorker, settleRun } from "./http-harness.ts";
import type { Chapter } from "./memory-manuscript.ts";
import { queryStoryOSPostgres } from "./node-integration.ts";

/** An observation has its key `[capture, position]`, as the list of a pass has it. */
export type Observation = { capture_id: string; position: number; kind: string; type: string | null; title: string | null; text: string | null };
/** One operation that the model asked for. `entry` of the result is the entry that it wrote. */
export type Operation = { operation: { action: string; entry: number | null; entries: number[] | null; observations: number[] };
  result: "applied" | "refused" | "not_applied"; refusal: string | null; entry: number | null };
type Capture = { capture_id: string; run_id: string; chapter_id: string | null; outcome: string | null; failure_reason: string | null };
type Pass = { pass_id: string; run_id: string; outcome: string | null; failure_reason: string | null;
  observations: [capture: string, position: string][]; operations: Operation[] | null };
export type EntryVersion = { entry: number; version: number; revision: number; state: "current" | "deleted"; type: string; title: string;
  description: string; text: string; cause: { kind: string; run_id?: string } };

/** What one part of the replay did: one more Chapter, or the work before the scenes of a position. */
export type PartRecord = {
  part: "chapter" | "position";
  /** The last Chapter of the manuscript. */
  chapter: number;
  destination: Destination;
  /** The commit of the release package of the Server and the Worker. */
  commit: string;
  /** Why the part did not end. Then the next command does it again from the copy before it. */
  stopped: string | null;
  story: { project_id: string; volume_id: string; chapter_ids: string[] };
  /** Each background Run, also one that the Host refused before its request. `milliseconds`: the time of its Worker passes. */
  runs: (OtherRun & { refusal: string | null; milliseconds: number })[];
  captures: Capture[];
  observations: Observation[];
  passes: Pass[];
  versions: EntryVersion[];
  /** The current entries after the part. */
  entries: number;
  embedding_requests: EmbeddingRequest[];
  /** The sources that each attempt of a scene has. Only a position has it. */
  snapshot: Snapshot | null;
  worker_log: string;
};

const container = () => process.env.STORYOS_TEST_POSTGRES_CONTAINER!;

/** Writes a copy of the database to this file. */
export function saveDatabase(file: string): void {
  const target = openSync(file, "w");
  try {
    execFileSync("docker", ["exec", container(), "pg_dump", "-U", "postgres", "--format=custom", "--schema=storyos", "postgres"],
      { stdio: ["ignore", target, "inherit"] });
  } finally {
    closeSync(target);
  }
}

/** Gives the database the content of this copy. No Server runs during it. */
export async function restoreDatabase(servers: ReplayServers, file: string): Promise<void> {
  await servers.stop();
  await promisify(execFile)("docker", ["exec", container(), "psql", "-Xq", "-v", "ON_ERROR_STOP=1", "-U", "postgres",
    "-c", "SET client_min_messages = warning", "-c", "DROP SCHEMA storyos CASCADE"]);
  const source = openSync(file, "r");
  execFileSync("docker", ["exec", "-i", container(), "pg_restore", "-U", "postgres", "--exit-on-error", "--single-transaction", "--dbname=postgres"],
    { stdio: [source, "inherit", "inherit"] });
  closeSync(source);
}

/** A Project of an earlier part, after the copy of that part is in the database. */
export const storyOf = (server: TestServer, { story }: PartRecord): TestStory =>
  Object.assign(new TestProject(server, story.project_id, "session-a"), { volumeId: story.volume_id, chapterIds: story.chapter_ids });

/**
 * A Project with the first Chapter. The product makes no capture of a Chapter before a Run of the author completed, so the fake model
 * completes a greeting. Then another Run binds the Project to the destination of `server`.
 */
export async function startStory(servers: ReplayServers, server: TestServer, first: Chapter): Promise<TestStory> {
  const fake = environment(servers.packageDirectory, "host_fake");
  const story = await makeProject(await servers.with(fake), { project_title: "补伞人", project_instruction: null, memory: [], conversation: [],
    passage_index: "none", volumes: [{ title: "第一卷", chapters: [first] }], position: { kind: "current_chapter", chapter: 1 }, request: "" });
  const { runId } = await admit(story, runRequest(story.chapterIds[0]!, story.key(), "你好。"));
  const greeting = await settleRun(story.baseUrl, story, runId, undefined, () => runWorker(["--once"], { extraEnv: fake, packageDirectory: servers.packageDirectory }));
  if (greeting.status !== "completed") throw new Error("the greeting must complete");
  const served = Object.assign(new TestProject(server, story.projectId, story.session), { volumeId: story.volumeId, chapterIds: story.chapterIds });
  await bindProject(served, served.chapterIds[0]!);
  return served;
}

/** The Project with one more Chapter at the end, which is then the Current Chapter. */
export async function addChapter(story: TestStory, { title, blocks }: Chapter): Promise<TestStory> {
  const { effect } = (await story.send("createChapter", createChapterInput(story, story.volumeId, title, await story.treeRevision()))).response;
  if (effect.kind !== "authoritative_applied") throw new Error("Create Chapter must apply");
  await writeChapters(story, effect.current_chapter_id, [{ chapterId: effect.chapter_id, blocks }]);
  return Object.assign(story, { chapterIds: [...story.chapterIds, effect.chapter_id] });
}

/** What the replay does in another way than the product. */
export const DIFFERENCES = ["an Intent Pass runs only at a position",
  "a consolidation pass that failed goes again on the next day, and the product does it again after 30 minutes"];

/** Each stored time that the schedule of the background work compares with the present time. */
const CLOCKS = [["memory_work_schedules", "due_at"], ["memory_captures", "started_at"], ["memory_consolidation_passes", "started_at"],
  ["intent_passes", "started_at"], ["memory_entry_versions", "recorded_at"], ["memory_entry_reads", "read_at"], ["passage_index_work", "not_before"]] as const;
/** Moves each of these times back, as if the next work came this much later. */
export const letTimePass = (project: TestProject, seconds: number) => queryStoryOSPostgres(CLOCKS.map(([table, column]) =>
  `UPDATE storyos.${table} SET ${column} = ${column} - interval '${seconds} seconds' WHERE project_id = '${project.projectId}'::uuid;`).join(" "));
export const DAY_SECONDS = 86_400;
/** The Run that waits for a Worker, and the seconds to the next due work. */
type Next = { run_id: string | null; wait: number | null };
/** Why a part stops when `lostConnection` is true. Such a failure is no result of the model. */
export const CONNECTION_FAILED = "the connection to the model failed";
/** One more pass of a Run than its recovery needs. */
const PASSES_OF_A_RUN = 5;
/** The passage index does a Chapter again this many seconds after a failed try (`PASSAGE_INDEX_QUIET_TIME`). */
const INDEX_QUIET_SECONDS = 600;

/** Does `work` on a story, then the background work of one day, and gives the record of both. A failure is in the record as `stopped`. */
export async function replayPart(servers: ReplayServers, destination: Destination, part: PartRecord["part"],
  open: (server: TestServer) => Promise<TestStory>): Promise<PartRecord> {
  const env = environment(servers.packageDirectory, destination, destination);
  const story = await open(await servers.with(env));
  const project = `project_id = '${story.projectId}'::uuid`;
  const known = await runIds(story);
  const knownEmbeddings = (await embeddingRequests(story)).map((each) => each.embedding_attempt_id);
  const [before] = await rows<{ revision: number }>(`SELECT coalesce(max(memory_revision), 0)::int AS revision FROM storyos.memory_entry_versions WHERE ${project}`);
  const milliseconds: Record<string, number> = {};
  const logs: string[] = [];
  const pass = async () => { logs.push(await runWorker(["--once"], { extraEnv: env, timeoutMs: PASS_LIMIT_MS, packageDirectory: servers.packageDirectory })); };
  /** The refusal of the provider that ended this Run, or that an embedding request got. */
  const refusal = async (run: string | null) => {
    const requests = [...await rows<{ rejection: string | null }>(`SELECT payload ->> 'rejection' AS rejection FROM storyos.model_attempts
      WHERE ${project} AND run_id = (SELECT run_id FROM storyos.agent_runs WHERE ${project} AND run_id::text = '${run}' AND status <> 'completed')`),
      ...await embeddingRequests(story, knownEmbeddings)];
    return limitRefusal(requests)?.rejection ?? (refusesSubscription(requests) ? "the subscription" : null);
  };

  const connectionFailed = async (run: string) => {
    const [{ status }, requests] = [(await rows<{ status: string }>(`SELECT status FROM storyos.agent_runs WHERE ${project} AND run_id = '${run}'::uuid`))[0]!,
      await rows<{ submission: string | null }>(`SELECT payload ->> 'submission' AS submission FROM storyos.model_attempts WHERE ${project} AND run_id = '${run}'::uuid`)];
    return lostConnection({ status, requests });
  };

  // The greeting is no part of the story, so no capture reads its Conversation. An Intent Pass runs only at a position.
  const held = part === "chapter" ? "'conversation_capture', 'intent_pass'" : "'conversation_capture'";
  /** Each due work, and each work that becomes due during this day. */
  const day = async () => {
    let passed = 0;
    let passFailed = false;
    for (const passes = new Map<string, number>();;) {
      await queryStoryOSPostgres(`UPDATE storyos.memory_work_schedules SET due_at = NULL WHERE ${project} AND work_kind IN (${held})`);
      if (passFailed) await queryStoryOSPostgres(`UPDATE storyos.memory_work_schedules SET due_at = clock_timestamp() + interval '1 day' WHERE ${project} AND work_kind = 'consolidation'`);
      const [next] = await rows<Next>(`
        SELECT (SELECT run_id FROM storyos.agent_runs WHERE ${project} AND (status IN ('queued', 'claimed') OR status = 'cancelled' AND wakeup_pending) LIMIT 1) AS run_id,
               (SELECT ceil(extract(epoch FROM min(due_at) - clock_timestamp()))::int FROM storyos.memory_work_schedules
                 WHERE ${project} ${passFailed ? "AND work_kind <> 'consolidation'" : ""}) AS wait`);
      const { run_id: run, wait } = next!;
      if (run === null && wait === null) break;
      if (run === null && wait! > 0) {
        await letTimePass(story, wait!);
        passed += wait!;
      }
      const start = Date.now();
      await pass();
      if (run === null) continue;
      milliseconds[run] = (milliseconds[run] ?? 0) + Date.now() - start;
      passes.set(run, (passes.get(run) ?? 0) + 1);
      const refused = await refusal(run);
      if (refused !== null) return `the provider refused a request: ${refused}`;
      if (await connectionFailed(run)) return CONNECTION_FAILED;
      const failed = await rows(`SELECT FROM storyos.memory_consolidation_passes WHERE ${project} AND run_id = '${run}'::uuid AND outcome = 'failed'`);
      if (failed.length > 0) passFailed = true;
      if (passes.get(run)! === PASSES_OF_A_RUN) return `a background Run did not end: ${run}`;
    }
    for (let count = 0; await passageIndex(story) !== "complete"; count += 1) {
      if (count === PASSES_OF_A_RUN) return `the passage index is not complete: ${await refusal(null) ?? "no refusal"}`;
      if (count > 0) {
        await letTimePass(story, INDEX_QUIET_SECONDS);
        passed += INDEX_QUIET_SECONDS;
      }
      await pass();
    }
    await letTimePass(story, Math.max(0, DAY_SECONDS - passed));
    return null;
  };

  if (part === "position") await queryStoryOSPostgres(`UPDATE storyos.memory_work_schedules SET due_at = clock_timestamp() WHERE ${project} AND work_kind = 'intent_pass'`);
  const stopped = await day().catch((error: unknown) => String(error));
  const done = await otherRuns(story, known);
  const refusals = new Map((await rows<{ run_id: string; refusal: string | null }>(`SELECT run_id, coalesce(settlement ->> 'capability', settlement ->> 'reason') AS refusal
    FROM storyos.agent_runs WHERE ${project} AND status = 'refused'`)).map(({ run_id: id, refusal: reason }) => [id, reason]));
  const own = `${project} AND run_id = ANY ('{${done.map((run) => run.run_id).join(",")}}'::uuid[])`;
  const captures = await rows<Capture>(`SELECT capture_id, run_id, chapter_id, outcome, failure_reason FROM storyos.memory_captures WHERE ${own} ORDER BY capture_id`);
  return { part, chapter: story.chapterIds.length, destination, commit: commitOf(servers.packageDirectory), stopped,
    story: { project_id: story.projectId, volume_id: story.volumeId, chapter_ids: [...story.chapterIds] },
    runs: done.map((run) => ({ ...run, refusal: refusals.get(run.run_id) ?? null, milliseconds: milliseconds[run.run_id] ?? 0 })),
    captures,
    observations: await rows<Observation>(`SELECT capture_id, position::int AS position, kind, entry_type AS type, title, text FROM storyos.memory_observations
      WHERE ${project} AND capture_id = ANY ('{${captures.map((each) => each.capture_id).join(",")}}'::uuid[]) ORDER BY capture_id, position`),
    passes: await rows<Pass>(`SELECT pass_id, run_id, outcome, failure_reason, observations, operations FROM storyos.memory_consolidation_passes WHERE ${own} ORDER BY pass_id`),
    versions: await rows<EntryVersion>(`SELECT entry_number::int AS entry, version::int AS version, memory_revision::int AS revision, state, entry_type AS type,
      title, description, text, cause FROM storyos.memory_entry_versions WHERE ${project} AND memory_revision > ${before!.revision} ORDER BY memory_revision, entry_number`),
    entries: (await rows<{ entries: number }>(`SELECT count(*)::int AS entries FROM (SELECT DISTINCT ON (memory_entry_id) state FROM storyos.memory_entry_versions
      WHERE ${project} ORDER BY memory_entry_id, memory_revision DESC) AS latest WHERE state = 'current'`))[0]!.entries,
    embedding_requests: await embeddingRequests(story, knownEmbeddings),
    snapshot: part === "position" && stopped === null ? await readSnapshot(story) : null,
    worker_log: logs.join("") };
}
