// The Server of a search of the manuscript with its places, and of 全部替换 with the choices of the author (issues 2653 and 2744).
import placesFixture from "../../../../generated/golden-wire/storyos-public-release-1/read-replacement-places.json";
import type { ReadReplacementPlacesRequest, ReplacementPlaceInspect } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { CHAPTER_B, searchMatch } from "./chapter-arrival-harness.ts";
import { SECOND, THIRD, type Server } from "./decision-page.ts";
import { digestOf, PLACES } from "./replacement-page.ts";
import { BLOCK, CHAPTER, jsonResponse } from "./scenario.ts";

/** The first and the last position of the sentence of the match from `start` to `end`, by the rule of the Server (`sentence_of` in Core). */
function sentenceOf(text: string, start: number, end: number): readonly [number, number] {
  const parts = [...text.matchAll(/[^。！？\n]*(?:[。！？][。！？”’」』》）"']*|(?=\n|$))/g)].filter(({ 0: part }) => part.trim() !== "")
    .map(({ 0: part, index }) => [index + part.length - part.trimStart().length, index + part.trimEnd().length] as const);
  return [parts.filter(([from]) => from <= start).at(-1)?.[0] ?? start, parts.find(([, to]) => to >= end)?.[1] ?? end];
}

export const TEXT = "Base\n林舟来了\nThird";
/** Chapter A has a match in its second paragraph, and Chapter B two matches. The search reads the texts of the Server. */
export const named = (first = "Base", second = "林舟来了", other = "林舟和林舟") => (server: Server) => {
  server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: `${first}\n${second}\nThird`, blocks: [[BLOCK, first], [SECOND, second],
    [THIRD, "Third"]].map(([id, text]) => ({ manuscript_block_id: id!, text: text! })) };
  server.texts[CHAPTER_B] = { ...server.texts[CHAPTER_B]!, body: other };
  const open = (chapterId: string, blockId: string) => chapterId === CHAPTER && blockId === BLOCK && server.lists[CHAPTER] !== undefined;
  const chapters = () => Object.entries(server.texts).map(([id, { blocks, body: text }]) => ({ id, blocks: blocks ?? [{ manuscript_block_id: BLOCK, text }] }));
  Object.defineProperty(server, "search", { get: () => {
    const query = server.searchQueries.at(-1)!;
    return chapters().flatMap(({ id, blocks }) => blocks.flatMap((block) => [...block.text.matchAll(new RegExp(query, "g"))]
      .map(({ index }) => searchMatch(id, block.manuscript_block_id, index, index + query.length, { before_text: block.text.slice(0, index),
        after_text: block.text.slice(index + query.length), open_suggestion: open(id, block.manuscript_block_id) }))));
  } });
  type Source = Extract<ReadReplacementPlacesRequest["source"], { kind: "search" }>;
  const placesOf = ({ text: query, choices }: Source, block: { manuscript_block_id: string; text: string }): ReplacementPlaceInspect[] => {
    const own = choices.filter((choice) => choice.manuscript_block_id === block.manuscript_block_id);
    const earlier = own.some((choice) => !choice.change && choice.text_digest !== digestOf(block.text));
    return [...block.text.matchAll(new RegExp(query, "g"))].map(({ index: start }, place) => {
      const choice = own.find((each) => each.text_digest === digestOf(block.text) && each.place === place);
      const [from, to] = sentenceOf(block.text, start, start + query.length);
      return { pair: 0, start, end: start + query.length, sentence_start: from, sentence_end: to, chosen: choice !== undefined,
        side: choice !== undefined ? choice.change ? "change" : "keep" : earlier ? "unsure" : "change",
        ...earlier ? { reason: { kind: "paragraph_changed" as const } } : {} };
    });
  };
  server.routes.set(PLACES, (init) => {
    const { source } = JSON.parse(String(init?.body)) as { source: Source };
    return jsonResponse({ ...placesFixture, state: "waiting", replaced_counts: [], pairs: [{ text: source.text, replacement: source.replacement }],
      chapters: chapters().map(({ id, blocks }) => ({ chapter_id: id, blocks: blocks.map((block) => ({ ...block, text_digest: digestOf(block.text),
        held: open(id, block.manuscript_block_id), places: placesOf(source, block) })).filter(({ places }) => places.length > 0) }))
        .filter((chapter) => chapter.blocks.length > 0) });
  });
  server.replacedBlock = ({ source }, _chapterId, block) => {
    if (source.kind !== "search") return [block.text, 0];
    const places = placesOf(source, block).filter(({ side }) => side === "change");
    return [places.reduceRight((text, { start, end }) => `${text.slice(0, start)}${source.replacement}${text.slice(end)}`, block.text), places.length];
  };
};
/** The sentences of the open drawer of the search, with or without the choice. */
export const rows = () => [...document.querySelectorAll("[data-search-text], .replacement-sentence > span")].map((row) => row.textContent);
