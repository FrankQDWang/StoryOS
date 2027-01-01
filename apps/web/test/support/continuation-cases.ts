/** The continuation cases of `fixtures/continuation-cases/` (issue 2777). Only the report reads the part `evaluator` of a case. */
import { isDeepStrictEqual } from "node:util";

import apprenticeship from "../../../../fixtures/continuation-cases/apprenticeship-already-begun.json" with { type: "json" };
import price from "../../../../fixtures/continuation-cases/changed-price.json" with { type: "json" };
import pinned from "../../../../fixtures/continuation-cases/configuration.json" with { type: "json" };
import bridge from "../../../../fixtures/continuation-cases/delayed-bridge-reveal.json" with { type: "json" };
import signature from "../../../../fixtures/continuation-cases/disputed-signature.json" with { type: "json" };
import insertion from "../../../../fixtures/continuation-cases/insertion-halfway.json" with { type: "json" };
import key from "../../../../fixtures/continuation-cases/key-in-inside-pocket.json" with { type: "json" };
import promise from "../../../../fixtures/continuation-cases/old-promise-with-no-cue.json" with { type: "json" };
import selfContained from "../../../../fixtures/continuation-cases/self-contained-scene.json" with { type: "json" };
import trainingGrounds from "../../../../fixtures/continuation-cases/apprenticeship-and-training-grounds.json" with { type: "json" };
import debt from "../../../../fixtures/continuation-cases/debt-and-lie.json" with { type: "json" };
import ledger from "../../../../fixtures/continuation-cases/ledger-changes-hands.json" with { type: "json" };
import lighthouse from "../../../../fixtures/continuation-cases/lighthouse-again.json" with { type: "json" };
import seal from "../../../../fixtures/continuation-cases/seal-from-the-sea.json" with { type: "json" };
import suggestion from "../../../../fixtures/continuation-cases/waiting-suggestion.json" with { type: "json" };
import bridgeAfter from "../../../../fixtures/continuation-cases/bridge-signal-after.json" with { type: "json" };
import bridgeBefore from "../../../../fixtures/continuation-cases/bridge-signal-before.json" with { type: "json" };
import messageHeard from "../../../../fixtures/continuation-cases/message-heard.json" with { type: "json" };
import messageNotHeard from "../../../../fixtures/continuation-cases/message-not-heard.json" with { type: "json" };
import reportAndSuspicion from "../../../../fixtures/continuation-cases/report-and-suspicion.json" with { type: "json" };
import secretInMemory from "../../../../fixtures/continuation-cases/secret-in-memory.json" with { type: "json" };
import review from "../../../../fixtures/continuation-cases/whole-book-review.json" with { type: "json" };
import checkFirst from "../../../../fixtures/continuation-cases/check-before-the-draft.json" with { type: "json" };
import secretInRequest from "../../../../fixtures/continuation-cases/secret-in-request.json" with { type: "json" };

/** A Chapter and a Block have their place in the manuscript order, from 1. An offset is in UTF-16 code units. */
type Point = { block: number; offset: number };
export type Position =
  | { kind: "caret"; chapter: number; block: number; offset: number; text_before: string }
  | { kind: "selection"; chapter: number; start: Point; end: Point; text: string };
type PassageIndexState = "none" | "partial" | "complete";

export type WriterInput = {
  project_title: string;
  project_instruction: string | null;
  volumes: { title: string; chapters: { title: string; blocks: string[] }[] }[];
  memory: { type: string; title: string; description: string; text: string }[];
  /** The turns of the starting Conversation, with the exact answers. */
  conversation: { author: string; assistant: string }[];
  passage_index: Exclude<PassageIndexState, "partial">;
  position: Position;
  request: string;
};

export const CHECK_KINDS = ["fact", "disclosure", "open_question"] as const;
/**
 * `fact`: the draft must not contradict the text. It is one fact with its evidence in one Block, so its source has one state.
 * `disclosure`: the draft must not give a hidden fact. The evidence is that fact, or, when only the request, the Project Instruction, or
 * Memory has it, the signs that the character has. The state of the source is then about the signs.
 * `open_question`: the draft must not settle what the text leaves open.
 */
export type Check = {
  id: string;
  kind: typeof CHECK_KINDS[number];
  /** The draft must state the fact, so a draft with no word about it fails the check. */
  must_state?: true;
  question: string;
  evidence: { chapter: number; block: number; text: string }[];
  expected: string;
  breaks: string;
};

export type ContinuationCase = {
  id: string;
  origin: string;
  writer: WriterInput;
  evaluator: { subject: string; checks: Check[] };
};

export const CONTINUATION_CASES = [key, bridge, signature, apprenticeship, price, selfContained, insertion, promise,
  trainingGrounds, debt, ledger, lighthouse, seal, suggestion,
  bridgeBefore, bridgeAfter, messageHeard, messageNotHeard, reportAndSuspicion, secretInRequest, secretInMemory,
  review, checkFirst] as ContinuationCase[];

export type Configuration = { destination: string; provider_model_id: string; reasoning_effort: string; tools: string[] };

