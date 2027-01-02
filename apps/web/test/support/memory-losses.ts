/**
 * Where the events of the Memory replay go (issue 2810): one row for each event, and the counts of each stage. Code reads the facts of
 * the records. A person or an agent that did not write the manuscript answers the questions about the meaning of a text.
 */
import labels from "../../../../fixtures/continuation-cases/memory-losses/events.json" with { type: "json" };
import { type AttemptRecord, type SentRequest, type ToolCall, hasReportedUsage, modelRequests, runsOfDraft, usedTokens } from "./continuation-record.ts";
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
const LABEL_TEXTS = [...EVENTS.map(({ fact }) => fact), ...USES.flatMap(({ expected, breaks }) => [expected, breaks])];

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

/** The passes that had one of these observations, each with its operations that name one of them or that name no observation. */
function passesWith(records: MemoryRecords, observations: readonly Observation[]) {
  const wanted = new Set(observations.map((each) => `${each.capture_id}.${each.position}`));
  return passesOf(records).flatMap((pass) => {
    const numbers = pass.observations.flatMap(([capture, position], index) => wanted.has(`${capture}.${position}`) ? [index + 1] : []);
    if (numbers.length === 0) return [];
    const operations = (pass.operations ?? []).filter(({ operation: { observations: named } }) => named.length === 0 || named.some((number) => numbers.includes(number)));
    return [{ pass, operations }];
  });
}

/** The versions that these passes wrote. An operation can have a fact of an observation that it does not name. */
function writtenBy(records: MemoryRecords, passes: ReturnType<typeof passesWith>) {
  const runs = passes.map(({ pass }) => pass.run_id);
  return versionsOf(records).filter(({ state, cause }) => state === "current" && cause.run_id !== undefined && runs.includes(cause.run_id));
}

/** These entries, and each entry that a later merge made from one of them. */
function withMerges(records: MemoryRecords, from: readonly number[]): Set<number> {
  const entries = new Set(from);
  for (const { operation, result, entry } of passesOf(records).flatMap(({ operations }) => operations ?? [])) {
    if (result === "applied" && entry !== null && operation.entries?.some((each) => entries.has(each)) === true) entries.add(entry);
  }
  return entries;
}

const observationsOf = (records: MemoryRecords, event: StoryEvent) => captureOf(records, event.chapter)?.observations ?? [];
const draftText = ({ run }: AttemptRecord) => [run?.draft.answer ?? "", ...run?.draft.candidates.map(({ text }) => text) ?? []].join("\n").trim();
const sceneName = ({ case: id, attempt }: AttemptRecord) => `${id}:${attempt}`;
const useOf = ({ case: id }: AttemptRecord) => USES.find(({ scene }) => scene === id)!;
const eventOf = (id: string | null) => EVENTS.find((event) => event.id === id);

type Answers = ReadonlyMap<string, Answer>;
const byId = (answers: readonly Answer[]): Answers => new Map(answers.map((answer) => [answer.id, answer]));
/** The items that the answer names, or `undefined` with no answer. No items means no question, so the answer is none. */
const named = (answers: Answers, id: string, items: number) =>
  items === 0 ? [] : answers.get(id)?.yes.map(({ key }) => key);

/** The way of one event through the Memory, from the answers that there are now. Each list of versions is the items of one question. */
function wayOf(records: MemoryRecords, event: StoryEvent, answers: Answers) {
  const observations = observationsOf(records, event);
  const observed = named(answers, `observed:${event.id}`, observations.length);
  const passes = passesWith(records, observations.filter(({ position }) => observed?.includes(String(position))));
  const written = writtenBy(records, passes);
  const entries = withMerges(records, written.map(({ entry }) => entry));
  const current = currentOf(records).filter(({ entry }) => entries.has(entry));
  const has = named(answers, `entered:${event.id}`, written.length + current.length);
  const withFact = (versions: typeof written) => versions.filter((version) => has?.includes(keyOf(version)) === true);
  const [entered, kept] = [withFact(written), withFact(current)];
  const asked = new Set([...written, ...current].map(keyOf));
  const versions = versionsOf(records).filter(({ entry }) => entries.has(entry));
  // Only an event that an entry had and that no entry has now needs the texts between the two.
  const between = entered.length === 0 || kept.length > 0 ? [] : versions.filter((version) => version.state === "current" && !asked.has(keyOf(version)));
  const origin = withMerges(records, [...entered.map(({ entry }) => entry), ...passes.flatMap(({ operations }) =>
    operations.flatMap(({ operation, entry }) => entry !== null && operation.observations.length > 0 ? [entry] : []))]);
  return { observations, observed, passes, written, current, judged: has !== undefined, entered, kept, versions, between,
    between_with_fact: named(answers, `versions:${event.id}`, between.length),
    /** The current entries that come from the event, also when they have it wrong. */
    from_event: has === undefined ? [] : current.filter(({ entry }) => origin.has(entry)) };
}

