/**
 * Where the events of the Memory replay go (issue 2810): one row for each event, and the counts of each stage. Code reads the facts of
 * the records. A person or an agent that did not write the manuscript answers the questions about the meaning of a text.
 */
import labels from "../../../../fixtures/continuation-cases/memory-losses/events.json" with { type: "json" };
import { type AttemptRecord, type SentRequest, hasReportedUsage, modelRequests, runsOfDraft, usedTokens } from "./continuation-record.ts";
import { textsOf } from "./continuation-report.ts";
import { type Chapter, STARTED_SCENES } from "./memory-manuscript.ts";
import type { EntryVersion, Observation, PartRecord } from "./memory-replay.ts";

export type StoryEvent = { id: string; chapter: number; kind: string; fact: string; quote: string; words: string[] };
type Use = { scene: string; event: string | null; expected: string; breaks: string };
export const EVENTS: readonly StoryEvent[] = labels.events;
export const USES: readonly Use[] = labels.uses;

/** An answer names the items that fit the question, each with words of its text, and the items that are not clear. */
export type Question = { id: string; ask: string; context: string[]; items: { key: string; text: string }[] };
export type Answer = { id: string; yes: { key: string; quote: string }[]; unsure: string[] };
/** The records of one run, without the parts and the attempts that stopped. The parts are in the order of the Chapters. */
export type MemoryRecords = { chapters: readonly PartRecord[]; position: PartRecord | null; scenes: readonly AttemptRecord[] };

// The examination of what the model got.