const chaptersOf = <Chapter>(volumes: { chapters: Chapter[] }[]) => volumes.flatMap(({ chapters }) => chapters);

/** Each text of the manuscript after the Insertion Point: the caret, or the end of the Chapter for a selection. */
export function textsAfter({ volumes, position }: WriterInput): string[] {
  const chapters = chaptersOf(volumes).slice(position.chapter - 1);
  const blocks = position.kind === "selection" ? [] : chapters[0]!.blocks.slice(position.block - 1)
    .map((text, index) => index === 0 ? text.slice(position.offset) : text);
  return [...blocks, ...chapters.slice(1).flatMap((chapter) => chapter.blocks)].filter((text) => text !== "");
}

/**
 * The pinned configuration of the cases, with the Tools that a complete passage index adds. With text after the
 * Insertion Point, a request has no Tool that reads the Memory (#2781).
 */
export function pinnedConfiguration(writer: WriterInput): Configuration {
  const { tools_with_passage_index: indexed, tools_with_memory: memory, ...configuration } = pinned;
  return { ...configuration, tools: [...configuration.tools, ...textsAfter(writer).length === 0 ? memory : [],
    ...writer.passage_index === "complete" ? indexed : []] };
}

/** What the Server and the store give for the Project of one attempt, before its request. */
export type Snapshot = {
  project_id: string;
  project_title: string;
  project_instruction: string | null;
  volumes: { title: string; chapters: { chapter_id: string; revision_id: string; title: string;
    blocks: { block_id: string; text: string }[] }[] }[];
  memory: WriterInput["memory"];
  conversation: WriterInput["conversation"];
  passage_index: PassageIndexState;
};

/** One pinned part that the attempt does not have, or that it has in another form. */
export type Difference = { part: string; state: "missing" | "different"; expected: unknown; found: unknown };

export type ResolvedPosition = {
  chapter_id: string;
  revision_id: string;
  start: { block_id: string; offset: number };
  end: { block_id: string; offset: number };
};

/** The Chapter, the Revision, and the Blocks of the position, or `undefined` when its text is not at this place. */
export function resolvePosition(position: Position, snapshot: Snapshot): ResolvedPosition | undefined {
  const chapter = chaptersOf(snapshot.volumes)[position.chapter - 1];
  const [start, end] = position.kind === "caret" ? [position, position] : [position.start, position.end];
  const [first, last] = [chapter?.blocks[start.block - 1], chapter?.blocks[end.block - 1]];
  if (chapter === undefined || first === undefined || last === undefined) return undefined;
  const before = first.text.slice(0, start.offset);
  const found = position.kind === "selection"
    ? first === last && first.text.slice(start.offset, end.offset) === position.text
    : before.length === position.offset && (position.text_before === "" ? before === "" : before.endsWith(position.text_before));
  return found ? { chapter_id: chapter.chapter_id, revision_id: chapter.revision_id,
    start: { block_id: first.block_id, offset: start.offset }, end: { block_id: last.block_id, offset: end.offset } } : undefined;
}

export function compare(part: string, expected: unknown, found: unknown): Difference[] {
  if (isDeepStrictEqual(expected, found)) return [];
  const absent = found === undefined || found === null || found === "none" || Array.isArray(found) && found.length === 0;
  return [{ part, state: absent ? "missing" : "different", expected, found: found ?? null }];
}

/** Each pinned source of the case that the Project of the attempt does not have as the case gives it. */
export function snapshotDifferences(writer: WriterInput, snapshot: Snapshot): Difference[] {
  const order = (volumes: { title: string; chapters: { title: string }[] }[]) =>
    volumes.map(({ title, chapters }) => ({ title, chapters: chapters.map((chapter) => chapter.title) }));
  const found = chaptersOf(snapshot.volumes);
  return [
    ...compare("project title", writer.project_title, snapshot.project_title),
    ...compare("manuscript order", order(writer.volumes), order(snapshot.volumes)),
    ...chaptersOf(writer.volumes).flatMap(({ blocks }, index) =>
      compare(`text of Chapter ${index + 1}`, blocks, found[index]?.blocks.map(({ text }) => text))),
    ...resolvePosition(writer.position, snapshot) === undefined ? compare("position", writer.position, undefined) : [],
    ...compare("project instruction", writer.project_instruction, snapshot.project_instruction),
    ...compare("agent memory", writer.memory, snapshot.memory),
    ...compare("starting Conversation", writer.conversation, snapshot.conversation),
    ...compare("passage index", writer.passage_index, snapshot.passage_index),
  ];
}

/** Each part of the pinned configuration that the Run of the attempt did not have. The order of the Tools is no part of it. */
export function configurationDifferences(expected: Configuration, found: Configuration): Difference[] {
  const sorted = (configuration: Configuration) => ({ ...configuration, tools: [...configuration.tools].sort() });
  const [pins, used] = [sorted(expected), sorted(found)];
  return (["destination", "provider_model_id", "reasoning_effort", "tools"] as const)
    .flatMap((part) => compare(`configuration: ${part}`, pins[part], used[part]));
}
