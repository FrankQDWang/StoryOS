/**
 * Replays a manuscript Chapter by Chapter through the Memory work, and reports where its events go (issue 2810). It needs the release package.
 *
 *   scripts/dev-postgres.sh with node apps/web/test/support/replay-memory.ts chapters DIRECTORY --to CHAPTER [OPTION ...]
 *   scripts/dev-postgres.sh with node apps/web/test/support/replay-memory.ts scenes DIRECTORY [--attempts 3] [OPTION ...]
 *   node apps/web/test/support/replay-memory.ts questions DIRECTORY
 *   node apps/web/test/support/replay-memory.ts report DIRECTORY
 *
 * The options are `--destination volcengine_agent_plan --max-requests COUNT --max-tokens COUNT`. The default destination is the fake
 * model. For the real route, read "Live model requests" in docs/agents/delivery.md first. No part starts when the records of DIRECTORY
 * have that number of input and output tokens, or when its requests could go above the number of model requests. One part can go above
 * the number of tokens, and an attempt with Subruns above the number of requests. An unknown usage counts as 0 tokens. An embedding
 * request is no model request.
 *
 * `chapters` writes the Chapters after the last one of DIRECTORY up to `--to`, each with the captures and the passes of its day, in one
 * record and one copy of the database. Use a directory with one command at a time, one destination, and one release package. After a
 * refusal of the provider or a failure, the record of the part has `stopped` in its name, and the same command does the part again from
 * the copy before it. A request that did not leave or that got no complete answer is such a failure.
 * `scenes` first does the Intent Passes at the last Chapter. Then each attempt of a started scene starts from the same copy.
 * `questions` writes `questions.json`. A person or an agent that did not write the manuscript answers each one in `answers.json`:
 * a list of `{"id", "yes": [{"key", "quote"}], "unsure": [key]}`. Some questions need the answers of others, so do it again until
 * `questions.json` has no new question. `report` writes `report.json`. A count with no data is "unknown".
 */
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import type { WriterInput } from "./continuation-cases.ts";
import { type AttemptRecord, type Destination, lostConnection, stopReason, tokensOf } from "./continuation-record.ts";
import { ReplayServers, commitOf, replayAttempt } from "./continuation-replay.ts";
import { attemptDifferences } from "./continuation-report.ts";
import { type Answer, type MemoryRecords, answerFaults, backgroundOutcomes, leaksOf, lossReport, memoryCosts, questionsOf, requestsOfRecord } from "./memory-losses.ts";
import { CHAPTERS, type Chapter, STARTED_SCENES } from "./memory-manuscript.ts";
import { CONNECTION_FAILED, DAY_SECONDS, DIFFERENCES, type PartRecord, addChapter, letTimePass, replayPart, restoreDatabase, saveDatabase, startStory, storyOf } from "./memory-replay.ts";
import { readJson, writeJson } from "./replay-continuation.ts";

const STOPPED = /\.stopped-\d+\.json$/u;
const numbered = (chapter: number) => String(chapter).padStart(3, "0");

const RECORD = /^(?:chapter|position|scene)-.+\.json$/u;

/** Each record of the directory, in the order of its name, so the Chapters are in their order. */
function recordsIn(directory: string): { records: MemoryRecords; stopped: (PartRecord | AttemptRecord)[] } {
  const names = readdirSync(directory).filter((name) => RECORD.test(name)).sort();
  const read = <Kind>(prefix: string) => names.filter((name) => name.startsWith(prefix) && !STOPPED.test(name)).map((name) => readJson(join(directory, name)) as Kind);
  const chapters = read<PartRecord>("chapter-");
  const at = numbered(chapters.length);
  return { records: { chapters, position: read<PartRecord>(`position-${at}`)[0] ?? null, scenes: read<AttemptRecord>(`scene-${at}-`) },
    stopped: names.filter((name) => STOPPED.test(name)).map((name) => readJson(join(directory, name)) as PartRecord | AttemptRecord) };
}

/**
 * The most model requests of one part. A Run has one request for each RunStep, and one successor of a request whose result is unknown.
 * A Chapter has one capture of 8 steps and two passes of 1, because a pass gives an observation back one time. An Intent Pass has 2 steps,
 * and the Run of a scene has 24 (`max_run_steps` of Core).
 */
const MOST_REQUESTS = { chapter: 8 + 1 + 2 * (1 + 1), character: 2 + 1, scene: 24 + 1 };

/** The commands `chapters` and `scenes`. */
class Replay {
  readonly #directory: string;
  readonly #manuscript: readonly Chapter[];
  readonly #destination: Destination;
  readonly #limits: { requests: number; tokens: number };
  readonly #note: (line: string) => void;
  readonly #servers = new ReplayServers();
  #sent = 0;
  #tokens = 0;

