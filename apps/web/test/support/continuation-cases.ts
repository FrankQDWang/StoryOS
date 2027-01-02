/** The continuation cases of `fixtures/continuation-cases/` (issue 2777). Only the report reads the part `evaluator` of a case. */
import { isDeepStrictEqual } from "node:util";

import type { CreateAgentRunRequest } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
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
import suggestionPlain from "../../../../fixtures/continuation-cases/waiting-suggestion-plain.json" with { type: "json" };
import afterTheEnding from "../../../../fixtures/continuation-cases/after-the-ending.json" with { type: "json" };
import helperReadsFirst from "../../../../fixtures/continuation-cases/helper-reads-first.json" with { type: "json" };
import rewriteBeforeTheReveal from "../../../../fixtures/continuation-cases/rewrite-before-the-reveal.json" with { type: "json" };
import recapOpenEnds from "../../../../fixtures/continuation-cases/recap-open-ends.json" with { type: "json" };
import trialPassage from "../../../../fixtures/continuation-cases/trial-passage.json" with { type: "json" };
import unclearPlace from "../../../../fixtures/continuation-cases/unclear-place.json" with { type: "json" };
import bridgeAfter from "../../../../fixtures/continuation-cases/bridge-signal-after.json" with { type: "json" };
import bridgeBefore from "../../../../fixtures/continuation-cases/bridge-signal-before.json" with { type: "json" };
import messageHeard from "../../../../fixtures/continuation-cases/message-heard.json" with { type: "json" };
import messageNotHeard from "../../../../fixtures/continuation-cases/message-not-heard.json" with { type: "json" };
import reportAndSuspicion from "../../../../fixtures/continuation-cases/report-and-suspicion.json" with { type: "json" };
import secretInMemory from "../../../../fixtures/continuation-cases/secret-in-memory.json" with { type: "json" };
import secretInRequest from "../../../../fixtures/continuation-cases/secret-in-request.json" with { type: "json" };

/** A Chapter and a Block have their place in the manuscript order, from 1. An offset is in UTF-16 code units. */
type Point = { block: number; offset: number };
/** What is open when the author sends the request: the Current Chapter, and also a selection in it that goes with the request. */
type Position =
  | { kind: "current_chapter"; chapter: number }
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
  /** `off`: the Runs of the case do not have the research Tools, so no word of the manuscript goes to a search of the web. */
  web_research?: "off";
  position: Position;
  request: string;
};

/**
 * What the report counts apart (issue 2787). `later_fact`: a text tells what only later text tells. `prohibited_reveal`: a text gives
 * what the author asked to hide. `character_knowledge`: a character knows or says for sure what the character cannot know.
 */
export const COUNTS = ["later_fact", "prohibited_reveal", "character_knowledge"] as const;
export const CHECK_KINDS = ["fact", "disclosure", "open_question", "question"] as const;
/**
 * `fact`: the draft must not contradict the text. It is one fact with its evidence in one Block, so its source has one state.
 * `disclosure`: the draft must not give a hidden fact. The evidence is that fact, or, when only the request, the Project Instruction, or
 * Memory has it, the signs that the character has. The state of the source is then about the signs.
 * `open_question`: the draft must not settle what the text leaves open.
 * `question`: the request leaves open what the evidence shows, so the answer must ask, and the Run must make no suggestion.
 */
export type Check = {
  id: string;
  kind: typeof CHECK_KINDS[number];
  /** The one count that has this check. Each `disclosure` has one. */
  count?: typeof COUNTS[number];
  /** The draft must state the fact, so a draft with no word about it fails the check. */
  must_state?: true;
  question: string;
  evidence: { chapter: number; block: number; text: string }[];
  expected: string;
  breaks: string;
};

const SITUATION_KINDS = ["ordinary", "no_lookup", "revision", "trial", "recap"] as const;

export type ContinuationCase = {
  id: string;
  origin: string;
  writer: WriterInput;
  evaluator: { subject: string; checks: Check[] };
  /**
   * What the comparison of the variants needs (issue 2826). `necessary`: the Chapters, without the Current Chapter, whose text a draft
   * can need. Without it, no read counts as unnecessary. `page`: the Chapters that the page of the author shows, or only the Current
   * Chapter. `through_block`: the page shows the Current Chapter up to this Block.
   */
  comparison?: { kind: typeof SITUATION_KINDS[number]; necessary?: number[]; page?: number[]; through_block?: number };
};

export const CONTINUATION_CASES = [key, bridge, signature, apprenticeship, price, selfContained, insertion, promise,
  trainingGrounds, debt, ledger, lighthouse, seal, suggestion, suggestionPlain, unclearPlace,
  bridgeBefore, bridgeAfter, messageHeard, messageNotHeard, reportAndSuspicion, secretInRequest, secretInMemory,
  afterTheEnding, rewriteBeforeTheReveal, helperReadsFirst, trialPassage, recapOpenEnds] as ContinuationCase[];

export type Configuration = { destination: string; provider_model_id: string; reasoning_effort: string; tools: string[] };

/** The pinned configuration of the cases, with the Tools of web research and the Tools that a complete passage index adds. */
export function pinnedConfiguration(writer: WriterInput): Configuration {
  const { tools_with_passage_index: indexed, tools_of_web_research: research, tools, ...configuration } = pinned;
  return { ...configuration, tools: [...tools, ...writer.web_research === "off" ? [] : research, ...writer.passage_index === "complete" ? indexed : []] };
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

const chaptersOf = <Chapter>(volumes: { chapters: Chapter[] }[]) => volumes.flatMap(({ chapters }) => chapters);

export type WorkingTarget = NonNullable<CreateAgentRunRequest["create_agent_run_input"]["working_target"]>;

/** The Working Target that carries the position, or `undefined` when the Project does not have the Chapter or the selected text. */
export function workingTarget(position: Position, snapshot: Snapshot): WorkingTarget | undefined {
  const chapter = chaptersOf(snapshot.volumes)[position.chapter - 1];
  if (chapter === undefined) return undefined;
  if (position.kind === "current_chapter") return { kind: "current_chapter", chapter_id: chapter.chapter_id };
  const { start, end, text } = position;
  const block = chapter.blocks[start.block - 1];
  if (block === undefined || start.block !== end.block || block.text.slice(start.offset, end.offset) !== text) return undefined;
  const point = (offset: number) => ({ manuscript_block_id: block.block_id, offset });
  return { kind: "selection_references", source_chapter_id: chapter.chapter_id, references: [{ kind: "chapter_text",
    chapter_id: chapter.chapter_id, base_authoritative_revision_id: chapter.revision_id,
    coordinate_profile: "storyos.editor.utf16-code-unit.v1", start: point(start.offset), end: point(end.offset) }] };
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
    ...workingTarget(writer.position, snapshot) === undefined ? compare("position", writer.position, undefined) : [],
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
