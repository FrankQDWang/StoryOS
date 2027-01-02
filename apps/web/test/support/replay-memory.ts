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
 * have that number of model requests or of input and output tokens, so one part can go above it. An unknown usage counts as 0
 * tokens. An embedding request is no model request.
 *
 * `chapters` writes the Chapters after the last one of DIRECTORY up to `--to`, each with the captures and the passes of its day, in one
 * record and one copy of the database. Use a directory with one command at a time. After a refusal of the provider or a failure, the
 * record of the part has `stopped` in its name, and the same command does the part again from the copy before it.
 * `scenes` first does the Intent Passes at the last Chapter. Then each attempt of a started scene starts from the same copy.
 * `questions` writes `questions.json`. A person or an agent that did not write the manuscript answers each one in `answers.json`:
 * a list of `{"id", "yes": [{"key", "quote"}], "unsure": [key]}`. `report` writes `report.json`. A count with no data is "unknown".
 */
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import type { WriterInput } from "./continuation-cases.ts";
import { type AttemptRecord, type Destination, stopReason, tokensOf } from "./continuation-record.ts";
import { ReplayServers, replayAttempt } from "./continuation-replay.ts";
import { attemptDifferences } from "./continuation-report.ts";
import { type Answer, type MemoryRecords, answerFaults, backgroundOutcomes, leaksOf, lossReport, memoryCosts, questionsOf, requestsOfRecord } from "./memory-losses.ts";
import { CHAPTERS, type Chapter, STARTED_SCENES } from "./memory-manuscript.ts";
import { DAY_SECONDS, DIFFERENCES, type PartRecord, addChapter, letTimePass, replayPart, restoreDatabase, saveDatabase, startStory, storyOf } from "./memory-replay.ts";
import { readJson, writeJson } from "./replay-continuation.ts";

const STOPPED = /\.stopped-\d+\.json$/u;
const numbered = (chapter: number) => String(chapter).padStart(3, "0");

/** Each record of the directory, in the order of its name, so the Chapters are in their order. */
function recordsIn(directory: string): { records: MemoryRecords; stopped: (PartRecord | AttemptRecord)[] } {
  const names = readdirSync(directory).filter((name) => /^(?:chapter|position|scene)-.+\.json$/u.test(name)).sort();
  const read = <Kind>(prefix: string) => names.filter((name) => name.startsWith(prefix) && !STOPPED.test(name)).map((name) => readJson(join(directory, name)) as Kind);
  const chapters = read<PartRecord>("chapter-");
  const at = numbered(chapters.length);
  return { records: { chapters, position: read<PartRecord>(`position-${at}`)[0] ?? null, scenes: read<AttemptRecord>(`scene-${at}-`) },
    stopped: names.filter((name) => STOPPED.test(name)).map((name) => readJson(join(directory, name)) as PartRecord | AttemptRecord) };
}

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
    for (const name of readdirSync(directory).filter((each) => /^(?:chapter|position|scene)-.+\.json$/u.test(each))) this.#count(readJson(join(directory, name)) as PartRecord);
  }

  #count(record: PartRecord | AttemptRecord): void {
    const requests = requestsOfRecord(record);
    this.#sent += requests.length;
    this.#tokens += tokensOf(requests);
  }

  #file = (name: string) => join(this.#directory, name);

  /** `needed`: the requests that the part can send. */
  #check(name: string, needed = 1): void {
    if (this.#sent + needed > this.#limits.requests || this.#tokens >= this.#limits.tokens) throw new Error(`stopped before ${name}: ${this.#sent} model requests, ${this.#tokens} tokens`);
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
      this.#check(name);
      const previous = last;
      const text = this.#manuscript[chapter - 1]!;
      const record = await replayPart(this.#servers, this.#destination, "chapter",
        (server) => previous === undefined ? startStory(this.#servers, server, text) : addChapter(storyOf(server, previous), text));
      // The record comes after its copy, so a Chapter with a record has a copy.
      if (record.stopped === null) saveDatabase(this.#file(`${name}.dump`));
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
      // An Intent Pass has one request or two for each character.
      const characters = new Map(chapters.flatMap(({ versions }) => versions).map(({ entry, type, state }) => [entry, type === "character" && state === "current"]));
      this.#check(name, [...characters.values()].filter(Boolean).length + 1);
      await restoreDatabase(this.#servers, this.#file(`chapter-${numbered(last.chapter)}.dump`));
      position = await replayPart(this.#servers, this.#destination, "position", async (server) => storyOf(server, last));
      if (position.stopped === null) saveDatabase(copy);
      this.#settle(name, position, position.stopped, last.chapter);
    }
    const { snapshot } = position;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      for (const { id, chapter } of STARTED_SCENES) {
        const own = `scene-${numbered(last.chapter)}-${id}-${attempt}`;
        if (existsSync(this.#file(`${own}.json`))) continue;
        this.#check(own);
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
        this.#settle(own, record, stopReason(record)?.reason ?? (differences.length > 0 ? `it is not the same attempt: ${JSON.stringify(differences).slice(0, 2_000)}` : null), last.chapter, [chapter]);
      }
    }
  }

  stop = () => this.#servers.stop();
}

function report(directory: string, manuscript: readonly Chapter[], note: (line: string) => void): void {
  const { records, stopped } = recordsIn(directory);
  const questions = questionsOf(records, manuscript);
  const file = join(directory, "answers.json");
  const answers = existsSync(file) ? readJson(file) as Answer[] : [];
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
    const questions = questionsOf(recordsIn(directory).records, manuscript);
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