  constructor(directory: string, manuscript: readonly Chapter[], destination: Destination, limits: { requests: number; tokens: number }, note: (line: string) => void) {
    [this.#directory, this.#manuscript, this.#destination, this.#limits, this.#note] = [directory, manuscript, destination, limits, note];
    mkdirSync(directory, { recursive: true });
    for (const name of readdirSync(directory).filter((each) => RECORD.test(each))) {
      const record = readJson(join(directory, name)) as PartRecord | AttemptRecord;
      this.#count(record);
      const now = { destination, commit: commitOf(this.#servers.packageDirectory) };
      for (const key of ["destination", "commit"] as const) {
        if (!STOPPED.test(name) && record[key] !== now[key]) throw new Error(`${name} is from another run: the ${key} ${record[key]}, and now ${now[key]}`);
      }
    }
  }

  #count(record: PartRecord | AttemptRecord): void {
    const requests = requestsOfRecord(record);
    this.#sent += requests.length;
    this.#tokens += tokensOf(requests);
  }

  #file = (name: string) => join(this.#directory, name);

  /** `needed`: the most requests that the part can send. */
  #check(name: string, needed: number): void {
    if (this.#sent + needed > this.#limits.requests || this.#tokens >= this.#limits.tokens) throw new Error(`stopped before ${name}: ${this.#sent} model requests, ${this.#tokens} tokens`);
  }

  /** The record of a part that is done, after its copy. A part with no copy did not end, and its record keeps its requests. */
  #copied(record: PartRecord, file: string): PartRecord {
    if (record.stopped !== null) return record;
    try {
      saveDatabase(file);
      return record;
    } catch (error) {
      return { ...record, stopped: `the copy failed: ${String(error)}` };
    }
  }

  /**
   * Writes the record of one part or attempt, the scene `started` with it. It ends the command when the part stopped, or when the model
   * got a text that it must not have. Then the record is no part of the run.
   */
  #settle(name: string, record: PartRecord | AttemptRecord, stopped: string | null, written: number, started: readonly Chapter[] = []): void {
    const leaks = leaksOf(requestsOfRecord(record), [...this.#manuscript.slice(0, written), ...started], this.#manuscript.slice(written));
    const reason = leaks.length > 0 ? `the model got ${JSON.stringify(leaks)}` : stopped;
    const before = readdirSync(this.#directory).filter((file) => file.startsWith(`${name}.stopped-`)).length;
    writeJson(this.#file(`${name}${reason === null ? "" : `.stopped-${before + 1}`}.json`), record, "wx");
    this.#count(record);
    this.#note(`${name} on ${this.#destination}: ${requestsOfRecord(record).length} requests, ${this.#sent} in all, ${this.#tokens} tokens in all${"entries" in record ? `, ${record.entries} entries` : ""}`);
    if (reason !== null) throw new Error(`stopped after ${name}: ${reason}`);
  }

  async chapters(to: number): Promise<void> {
    let last = recordsIn(this.#directory).records.chapters.at(-1);
    if (last !== undefined && last.chapter < to) await restoreDatabase(this.#servers, this.#file(`chapter-${numbered(last.chapter)}.dump`));
    for (let chapter = (last?.chapter ?? 0) + 1; chapter <= to; chapter += 1) {
      const name = `chapter-${numbered(chapter)}`;
      this.#check(name, MOST_REQUESTS.chapter);
      const previous = last;
      const text = this.#manuscript[chapter - 1]!;
      const record = this.#copied(await replayPart(this.#servers, this.#destination, "chapter",
        (server) => previous === undefined ? startStory(this.#servers, server, text) : addChapter(storyOf(server, previous), text)), this.#file(`${name}.dump`));
      this.#settle(name, record, record.stopped, chapter);
      if (previous !== undefined) rmSync(this.#file(`chapter-${numbered(previous.chapter)}.dump`));
      last = record;
    }
  }

  async scenes(attempts: number): Promise<void> {
    const { chapters, position: found } = recordsIn(this.#directory).records;
    const last = chapters.at(-1);
    if (last === undefined) throw new Error("the command chapters comes first");
    const name = `position-${numbered(last.chapter)}`;
    const copy = this.#file(`${name}.dump`);
    let position = found;
    if (position === null) {
      const characters = new Map(chapters.flatMap(({ versions }) => versions).map(({ entry, type, state }) => [entry, type === "character" && state === "current"]));
      this.#check(name, [...characters.values()].filter(Boolean).length * MOST_REQUESTS.character);
      await restoreDatabase(this.#servers, this.#file(`chapter-${numbered(last.chapter)}.dump`));
      position = this.#copied(await replayPart(this.#servers, this.#destination, "position", async (server) => storyOf(server, last)), copy);
      this.#settle(name, position, position.stopped, last.chapter);
    }
    const { snapshot } = position;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      for (const { id, chapter } of STARTED_SCENES) {
        const own = `scene-${numbered(last.chapter)}-${id}-${attempt}`;
        if (existsSync(this.#file(`${own}.json`))) continue;
        this.#check(own, MOST_REQUESTS.scene);
        await restoreDatabase(this.#servers, copy);
        const volumes = snapshot!.volumes.map((volume) => ({ title: volume.title, chapters: [
          ...volume.chapters.map(({ title, blocks }) => ({ title, blocks: blocks.map(({ text }) => text) })), chapter] }));
        const writer: WriterInput = { project_title: snapshot!.project_title, project_instruction: null, memory: snapshot!.memory, conversation: [],
          passage_index: "complete", volumes, position: { kind: "current_chapter", chapter: last.chapter + 1 }, request: "继续写。" };
        const record = await replayAttempt(this.#servers, id, writer, attempt, this.#destination, async (server) => {
          const story = await addChapter(storyOf(server, position!), chapter);
          await letTimePass(story, DAY_SECONDS);
          return story;
        });
        const differences = attemptDifferences(writer, record);
        const lost = lostConnection([...record.run === null ? [] : [record.run], ...record.other_runs], record.embedding_requests);
        this.#settle(own, record, lost ? CONNECTION_FAILED : stopReason(record)?.reason ?? (differences.length > 0 ? `it is not the same attempt: ${JSON.stringify(differences).slice(0, 2_000)}` : null), last.chapter, [chapter]);
      }
    }
  }

  stop = () => this.#servers.stop();
}

function answersIn(directory: string): Answer[] {
  const file = join(directory, "answers.json");
  return existsSync(file) ? readJson(file) as Answer[] : [];
}

function report(directory: string, manuscript: readonly Chapter[], note: (line: string) => void): void {
  const { records, stopped } = recordsIn(directory);
  const answers = answersIn(directory);
  const questions = questionsOf(records, manuscript, answers);
  const faults = answerFaults(questions, answers);
  if (faults.length > 0) throw new Error(`answers.json: ${faults.join("; ")}`);
  const { events, counts, not_executed } = lossReport(records, questions, answers);
  const costs = memoryCosts(records, stopped);
  const background = backgroundOutcomes(records);
  writeJson(join(directory, "report.json"), { chapters: records.chapters.length, scenes: records.scenes.length,
    unanswered_questions: questions.filter(({ id }) => !answers.some((answer) => answer.id === id)).map(({ id }) => id), counts, not_executed, differences_from_the_product: DIFFERENCES, background, costs, events }, "w");
  for (const [stage, count] of Object.entries(counts)) note(`${stage}: ${JSON.stringify(count)}`);
  note(`not executed: ${not_executed.join("; ")}`);
  note(`not as in the product: ${DIFFERENCES.join("; ")}`);
  note(`background work: ${JSON.stringify(background)}`);
  for (const [kind, cost] of [...Object.entries(costs.background), ["continuation", costs.continuation], ["stopped", costs.stopped]] as const) note(`${kind}: ${JSON.stringify(cost)}`);
}

/** Runs the command with these arguments, and gives the lines of its progress to `note`. */
export async function replayMemory(args: string[], note: (line: string) => void, manuscript: readonly Chapter[] = CHAPTERS): Promise<void> {
  const { positionals: [command, directory, ...rest], values } = parseArgs({ args, allowPositionals: true, options: {
    to: { type: "string", default: "" }, attempts: { type: "string", default: "3" }, destination: { type: "string", default: "host_fake" },
    "max-requests": { type: "string", default: "" }, "max-tokens": { type: "string", default: "" } } });
  const { destination } = values;
  const [to, attempts, requests, tokens] = [values.to, values.attempts, values["max-requests"], values["max-tokens"]].map(Number) as [number, number, number, number];
  const wrong = directory === undefined || rest.length > 0 || !["chapters", "scenes", "questions", "report"].includes(command ?? "")
    || destination !== "host_fake" && destination !== "volcengine_agent_plan" || [to, attempts, requests, tokens].some((count) => !Number.isInteger(count) || count < 0)
    || command === "chapters" && (to < 1 || to > manuscript.length);
  if (wrong) throw new Error("the head of replay-memory.ts gives the use of this command");
  if (destination !== "host_fake" && (requests === 0 || tokens === 0)) throw new Error("the real route needs --max-requests and --max-tokens");
  if (command === "report") return report(directory, manuscript, note);
  if (command === "questions") {
    const questions = questionsOf(recordsIn(directory).records, manuscript, answersIn(directory));
    writeJson(join(directory, "questions.json"), questions, "w");
    return note(`${questions.length} questions`);
  }
  const replay = new Replay(directory, manuscript, destination, { requests: requests || Infinity, tokens: tokens || Infinity }, note);
  try {
    await (command === "chapters" ? replay.chapters(to) : replay.scenes(attempts));
  } finally {
    await replay.stop();
  }
}

if (import.meta.main) await replayMemory(process.argv.slice(2), console.log);