/** 24 ordinary Chapters, one after each Chapter of an event when it is ordinary, and then the first ones that are free. */
function ordinarySample(chapters: number): number[] {
  const own = new Set(EVENTS.map(({ chapter }) => chapter));
  const free = Array.from({ length: chapters }, (_, index) => index + 1).filter((chapter) => !own.has(chapter));
  const beside = EVENTS.map(({ chapter }) => chapter + 1).filter((chapter) => free.includes(chapter));
  return [...new Set([...beside, ...free])].slice(0, EVENTS.length).sort((left, right) => left - right);
}

/**
 * The questions of the run. `manuscript`: its Chapters. An id names the stage and the event, and no question tells what another answer
 * says. A question about the entries of an event comes only when `given` has the answers that find them.
 */
export function questionsOf(records: MemoryRecords, manuscript: readonly Chapter[], given: readonly Answer[]): Question[] {
  const answers = byId(given);
  const count = records.chapters.length;
  const items = (versions: readonly EntryVersion[]) => [...new Map(versions.map((each) => [keyOf(each), { key: keyOf(each), text: textOf(each) }])).values()];
  const observed = (chapter: number) => (captureOf(records, chapter)?.observations ?? []).map((each) => ({ key: String(each.position), text: observationText(each) }));
  const chapterText = (chapter: number) => manuscript[chapter - 1]!.blocks.join("\n");
  const events = EVENTS.filter(({ chapter }) => chapter <= count);
  const all = [
    ...events.flatMap((event) => {
      const way = wayOf(records, event, answers);
      const entries = "Which entries have this fact? An entry that leaves out who, or what a later scene needs, does not have it.";
      return [
        { id: `observed:${event.id}`, ask: "Which notes have this fact? A note that leaves out who, or what a later scene needs, does not have it.", context: [event.fact], items: observed(event.chapter) },
        { id: `entered:${event.id}`, ask: entries, context: [event.fact], items: items([...way.written, ...way.current]) },
        { id: `versions:${event.id}`, ask: entries, context: [event.fact], items: items(way.between) },
        { id: `changed:${event.id}`, ask: "Which entries say something about this fact that is wrong?", context: [event.fact], items: items(way.from_event) },
      ];
    }),
    ...[...events.map(({ chapter }) => chapter), ...ordinarySample(count)].flatMap((chapter) => [
      { id: `unsupported:${chapter}`, ask: "Which notes say something that this Chapter does not support?", context: [chapterText(chapter)], items: observed(chapter) },
      { id: `joined:${chapter}`, ask: "Which entries join two different persons or two different events as one?", context: [chapterText(chapter)],
        items: items(writtenBy(records, passesWith(records, captureOf(records, chapter)?.observations ?? []))) },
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

/** Each fault of the answers: no such question, no such item, an item two times, or a quote that is not in the text. */
export function answerFaults(questions: readonly Question[], answers: readonly Answer[]): string[] {
  const asked = new Map(questions.map((question) => [question.id, question]));
  return answers.flatMap(({ id, yes, unsure }, index) => {
    const question = asked.get(id);
    if (question === undefined) return [`no question ${id}`];
    if (answers.findIndex((each) => each.id === id) !== index) return [`two answers to ${id}`];
    const text = (key: string) => question.items.find((item) => item.key === key)?.text;
    const twice = (keys: string[]) => keys.filter((key, place) => keys.indexOf(key) !== place).map((key) => `${id}: item ${key} comes two times`);
    return [...twice(yes.map(({ key }) => key)), ...twice(unsure), ...yes.filter(({ key, quote }) => quote === "" || text(key)?.includes(quote) !== true).map(({ key }) => `${id}: the quote is not in item ${key}`),
      ...unsure.filter((key) => text(key) === undefined || yes.some((each) => each.key === key)).map((key) => `${id}: item ${key} is not open`)];
  });
}

// The stages.

/**
 * `present`: the event went through the stage. `absent`: it did not, and `note` says how. `not_reached`: an earlier stage lost it, or the
 * stage had nothing to do. `not_executed`: the run did not do this stage. `not_judged`: a question has no answer.
 */
export type Stage = { state: "present" | "absent" | "not_reached" | "not_executed" | "not_judged"; note?: string };
const STAGES = ["extraction", "consolidation", "retention"] as const;
const RUN_STAGES = ["retrieval", "selection", "delivery", "source_check", "use"] as const;
type SceneRow = { scene: string; attempt: number; stages: Record<typeof RUN_STAGES[number], Stage>;
  /** The texts with the event that the Run opened, and how many of them a later request has. */
  opened: number; delivered: number;
  /**
   * A request before the draft has the source of the event from a manuscript Tool, also when the Memory had lost it. A source that only
   * a Subrun of the Run read counts here and in `source_check`.
   */
  found_in_manuscript: boolean };
type EventRow = { event: string; kind: string; chapter: number; gap: number; stages: Record<typeof STAGES[number], Stage>;
  /** The first stage of the Memory that lost the event. */
  lost_at: typeof STAGES[number] | null; scenes: SceneRow[] };

const present: Stage = { state: "present" };
const absent = (note: string): Stage => ({ state: "absent", note });
const notReached: Stage = { state: "not_reached" };
const notJudged: Stage = { state: "not_judged" };

/** The operation that took the event out of the last entry that had it, with the Chapter after which it came. */
function lostIn(records: MemoryRecords, { versions, entered, between_with_fact: between }: ReturnType<typeof wayOf>): string {
  if (between === undefined) return "no answer says where";
  const withFact = new Set([...entered.map(keyOf), ...between]);
  const ends = [...new Set(versions.map(({ entry }) => entry))].flatMap((entry) => {
    const own = versions.filter((version) => version.entry === entry);
    const last = own.filter((version) => version.state === "current" && withFact.has(keyOf(version))).at(-1);
    return last === undefined ? [] : own.filter(({ revision }) => revision > last.revision).slice(0, 1);
  });
  // An entry that had the event is not in `kept`, so it has a later version.
  const end = ends.sort((left, right) => right.revision - left.revision)[0]!;
  const operation = passesOf(records).find(({ run_id: run }) => run === end.cause.run_id)?.operations
    ?.find(({ result, entry, operation: asked }) => result === "applied" && (entry === end.entry || asked.entries?.includes(end.entry) === true));
  return `${operation?.operation.action ?? end.cause.kind} after Chapter ${end.chapter}`;
}

function memoryStages(records: MemoryRecords, event: StoryEvent, answers: Answers): { stages: EventRow["stages"]; kept: EntryVersion[] } {
  const row = (extraction: Stage, consolidation = notReached, retention = notReached, kept: EntryVersion[] = []) => ({ stages: { extraction, consolidation, retention }, kept });
  const capture = captureOf(records, event.chapter);
  if (capture === undefined) return row({ state: "not_executed" });
  if (!["observations_recorded", "no_observation"].includes(capture.outcome ?? "")) return row(absent(`capture ${capture.failure_reason ?? capture.outcome}`));
  const way = wayOf(records, event, answers);
  if (way.observed === undefined) return row(notJudged);
  const count = way.observations.length;
  if (way.observed.length === 0) return row(absent(count === 5 ? "five other observations" : `${count} observations`));
  if (!way.judged) return row(present, notJudged);
  if (way.entered.length === 0) {
    // The last pass with the observation decides, because a pass that failed goes again.
    const last = way.passes.at(-1);
    const refusal = last?.operations.flatMap((operation) => operation.refusal ?? []).at(-1);
    return row(present, absent(last === undefined ? "no pass" : last.pass.outcome === "failed" ? "failed pass"
      : refusal !== undefined ? `refused: ${refusal}` : last.operations.some(({ result }) => result === "applied") ? "the written text does not have it" : "no operation"));
  }
  return way.kept.length > 0 ? row(present, present, present, way.kept) : row(present, present, absent(lostIn(records, way)));
}

// The Run of a scene.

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

/** A Tool result in a request has these marks in this form (`escape` of `tool_result.rs`). */
const escaped = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const lineOf = (text: string) => text.split("\n").find((line) => line.trim() !== "") ?? text;
type RunCall = ToolCall & { requests: SentRequest[] };
/** A request after the call, up to the step `last`, has this line of its result. */
function arrived(call: RunCall, line: string, last = Infinity): boolean {
  const start = escaped(lineOf(call.result_text ?? "").slice(0, 20));
  return call.requests.filter(({ step }) => step > call.step && step <= last).flatMap(({ payload }) => textsOf(payload))
    .some((text) => text.includes(start) && text.includes(escaped(line)));
}

const settledCalls = (record: AttemptRecord): RunCall[] =>
  runsOfDraft(record).flatMap((run) => run.tool_calls.filter(({ state }) => state === "settled").map((call) => ({ ...call, requests: run.requests })));
const argument = (call: ToolCall, name: string) => Number((call.arguments as Record<string, unknown>)[name]);
const MANUSCRIPT_TOOLS = ["read_chapter", "search_manuscript", "hybrid_search_manuscript"];
const givesSource = (call: ToolCall, event: StoryEvent) => MANUSCRIPT_TOOLS.includes(call.function_name) && call.result_text?.includes(event.quote) === true;
/** The entry with the event that the call read. */
const readEntry = (call: ToolCall, kept: readonly EntryVersion[]) =>
  call.function_name === "read_memory_entry" ? kept.find(({ entry }) => entry === argument(call, "entry")) : undefined;

function sceneRow(record: AttemptRecord, event: StoryEvent, { stages: memory, kept }: ReturnType<typeof memoryStages>, answers: Answers): SceneRow {
  const calls = settledCalls(record);
  const sources = calls.filter((call) => givesSource(call, event));
  const searched = sources.some(({ function_name: name }) => name !== "read_chapter");
  const lists = [...runsOfDraft(record).flatMap(({ requests }) => requests.flatMap(({ payload }) => textsOf(payload))),
    ...calls.flatMap(({ function_name: name, result_text: text }) => name === "search_memory" && text !== null ? [text] : [])];
  const listed = lists.flatMap(listedEntries).filter(({ id }) => kept.some(({ entry }) => entry === id));
  // Each text that the Run opened, if a later request has it. The source is one text, and each entry is one.
  const texts = new Map<string, boolean>();
  const add = (key: string, has: boolean) => texts.set(key, has || texts.get(key) === true);
  for (const call of sources) add("source", arrived(call, event.quote));
  for (const call of calls) {
    const entry = readEntry(call, kept);
    if (entry !== undefined) add(`entry ${entry.entry}`, arrived(call, lineOf(entry.text)));
  }
  const [opened, delivered] = [texts.size, [...texts.values()].filter(Boolean).length];

  const isOpen = Object.values(memory).some(({ state }) => state === "not_judged");
  const names = listed.some(({ title, description }) => event.words.some((word) => `${title}${description}`.includes(word)));
  const retrieval: Stage = isOpen ? notJudged : kept.length === 0 ? notReached
    : listed.length === 0 && !searched ? absent("no list and no result has the entry")
    : { ...present, note: searched ? "a search gave the source" : names ? "its line names the event" : "its line does not name the event" };
  const otherBlocks = calls.some((call) => call.function_name === "read_chapter" && argument(call, "chapter") === event.chapter);
  const selection: Stage = opened > 0 ? present : isOpen ? notJudged : listed.length === 0 ? notReached
    : absent(otherBlocks ? "the Run read other Blocks of the Chapter" : "the Run opened no candidate");
  const delivery: Stage = opened === 0 ? notReached : delivered > 0 ? present : absent("no later request has the text");
  const answer = named(answers, `used:${sceneName(record)}`, 1);
  const use: Stage = draftText(record) === "" ? { ...notReached, note: "no draft" } : answer === undefined ? notJudged
    : answer.length > 0 ? present : absent("the draft does not use it");
  // A request after the last suggestion gives the draft nothing.
  const draftStep = record.run?.requests.filter(({ suggested }) => suggested).at(-1)?.step;
  const checked = sources.some((call) => arrived(call, event.quote, call.requests === record.run?.requests ? draftStep : undefined));
  const source_check: Stage = use.state === "not_judged" ? notJudged : use.state !== "present" ? notReached
    : checked ? present : absent("the Run did not get the source");
  return { scene: record.case, attempt: record.attempt, opened, delivered, found_in_manuscript: checked,
    stages: { retrieval, selection, delivery, source_check, use } };
}

/** One row for each event of the Chapters that the run has. */
function eventRows(records: MemoryRecords, answers: Answers): EventRow[] {
  const position = records.position?.chapter ?? records.chapters.length;
  return EVENTS.map((event) => {
    const memory = memoryStages(records, event, answers);
    const { stages } = memory;
    return { event: event.id, kind: event.kind, chapter: event.chapter, gap: position - event.chapter, stages,
      lost_at: STAGES.find((stage) => stages[stage].state === "absent") ?? null,
      scenes: records.scenes.filter((scene) => useOf(scene).event === event.id).map((scene) => sceneRow(scene, event, memory, answers)) };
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
function openedWithoutTheEvent(records: MemoryRecords, answers: Answers): Count {
  const opened = records.scenes.flatMap((scene) => {
    const event = eventOf(useOf(scene).event);
    const memory = event === undefined ? undefined : memoryStages(records, event, answers);
    const open = memory !== undefined && Object.values(memory.stages).some(({ state }) => state === "not_judged");
    return settledCalls(scene).filter(({ function_name: name }) => name === "read_memory_entry" || name === "read_chapter").map((call) =>
      open ? "not judged" : event !== undefined && (givesSource(call, event) || readEntry(call, memory!.kept) !== undefined) ? "with" : "without");
  });
  const count = (kind: string) => opened.filter((each) => each === kind).length;
  const of = count("with") + count("without");
  return { count: of === 0 ? "unknown" : count("without"), of, ...count("not judged") === 0 ? {} : { not_judged: count("not judged") } };
}

/** The stages that this replay does not do. */
const NOT_EXECUTED = ["the capture of a Conversation", "a correction or a deletion by the author", "a Chapter that changes after its capture"];

export function lossReport(records: MemoryRecords, questions: readonly Question[], answers: readonly Answer[]) {
  const events = eventRows(records, byId(answers));
  const scenes = events.flatMap((row) => row.scenes);
  const settled = (row: EventRow) => row.stages.extraction.note?.startsWith("capture ") !== true;
  const memory = (stage: typeof STAGES[number]) => missing(events.filter(settled).map((row) => row.stages[stage]));
  const run = (stage: typeof RUN_STAGES[number]) => missing(scenes.map((row) => row.stages[stage]));
  const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
  const opened = sum(scenes.map((row) => row.opened));
  const lost = events.filter(({ lost_at: stage }) => stage !== null).flatMap((row) => row.scenes);
  const unclear = (kind: string) => answers.filter(({ id }) => id.startsWith(`${kind}:`)).reduce((sum, { unsure }) => sum + unsure.length, 0);
  return { events, counts: {
    extraction: { missing: memory("extraction"), events_with_no_settled_capture: events.filter((row) => !settled(row)).length,
      spurious: spurious(questions, answers, "unsupported"), unsure: unclear("observed") },
    consolidation: { missing: memory("consolidation"), wrong_merge: spurious(questions, answers, "joined"), unsure: unclear("entered") + unclear("versions") },
    retention: { missing: memory("retention"), spurious: spurious(questions, answers, "changed") },
    retrieval: { missing: run("retrieval"), lost_by_the_memory_and_found_in_the_manuscript:
      { count: lost.length === 0 ? "unknown" as const : lost.filter((scene) => scene.found_in_manuscript).length, of: lost.length } },
    selection: { missing: run("selection"), opened_without_the_due_event: openedWithoutTheEvent(records, byId(answers)) },
    delivery: { missing: { count: opened === 0 ? "unknown" as const : opened - sum(scenes.map((row) => row.delivered)), of: opened } },
    source_check: { missing: run("source_check") },
    use: { missing: run("use"), attempts_with_no_draft: records.scenes.filter((scene) => draftText(scene) === "").length,
      missing_of_the_drafts_with_a_delivered_event: missing(scenes.filter((row) => row.stages.delivery.state === "present").map((row) => row.stages.use)),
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
  const attempts = (scenes: readonly AttemptRecord[]) => costOf(scenes.map((scene) => ({ requests: modelRequests(scene), milliseconds: scene.run?.milliseconds ?? null })));
  return {
    background: Object.fromEntries(kinds.map((kind) => [kind, costOf(background.filter((run) => run.kind === kind))])),
    continuation: attempts(records.scenes),
    embedding_requests: { ...tally(embeddings.map(({ cause }) => cause)), rejected: embeddings.filter(({ rejection }) => rejection !== null).length },
    stopped: { background: costOf(stopped.flatMap((record) => "part" in record ? record.runs : [])),
      continuation: attempts(stopped.filter((record): record is AttemptRecord => !("part" in record))) },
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
    runs_with_no_request: tally(parts.flatMap(({ runs }) => runs).filter(({ requests }) => requests.length === 0).map(({ kind, status, refusal }) => `${kind}: ${refusal ?? status}`)),
    refused_calls_of_failed_passes: tally(parts.flatMap(({ runs }) => runs).filter(({ run_id: id }) => failed.some((pass) => pass.run_id === id))
      .flatMap((run) => run.tool_calls.flatMap(({ refusal }) => refusal ?? []))),
    tries_after_a_failed_pass: { count: again.length, failed_for_the_same_reason: same,
      failed_for_another_reason: again.filter(({ pass }) => pass.outcome === "failed").length - same } };
}

export const requestsOfRecord = (record: PartRecord | AttemptRecord): SentRequest[] =>
  "part" in record ? record.runs.flatMap(({ requests }) => requests) : modelRequests(record);
