import type {
  AgentRunResultInspect, ReadReplacementPlacesResponse, ReplacementSearchChoice,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";

import type { ManuscriptParagraph } from "./manuscript-doc.ts";
import type { DecidedChange } from "./undone-decision.ts";

/** The replacement that one call of the assistant suggests, as the read of its Run gives it. */
export type ReplacementResult = Extract<AgentRunResultInspect, { kind: "replacement" }>;
/** The present places of a replacement. */
export type ReplacementPlaces = Pick<ReadReplacementPlacesResponse, "state" | "replaced_counts" | "pairs" | "chapters">;
type Block = ReplacementPlaces["chapters"][number]["blocks"][number];
type Place = Block["places"][number];
export type Side = Place["side"];

/** One place with its paragraph. `at` is its index in the paragraph, which names it in a choice. */
export interface PlaceRow { chapterId: string; block: Block; place: Place; at: number }

export const placeKey = ({ block, at }: PlaceRow): string => `${block.manuscript_block_id}:${at}`;

/** Each place in the order of the manuscript. */
export const placeRows = ({ chapters }: Pick<ReplacementPlaces, "chapters">): PlaceRow[] => chapters.flatMap(({ chapter_id: chapterId, blocks }) =>
  blocks.flatMap((block) => block.places.map((place, at) => ({ chapterId, block, place, at }))));

/** `places` with the place `at` of the paragraph on the side that the author chose. */
export const withChoice = <Places extends Pick<ReplacementPlaces, "chapters">>(places: Places,
  { blockId: id, digest, at, change }: Omit<SearchChoice, "text">): Places => ({
    ...places, chapters: places.chapters.map((chapter) => ({ ...chapter, blocks: chapter.blocks.map((block) =>
      block.manuscript_block_id !== id || block.text_digest !== digest ? block
        : { ...block, places: block.places.map((place, index) => index === at ? { ...place, side: change ? "change" : "keep", chosen: true } : place) }) })),
  });

/** A choice of the author for one place of a search, which ends with the search. `text` is the one of the paragraph at the choice. */
export interface SearchChoice {
  readonly blockId: string;
  readonly digest: string;
  readonly text: string;
  readonly at: number;
  readonly change: boolean;
}
/** `choices` in the form of the contract. */
export const placeChoices = (choices: readonly SearchChoice[]): ReplacementSearchChoice[] => choices.map(({ blockId, digest, at, change }) =>
  ({ manuscript_block_id: blockId, text_digest: digest, place: at, change }));
/** `choices` with the one of the author for `row` as the last one. */
export const chosenAlso = (choices: readonly SearchChoice[], { block, at }: PlaceRow, change: boolean): SearchChoice[] => [
  ...choices.filter((each) => each.blockId !== block.manuscript_block_id || each.digest !== block.text_digest || each.at !== at),
  { blockId: block.manuscript_block_id, digest: block.text_digest, text: block.text, at, change }];
/** Which places of a paragraph stay by `choices`, as the Server has it: after an edit, a kept place keeps each place of its paragraph. */
export function staysBy(choices: readonly SearchChoice[], { manuscript_block_id: id, text }: ManuscriptParagraph): (at: number) => boolean {
  const own = choices.filter(({ blockId }) => blockId === id);
  const earlier = own.some((each) => !each.change && each.text !== text);
  return (at) => {
    const choice = own.find((each) => each.text === text && each.at === at);
    return choice === undefined ? earlier : !choice.change;
  };
}

export interface ReplacementCounts {
  /** The places to change of each pair, and of all of them. */
  readonly pairs: readonly number[];
  readonly change: number;
  /** The places to change in a paragraph with an open suggestion: a press leaves them. */
  readonly held: number;
  /** The paragraphs of these places. */
  readonly heldBlocks: number;
  readonly keep: number;
  readonly unsure: number;
  /** The Chapters with a place to change. */
  readonly chapters: number;
}
export function replacementCounts(places: Pick<ReplacementPlaces, "chapters" | "pairs">): ReplacementCounts {
  const rows = placeRows(places);
  const change = rows.filter(({ place }) => place.side === "change");
  const held = change.filter(({ block }) => block.held);
  const count = (side: Side) => rows.filter(({ place }) => place.side === side).length;
  return { pairs: places.pairs.map((_pair, index) => change.filter(({ place }) => place.pair === index).length),
    change: change.length, held: held.length, heldBlocks: new Set(held.map(({ block }) => block)).size, keep: count("keep"), unsure: count("unsure"),
    chapters: new Set(change.map(({ chapterId }) => chapterId)).size };
}

/** The state that `places` has at once after 替换: the places of the paragraphs with an open suggestion stay. */
export function afterReplace(places: ReplacementPlaces): ReplacementPlaces {
  const { pairs } = replacementCounts(places);
  const stay = placeRows(places).filter(({ block, place }) => block.held && place.side === "change");
  const kept = new Set(stay.map(({ block }) => block.manuscript_block_id));
  return { ...places, state: stay.length === 0 ? "replaced" : "partly_replaced",
    replaced_counts: places.pairs.map((_pair, index) => String(Number(places.replaced_counts[index] ?? 0) + pairs[index]!
      - stay.filter(({ place }) => place.pair === index).length)),
    chapters: places.chapters.map((chapter) => ({ ...chapter, blocks: chapter.blocks.filter((block) => kept.has(block.manuscript_block_id)) }))
      .filter(({ blocks }) => blocks.length > 0) };
}

/**
 * The change of a press in the Blocks of the open Chapter: each place of `places` that changes, in a paragraph with the text of
 * the read. The answer of the Server gives the text of each other paragraph.
 */
export function replacedPlaces({ chapters, pairs }: ReplacementPlaces, blocks: readonly ManuscriptParagraph[],
  keeps: (blockId: string) => boolean): NonNullable<DecidedChange["text"]> {
  const read = new Map(chapters.flatMap((chapter) => chapter.blocks.map((block) => [block.manuscript_block_id, block])));
  const placesOf = ({ manuscript_block_id: id, text }: ManuscriptParagraph) => {
    const block = read.get(id);
    return block?.text !== text || keeps(id) ? [] : block.places.filter(({ side }) => side === "change");
  };
  const before = blocks.filter((block) => placesOf(block).length > 0);
  return { before, after: before.map((block) => ({ ...block, text: placesOf(block).reduceRight((text, { pair, start, end }) =>
    `${text.slice(0, start)}${pairs[pair]!.replacement}${text.slice(end)}`, block.text) })) };
}

/** The line of the card below its pairs, before the author decided. A part with 0 is absent. */
export function waitingLine({ chapters, change, keep, unsure }: ReplacementCounts): string {
  const stays = [keep === 0 ? "" : `${keep} 处不换`, unsure === 0 ? "" : `${unsure} 处拿不准`].filter((part) => part !== "").join("，");
  return `${change === 0 ? "" : `${chapters} 章，要换 ${change} 处。`}${stays === "" ? "" : `${stays}。`}`;
}

const REASONS = { paragraph_changed: "这一段后来改过", paragraph_new: "这一段是后来写的",
  paragraph_after_caret: "这一段在光标之后，助手没有读" } as const;
/** The words of the reason of a place for the author. */
export const reasonOf = ({ reason }: Place): string | undefined =>
  reason === undefined ? undefined : reason.kind === "assistant" ? reason.text : REASONS[reason.kind];