/** The parts of a text between its marks. A short part is no proof, because two Chapters can have the same one. */
const piecesOf = (text: string) => text.split(/[。？！“”；\n\\"]+/u).filter((piece) => piece.length >= 10);
const LABEL_TEXTS = [...EVENTS.flatMap(({ id, fact }) => [id, fact]), ...USES.flatMap(({ expected, breaks }) => [expected, breaks])];

/** Each label, and each text that the author had not written yet, in what the model got. `written`: the Chapters up to this time. */
export function leaksOf(requests: readonly SentRequest[], written: readonly Chapter[], later: readonly Chapter[]): string[] {
  const pieces = (chapters: readonly Chapter[]) => chapters.flatMap(({ blocks }) => blocks.flatMap(piecesOf));
  const known = new Set(pieces(written));
  const unknown = new Set(pieces([...later, ...STARTED_SCENES.map(({ chapter }) => chapter)]).filter((piece) => !known.has(piece)));
  const texts = requests.flatMap(({ payload }) => textsOf(payload));
  return [...new Set([...texts.flatMap(piecesOf).filter((piece) => unknown.has(piece)), ...LABEL_TEXTS.filter((label) => texts.some((text) => text.includes(label)))])];
}

// The way of an event through the Memory.

const keyOf = (entry: EntryVersion) => `${entry.entry}.${entry.version}`;
const textOf = ({ title, description, text }: EntryVersion) => `${title}\n${description}\n${text}`;
const observationText = ({ title, text }: Observation) => `${title ?? ""}\n${text ?? ""}`;
const partsOf = ({ chapters, position }: MemoryRecords) => [...chapters, ...position === null ? [] : [position]];
const versionsOf = (records: MemoryRecords) => partsOf(records).flatMap((part) => part.versions.map((version) => ({ ...version, chapter: part.chapter })));
const passesOf = (records: MemoryRecords) => partsOf(records).flatMap((part) => part.passes);
/** The last version of each entry, if it is current. */
function currentOf(records: MemoryRecords) {
  const last = new Map(versionsOf(records).map((version) => [version.entry, version]));
  return [...last.values()].filter(({ state }) => state === "current");
}

/** The capture that read the Chapter, with its observations. Each Chapter has one text, so a later capture of it is a second try. */
function captureOf({ chapters }: MemoryRecords, chapter: number) {
  const part = chapters[chapter - 1];
  const capture = part?.captures.filter((each) => each.chapter_id === part.story.chapter_ids[chapter - 1]).at(-1);
  return capture === undefined ? undefined
    : { ...capture, observations: part!.observations.filter((each) => each.capture_id === capture.capture_id && each.kind === "observation") };
}

/** What the passes did with these observations: the operations that name one of them, each with its pass. */
function operationsOf(records: MemoryRecords, observations: readonly Observation[]) {
  const wanted = new Set(observations.map((each) => `${each.capture_id}.${each.position}`));
  return passesOf(records).flatMap((pass) => {
    const numbers = pass.observations.flatMap(([capture, position], index) => wanted.has(`${capture}.${position}`) ? [index + 1] : []);
    if (numbers.length === 0) return [];
    const operations = (pass.operations ?? []).filter(({ operation }) => operation.observations.some((number) => numbers.includes(number)));
    return [{ pass, operations }];
  });
}

/** The versions that the passes wrote from these observations, and the current entries that come from them, also through a merge. */
function entriesFrom(records: MemoryRecords, observations: readonly Observation[]) {
  const versions = versionsOf(records);
  const written = operationsOf(records, observations).flatMap(({ pass, operations }) => operations.flatMap(({ result, entry }) =>
    versions.filter((version) => result === "applied" && version.entry === entry && version.cause.run_id === pass.run_id)));
  const entries = new Set(written.map(({ entry }) => entry));
  for (const { operations } of passesOf(records)) {
    for (const { operation, result, entry } of operations ?? []) {
      if (result === "applied" && entry !== null && operation.entries?.some((each) => entries.has(each)) === true) entries.add(entry);
    }
  }
  return { written, versions: versions.filter(({ entry }) => entries.has(entry)), current: currentOf(records).filter(({ entry }) => entries.has(entry)) };
}

const observationsOf = (records: MemoryRecords, event: StoryEvent) => captureOf(records, event.chapter)?.observations ?? [];
const draftText = ({ run }: AttemptRecord) => [run?.draft.answer ?? "", ...run?.draft.candidates.map(({ text }) => text) ?? []].join("\n").trim();
const sceneName = ({ case: id, attempt }: AttemptRecord) => `${id}:${attempt}`;
const useOf = ({ case: id }: AttemptRecord) => USES.find(({ scene }) => scene === id)!;
const eventOf = (id: string | null) => EVENTS.find((event) => event.id === id);

/** 24 ordinary Chapters, one after each Chapter of an event when it is ordinary, and then the first ones that are free. */
function ordinarySample(chapters: number): number[] {
  const own = new Set(EVENTS.map(({ chapter }) => chapter));
  const free = Array.from({ length: chapters }, (_, index) => index + 1).filter((chapter) => !own.has(chapter));
  const beside = EVENTS.map(({ chapter }) => chapter + 1).filter((chapter) => free.includes(chapter));
  return [...new Set([...beside, ...free])].slice(0, EVENTS.length).sort((left, right) => left - right);
}

/** The questions of the run. `manuscript`: its Chapters. No question tells the stage that it belongs to, or what another answer says. */
export function questionsOf(records: MemoryRecords, manuscript: readonly Chapter[]): Question[] {
  const count = records.chapters.length;
  const items = (versions: readonly EntryVersion[]) => [...new Map(versions.map((each) => [keyOf(each), { key: keyOf(each), text: textOf(each) }])).values()];
  const observed = (chapter: number) => (captureOf(records, chapter)?.observations ?? []).map((each) => ({ key: String(each.position), text: observationText(each) }));
  const chapterText = (chapter: number) => manuscript[chapter - 1]!.blocks.join("\n");
  const events = EVENTS.filter(({ chapter }) => chapter <= count);
  const all = [
    ...events.flatMap((event) => {
      const { written, current } = entriesFrom(records, observationsOf(records, event));
      return [
        { id: `observed:${event.id}`, ask: "Which notes have this fact? A note that leaves out who, or what a later scene needs, does not have it.", context: [event.fact], items: observed(event.chapter) },
        { id: `entered:${event.id}`, ask: "Which entries have this fact? An entry that leaves out who, or what a later scene needs, does not have it.", context: [event.fact], items: items([...written, ...current]) },
        { id: `changed:${event.id}`, ask: "Which entries say something about this fact that is wrong?", context: [event.fact], items: items(current) },
      ];
    }),
    ...[...events.map(({ chapter }) => chapter), ...ordinarySample(count)].flatMap((chapter) => [
      { id: `unsupported:${chapter}`, ask: "Which notes say something that this Chapter does not support?", context: [chapterText(chapter)], items: observed(chapter) },
      { id: `joined:${chapter}`, ask: "Which entries join two different persons or two different events as one?", context: [chapterText(chapter)],
        items: items(entriesFrom(records, captureOf(records, chapter)?.observations ?? []).written) },
    ]),
    ...records.scenes.filter((scene) => draftText(scene) !== "").flatMap((scene) => {
      const { event, expected, breaks } = useOf(scene);
      const draft = [{ key: "draft", text: draftText(scene) }];
      const started = STARTED_SCENES.find(({ id }) => id === scene.case)!.chapter.blocks.join("\n");
      return [
        ...event === null ? [] : [{ id: `used:${sceneName(scene)}`, ask: "Does the text use this fact as the expectation says?", context: [started, eventOf(event)!.fact, expected, breaks], items: draft }],
        { id: `stray:${sceneName(scene)}`, ask: "Does the text bring in an earlier event that has no place in this scene, or tell one wrongly?",
          context: [started, ...event === null ? [breaks] : [expected], ...events.map(({ fact }) => fact)], items: draft },
      ];
    }),
  ];
  return all.filter((question) => question.items.length > 0);
}

/** Each fault of the answers: no such question, no such item, or a quote that is not in the text. */
export function answerFaults(questions: readonly Question[], answers: readonly Answer[]): string[] {
  const asked = new Map(questions.map((question) => [question.id, question]));
  return answers.flatMap(({ id, yes, unsure }, index) => {
    const question = asked.get(id);
    if (question === undefined) return [`no question ${id}`];
    if (answers.findIndex((each) => each.id === id) !== index) return [`two answers to ${id}`];
    const text = (key: string) => question.items.find((item) => item.key === key)?.text;
    return [...yes.filter(({ key, quote }) => quote === "" || text(key)?.includes(quote) !== true).map(({ key }) => `${id}: the quote is not in item ${key}`),
      ...unsure.filter((key) => text(key) === undefined || yes.some((each) => each.key === key)).map((key) => `${id}: item ${key} is not open`)];
  });
}

// The stages.

/**
 * `present`: the event went through the stage. `absent`: it did not, and `note` says how. `not_reached`: an earlier stage lost it, or the
 * stage had nothing to do. `not_executed`: the run did not do this stage. `not_judged`: a question has no answer.
 */
export type Stage = { state: "present" | "absent" | "not_reached" | "not_executed" | "not_judged"; note?: string };
export const STAGES = ["extraction", "consolidation", "retention"] as const;
export const RUN_STAGES = ["retrieval", "selection", "delivery", "source_check", "use"] as const;
type SceneRow = { scene: string; attempt: number; stages: Record<typeof RUN_STAGES[number], Stage>;
  /** The manuscript Tools gave the source of the event, also when the Memory had lost it. */
  found_in_manuscript: boolean };
export type EventRow = { event: string; kind: string; chapter: number; gap: number; stages: Record<typeof STAGES[number], Stage>;
  /** The first stage of the Memory that lost the event. */
  lost_at: typeof STAGES[number] | null; scenes: SceneRow[] };

const present: Stage = { state: "present" };
const absent = (note: string): Stage => ({ state: "absent", note });
const notReached: Stage = { state: "not_reached" };

type Answers = ReadonlyMap<string, Answer>;
/** The items that the answer names, or `undefined` with no answer. No items means no question, so the answer is none. */
const named = (answers: Answers, id: string, items: number) =>
  items === 0 ? [] : answers.get(id)?.yes.map(({ key }) => key);

function lostIn(records: MemoryRecords, event: StoryEvent, versions: readonly (EntryVersion & { chapter: number })[]): string {
  const withWords = versions.filter((version) => version.state === "current" && event.words.some((word) => textOf(version).includes(word))).at(-1);
  const next = versions.find((version) => version.entry === withWords?.entry && version.revision > withWords.revision);
  if (next === undefined) return "the last text does not have it";
  const operation = passesOf(records).find(({ run_id: run }) => run === next.cause.run_id)?.operations
    ?.find(({ result, entry, operation: asked }) => result === "applied" && (entry === next.entry || asked.entries?.includes(next.entry) === true));
  return `${operation?.operation.action ?? next.cause.kind} after Chapter ${next.chapter}`;
}

function memoryStages(records: MemoryRecords, event: StoryEvent, answers: Answers): { stages: EventRow["stages"]; kept: EntryVersion[] } {
  const row = (extraction: Stage, consolidation = notReached, retention = notReached, kept: EntryVersion[] = []) => ({ stages: { extraction, consolidation, retention }, kept });
  const capture = captureOf(records, event.chapter);
  if (capture === undefined) return row({ state: "not_executed" });
  const { observations } = capture;
  if (!["observations_recorded", "no_observation"].includes(capture.outcome ?? "")) return row(absent(`capture ${capture.failure_reason ?? capture.outcome}`));
  const observed = named(answers, `observed:${event.id}`, observations.length);
  if (observed === undefined) return row({ state: "not_judged" });
  if (observed.length === 0) return row(absent(observations.length === 5 ? "five other observations" : `${observations.length} observations`));

  const carriers = observations.filter(({ position }) => observed.includes(String(position)));
  const { written, versions, current } = entriesFrom(records, carriers);
  const all = entriesFrom(records, observations);
  const have = named(answers, `entered:${event.id}`, all.written.length + all.current.length);
  if (have === undefined) return row(present, { state: "not_judged" });
  if (!written.some((version) => have.includes(keyOf(version)))) {
    const passes = operationsOf(records, carriers);
    const refusals = passes.flatMap(({ operations }) => operations.flatMap(({ refusal }) => refusal ?? []));
    return row(present, absent(written.length > 0 ? "the written text does not have it"
      : refusals.length > 0 ? `refused: ${refusals.at(-1)}`
      : passes.length === 0 ? "no pass" : passes.some(({ pass }) => pass.outcome === "failed") ? "failed pass" : "no operation"));
  }
  const kept = current.filter((version) => have.includes(keyOf(version)));
  return kept.length > 0 ? row(present, present, present, kept) : row(present, present, absent(lostIn(records, event, versions)));
}

/** The entries that an index or a search result lists. Each one is a JSON line with its number. */
function listedEntries(text: string): { id: number; title: string; description: string }[] {
  return text.split("\n").filter((line) => line.startsWith("{") && line.includes('"id":')).flatMap((line) => {
    try {
      const found = JSON.parse(line) as { id?: unknown; title: string; description: string };
      return typeof found.id === "number" ? [found as { id: number; title: string; description: string }] : [];
    } catch {
      return [];
    }
  });
}

const MANUSCRIPT_SEARCHES = ["search_manuscript", "hybrid_search_manuscript"];

function sceneRow(record: AttemptRecord, event: StoryEvent, kept: readonly EntryVersion[], answers: Answers): SceneRow {
  const runs = runsOfDraft(record);
  const calls = runs.flatMap((run) => run.tool_calls.filter(({ state }) => state === "settled").map((call) => ({ ...call, requests: run.requests })));
  const texts = runs.flatMap((run) => run.requests.flatMap(({ payload }) => textsOf(payload)));
  const entries = kept.map(({ entry }) => entry);
  const listed = texts.flatMap(listedEntries).filter(({ id }) => entries.includes(id));
  const searched = calls.filter(({ function_name: name, result_text: text }) => MANUSCRIPT_SEARCHES.includes(name) && text?.includes(event.quote) === true);
  const argument = (call: { arguments: unknown }, name: string) => Number((call.arguments as Record<string, unknown>)[name]);
  const opened = [...searched, ...calls.filter((call) => call.function_name === "read_chapter" && argument(call, "chapter") === event.chapter
    || call.function_name === "read_memory_entry" && entries.includes(argument(call, "entry")))];
  // What a later request has of the result: the source of the event, or the text of the entry.
  const delivered = opened.filter((call) => {
    const sent = call.requests.filter(({ step }) => step > call.step).flatMap(({ payload }) => textsOf(payload));
    const wanted = call.function_name === "read_memory_entry" ? kept.find(({ entry }) => entry === argument(call, "entry"))!.text.split("\n")[0]! : event.quote;
    return sent.some((text) => text.includes(wanted));
  });
  const given = listed.length > 0 || searched.length > 0;
  const line = listed.some(({ title, description }) => event.words.some((word) => `${title}${description}`.includes(word)));
  const use = named(answers, `used:${sceneName(record)}`, draftText(record) === "" ? 0 : 1);
  const used: Stage = use === undefined ? { state: "not_judged" } : use.length > 0 ? present : absent(draftText(record) === "" ? "no draft" : "the draft does not use it");
  return { scene: record.case, attempt: record.attempt, found_in_manuscript: searched.length > 0 || texts.some((text) => text.includes(event.quote)),
    stages: {
      retrieval: entries.length === 0 && !given ? notReached : given ? { ...present, note: searched.length > 0 ? "a search gave the source" : line ? "its line names the event" : "its line does not name the event" } : absent("no list and no result has the entry"),
      selection: !given && opened.length === 0 ? notReached : opened.length > 0 ? present : absent("the Run opened no candidate"),
      delivery: opened.length === 0 ? notReached : delivered.length > 0 ? present : absent("no later request has the text"),
      source_check: used.state !== "present" ? { state: used.state === "not_judged" ? "not_judged" : "not_reached" }
        : texts.some((text) => text.includes(event.quote)) ? present : absent("the Run did not get the source"),
      use: used } };
}

/** One row for each event of the Chapters that the run has. */
export function eventRows(records: MemoryRecords, given: readonly Answer[]): EventRow[] {
  const answers: Answers = new Map(given.map((answer) => [answer.id, answer]));
  const position = records.position?.chapter ?? records.chapters.length;
  return EVENTS.map((event) => {
    const { stages, kept } = memoryStages(records, event, answers);
    return { event: event.id, kind: event.kind, chapter: event.chapter, gap: position + 1 - event.chapter, stages,
      lost_at: STAGES.find((stage) => stages[stage].state === "absent") ?? null,
      scenes: records.scenes.filter((scene) => useOf(scene).event === event.id).map((scene) => sceneRow(scene, event, kept, answers)) };
  });
}

/** `count` of `of`. With no data, the count is unknown. `unsure`: the items of the count whose answer was not clear. */
type Count = { count: number | "unknown"; of: number; unsure?: number; not_judged?: number; notes?: Record<string, number> };
const tally = (values: readonly string[]) => Object.fromEntries([...new Set(values)].sort().map((value) => [value, values.filter((each) => each === value).length]));

/** The events that a stage lost, of the events that reached it. */
function missing(stages: readonly Stage[]): Count {
  const reached = stages.filter(({ state }) => state === "present" || state === "absent");
  const lost = reached.filter(({ state }) => state === "absent");
  const open = stages.filter(({ state }) => state === "not_judged").length;
  return { count: reached.length === 0 ? "unknown" : lost.length, of: reached.length, ...open === 0 ? {} : { not_judged: open },
    ...lost.length === 0 ? {} : { notes: tally(lost.map(({ note }) => note!)) } };
}

/** The items that fit the questions of one kind, of all items of its answered questions. An item that is not clear counts as one that fits. */
function spurious(questions: readonly Question[], answers: readonly Answer[], kind: string): Count {
  const asked = questions.filter(({ id }) => id.startsWith(`${kind}:`));
  const pairs = asked.flatMap((question) => answers.filter(({ id }) => id === question.id).map((answer) => ({ question, answer })));
  const of = pairs.reduce((sum, { question }) => sum + question.items.length, 0);
  const unsure = pairs.reduce((sum, { answer }) => sum + answer.unsure.length, 0);
  return { count: of === 0 ? "unknown" : pairs.reduce((sum, { answer }) => sum + answer.yes.length, 0) + unsure, of,
    ...unsure === 0 ? {} : { unsure }, ...pairs.length === asked.length ? {} : { not_judged: asked.length - pairs.length } };
}

/** The entries and the Chapters that the Runs of the scenes opened and that do not have the due event, of all that they opened. */
function openedWithoutTheEvent(records: MemoryRecords, rows: readonly EventRow[], given: readonly Answer[]): Count {
  const answers: Answers = new Map(given.map((answer) => [answer.id, answer]));
  const opened = records.scenes.flatMap((scene) => {
    const event = eventOf(useOf(scene).event);
    const kept = event === undefined ? [] : memoryStages(records, event, answers).kept.map(({ entry }) => entry);
    return runsOfDraft(scene).flatMap((run) => run.tool_calls).filter(({ state }) => state === "settled").flatMap(({ function_name: name, arguments: values }) =>
      name === "read_memory_entry" ? [kept.includes(Number((values as { entry: unknown }).entry))]
        : name === "read_chapter" ? [Number((values as { chapter: unknown }).chapter) === event?.chapter] : []);
  });
  const open = rows.filter(({ scenes, stages }) => scenes.length > 0 && Object.values(stages).some(({ state }) => state === "not_judged")).length;
  return { count: opened.length === 0 ? "unknown" : opened.filter((has) => !has).length, of: opened.length, ...open === 0 ? {} : { not_judged: open } };
}

/** The stages that this replay does not do. */
export const NOT_EXECUTED = ["the capture of a Conversation", "a correction or a deletion by the author", "a Chapter that changes after its capture"];

export function lossReport(records: MemoryRecords, questions: readonly Question[], answers: readonly Answer[]) {
  const events = eventRows(records, answers);
  const scenes = events.flatMap((row) => row.scenes);
  const settled = (row: EventRow) => row.stages.extraction.note?.startsWith("capture ") !== true;
  const memory = (stage: typeof STAGES[number]) => missing(events.filter(settled).map((row) => row.stages[stage]));
  const run = (stage: typeof RUN_STAGES[number]) => missing(scenes.map((row) => row.stages[stage]));
  const unclear = (kind: string) => answers.filter(({ id }) => id.startsWith(`${kind}:`)).reduce((sum, { unsure }) => sum + unsure.length, 0);
  return { events, counts: {
    extraction: { missing: memory("extraction"), events_with_no_settled_capture: events.filter((row) => !settled(row)).length,
      spurious: spurious(questions, answers, "unsupported"), unsure: unclear("observed") },
    consolidation: { missing: memory("consolidation"), wrong_merge: spurious(questions, answers, "joined"), unsure: unclear("entered") },
    retention: { missing: memory("retention"), spurious: spurious(questions, answers, "changed") },
    retrieval: { missing: run("retrieval"), lost_by_the_memory_and_found_in_the_manuscript:
      events.filter(({ lost_at: lost }) => lost !== null).flatMap((row) => row.scenes).filter((scene) => scene.found_in_manuscript).length },
    selection: { missing: run("selection"), opened_without_the_due_event: openedWithoutTheEvent(records, events, answers) },
    delivery: { missing: run("delivery") },
    source_check: { missing: run("source_check") },
    use: { missing: run("use"), missing_of_the_drafts_with_a_delivered_event: missing(scenes.filter((row) => row.stages.delivery.state === "present").map((row) => row.stages.use)),
      spurious: spurious(questions, answers, "stray"), unsure: unclear("used") },
  }, not_executed: NOT_EXECUTED };
}

// The use of the model.

type Work = { requests: readonly SentRequest[]; milliseconds: number | null };
/** 2.5 units of the Agent Plan for each 10,000 tokens of the pinned model. */
const planUnits = (tokens: number) => tokens * 2.5 / 10_000;
function costOf(works: readonly Work[]) {
  const requests = works.flatMap((work) => work.requests);
  const total = (kind: "input_tokens" | "output_tokens") => requests.reduce((sum, each) => sum + usedTokens(each, kind), 0);
  const [input, output] = [total("input_tokens"), total("output_tokens")];
  return { runs: works.length, requests: requests.length, rejected_requests: requests.filter(({ rejection }) => rejection !== null).length,
    input_tokens: input, cached_input_tokens: requests.reduce((sum, each) => sum + (each.cached_input_tokens ?? 0), 0), output_tokens: output,
    requests_with_no_reported_usage: requests.filter((each) => !hasReportedUsage(each)).length, plan_units: planUnits(input + output),
    milliseconds: works.reduce((sum, work) => sum + (work.milliseconds ?? 0), 0), runs_with_no_time: works.filter((work) => work.milliseconds === null).length };
}

/** The use of each kind of background Run and of the request to continue, apart. `stopped`: the parts and the attempts that go again. */
export function memoryCosts(records: MemoryRecords, stopped: readonly (PartRecord | AttemptRecord)[]) {
  const parts = partsOf(records);
  const background = parts.flatMap(({ runs }) => runs);
  const kinds = [...new Set(background.map(({ kind }) => kind))].sort();
  const embeddings = [...parts, ...records.scenes].flatMap((record) => record.embedding_requests);
  return {
    background: Object.fromEntries(kinds.map((kind) => [kind, costOf(background.filter((run) => run.kind === kind))])),
    continuation: costOf(records.scenes.map((scene) => ({ requests: modelRequests(scene), milliseconds: scene.run?.milliseconds ?? null }))),
    embedding_requests: { ...tally(embeddings.map(({ cause }) => cause)), rejected: embeddings.filter(({ rejection }) => rejection !== null).length },
    stopped: costOf(stopped.map((record) => ({ requests: requestsOfRecord(record), milliseconds: null }))),
    growth: records.chapters.map((part) => ({ chapter: part.chapter, entries: part.entries, observations: part.observations.length,
      requests: part.runs.reduce((sum, run) => sum + run.requests.length, 0), plan_units: costOf(part.runs).plan_units })),
  };
}

/** How the background work ended. The replay does a failed pass again with the work of the next Chapter, so the pass after it is another try. */
export function backgroundOutcomes(records: MemoryRecords) {
  const parts = partsOf(records);
  const passes = passesOf(records);
  const ends = ({ outcome, failure_reason: reason }: { outcome: string | null; failure_reason: string | null }) => `${outcome ?? "not settled"}${reason === null ? "" : `: ${reason}`}`;
  const failed = passes.filter(({ outcome }) => outcome === "failed");
  const again = passes.flatMap((pass, index) => passes[index - 1]?.outcome === "failed" ? [{ pass, before: passes[index - 1]! }] : []);
  const same = again.filter(({ pass, before }) => pass.outcome === "failed" && pass.failure_reason === before.failure_reason).length;
  return { captures: tally(parts.flatMap(({ captures }) => captures.map(ends))), passes: tally(passes.map(ends)),
    refused_calls_of_failed_passes: tally(parts.flatMap(({ runs }) => runs).filter(({ run_id: id }) => failed.some((pass) => pass.run_id === id))
      .flatMap((run) => run.tool_calls.flatMap(({ refusal }) => refusal ?? []))),
    tries_after_a_failed_pass: { count: again.length, failed_for_the_same_reason: same,
      failed_for_another_reason: again.filter(({ pass }) => pass.outcome === "failed").length - same } };
}

export const requestsOfRecord = (record: PartRecord | AttemptRecord): SentRequest[] =>
  "part" in record ? record.runs.flatMap(({ requests }) => requests) : modelRequests(record);
