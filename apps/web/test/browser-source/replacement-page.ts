// The page of the tests of a replacement that the assistant suggests (issue 2744): its card in the panel, and the Server of it.
import { expect } from "vitest";
import { userEvent } from "vitest/browser";

import placesFixture from "../../../../generated/golden-wire/storyos-public-release-1/read-replacement-places.json";
import refuseFixture from "../../../../generated/golden-wire/storyos-public-release-1/refuse-replacement.json";
import chooseFixture from "../../../../generated/golden-wire/storyos-public-release-1/choose-replacement-place.json";
import type { ChooseReplacementPlaceRequest, ReadReplacementPlacesResponse, ReplacementPlaceInspect } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { CHAPTER_B, P, openWorkspace, seedRun } from "./chapter-arrival-harness.ts";
import { SECOND, THIRD, element, type Server, type Workspace } from "./decision-page.ts";
import { BLOCK, CHAPTER, jsonResponse } from "./scenario.ts";

export const CALL = "018f0000-0000-7001-8000-000000274401";
export const PLACES = `POST ${P}/queries/replacement-places`;
export const REFUSE = `POST ${P}/replacement-suggestions/${CALL}/refusals`;
export const CHOOSE = `POST ${P}/replacement-suggestions/${CALL}/place-choices`;
const PAIRS = [{ text: "林舟", replacement: "林晚" }, { text: "小舟", replacement: "小晚" }];
export const TEXT = "林舟来了。\n小舟说，小舟靠岸了。\n雨停了。";
export const CHANGED = "林晚来了。\n小晚说，小舟靠岸了。\n雨停了。";
const TEXT_B = "林舟和小舟。";
/** The results of the assistant for 小舟, by the text of the paragraph and the start. */
const JUDGED = new Map<string, Pick<ReplacementPlaceInspect, "side" | "reason">>([[`${TEXT.split("\n")[1]!}:0`, { side: "change" }],
  [`${TEXT.split("\n")[1]!}:4`, { side: "keep", reason: { kind: "assistant", text: "说的是船" } }],
  [`${TEXT_B}:3`, { side: "unsure", reason: { kind: "assistant", text: "都说得通" } }]]);

/** A digest of the form of the contract. */
export const digestOf = (text: string) => `sha256:${[...text].reduce((sum, letter) => (sum * 31 + letter.codePointAt(0)!) >>> 0, 7).toString(16).padStart(8, "0").repeat(8)}`;
const BLOCK_B = "018f0000-0000-7001-8000-0000002744b1";
type State = ReadReplacementPlacesResponse["state"];
/** The suggestion of `CALL` at the fake Server, in the state `first`. `held` are the paragraphs with an open candidate, `text` is the one of Chapter A, and `answer` is the one of the Run. With other `pairs`, each place changes. */
export function suggestReplacement(server: Server, { first = "waiting", held = [], text: own = TEXT, answer, pairs = PAIRS }: { first?: State; held?: readonly string[]; text?: string; answer?: string;
  pairs?: typeof PAIRS } = {}) {
  const blocks = own.split("\n").map((text, at) => ({ manuscript_block_id: [BLOCK, SECOND, THIRD][at]!, text }));
  server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: own, blocks };
  server.texts[CHAPTER_B] = { ...server.texts[CHAPTER_B]!, body: TEXT_B, blocks: [{ manuscript_block_id: BLOCK_B, text: TEXT_B }] };
  const choices = new Map<string, boolean>();
  const words = new RegExp(pairs.map((pair) => pair.text).sort((left, right) => right.length - left.length).join("|"), "g");
  let [state, counts, kept] = [first, first === "replaced" ? ["2", "1"] : [], [] as readonly string[]];
  const open = (id: string) => state === "waiting" || state === "partly_replaced" && kept.includes(id);
  const placesOf = (text: string): ReplacementPlaceInspect[] => [...text.matchAll(words)].map(({ 0: old, index: start }) => {
    const pair = pairs.findIndex((each) => each.text === old);
    const found = pair === 0 || pairs !== PAIRS ? { side: "change" as const } : JUDGED.get(`${text}:${start}`) ?? { side: "unsure" as const, reason: { kind: "paragraph_changed" as const } };
    const chosen = choices.get(`${digestOf(text)}:${start}`);
    return { pair, start, end: start + old.length, sentence_start: 0, sentence_end: text.length, ...found,
      ...chosen === undefined ? {} : { side: chosen ? "change" as const : "keep" as const }, chosen: chosen !== undefined };
  });
  const page = () => ({ ...placesFixture, state, replaced_counts: counts, pairs,
    chapters: Object.entries(server.texts).map(([id, text]) => ({ chapter_id: id,
      blocks: (text.blocks ?? [{ manuscript_block_id: BLOCK, text: text.body }]).filter((block) => open(block.manuscript_block_id))
        .map((block) => ({ manuscript_block_id: block.manuscript_block_id, text: block.text, text_digest: digestOf(block.text),
          held: id === CHAPTER && held.includes(block.manuscript_block_id) && server.lists[CHAPTER] !== undefined, places: placesOf(block.text) }))
        .filter(({ places }) => places.length > 0) })).filter((chapter) => chapter.blocks.length > 0) });
  server.routes.set(PLACES, () => jsonResponse(page()));
  server.routes.set(CHOOSE, (init) => {
    const input = (JSON.parse(String(init?.body)) as ChooseReplacementPlaceRequest).choose_replacement_place_input;
    const place = page().chapters.find(({ chapter_id }) => chapter_id === input.chapter_id)?.blocks
      .find((block) => block.manuscript_block_id === input.manuscript_block_id && block.text_digest === input.text_digest)?.places[input.place];
    if (place === undefined) return jsonResponse({ ...chooseFixture, effect: { kind: "conflicted", reason: "text_changed" } });
    choices.set(`${input.text_digest}:${place.start}`, input.change);
    return jsonResponse(chooseFixture);
  });
  server.routes.set(REFUSE, () => {
    state = "refused";
    const author_action_sequence = server.act("plain", () => {
      state = "waiting";
      return "no_card";
    });
    return jsonResponse({ ...refuseFixture, receipt: { ...refuseFixture.receipt, author_action_sequence }, effect: { ...refuseFixture.effect, author_action_sequence } });
  });
  const search = server.replacedBlock;
  let made = [0, 0];
  server.replacedBlock = (request, chapterId, block) => {
    if (request.source.kind === "search") return search(request, chapterId, block);
    if (!open(block.manuscript_block_id)) return [block.text, 0];
    const changes = placesOf(block.text).filter(({ side }) => side === "change");
    if (!(chapterId === CHAPTER && held.includes(block.manuscript_block_id) && server.lists[CHAPTER] !== undefined)) {
      for (const { pair } of changes) made[pair]! += 1;
    }
    return [changes.reduceRight((text, { pair, start, end }) => `${text.slice(0, start)}${pairs[pair]!.replacement}${text.slice(end)}`, block.text), changes.length];
  };
  server.replacedAll = ({ source }, stay) => {
    if (source.kind === "search") return () => {};
    const before = [state, counts, kept] as const;
    [state, counts, kept] = [stay.length === 0 ? "replaced" : "partly_replaced", made.map((count, pair) => String(count + Number(counts[pair] ?? 0))), stay];
    made = [0, 0];
    return () => { [state, counts, kept] = [...before]; };
  };
  seedRun(server, CHAPTER, []);
  server.run!.decision = { kind: "absent" };
  const result = () => ({ kind: "replacement", decision_id: "018f0000-0000-7001-8000-000000000473", tool_call_id: CALL, summary: "全书找到两种叫法。",
    pairs, state, counts: state === "replaced" || state === "partly_replaced" ? counts : ["2", "1"] });
  Object.defineProperty(server.run, "results", { enumerable: true, get: () => [result(), ...answer === undefined ? [] : [{ kind: "answer", text: answer }]] });
}

export const card = () => element("[data-replacement-card]");
export const line = () => card()?.querySelector("p")?.textContent;
/** The rows of the card. */
export const rows = () => [...card()?.querySelectorAll("li") ?? []].map((row) => row.textContent);
/** Each button of the card, and whether it takes a press. */
export const controls = () => [...card()?.querySelectorAll("button") ?? []].map((button) => [button.textContent, !button.disabled]);
export const READY = [["逐处查看", true], ["不换", true], ["替换 3 处", true]];
export const WAITING_LINE = "2 章，要换 3 处。1 处不换，1 处拿不准。";
export const DONE = "已替换 3 处。";
export const drawer = () => element("[data-manuscript-drawer]");
export const foot = () => drawer()?.querySelector("footer")?.textContent;
/** The Server takes no choice from now on. */
export const refuseChoices = ({ routes }: Server) => routes.set(CHOOSE, () => jsonResponse({ ...chooseFixture, effect: { kind: "refused", reason: "suggestion_closed" } }));
/** The places of the open drawer: the part, the side, and the words. */
export const places = () => [...document.querySelectorAll<HTMLElement>("[data-replacement-place]")].map((row) =>
  [row.closest<HTMLElement>("[data-replacement-part]")!.dataset.replacementPart, row.dataset.replacementSide, row.querySelector(".replacement-sentence")!.textContent]);
export const placeButton = (at: number, name: "换" | "不换") => [...[...document.querySelectorAll("[data-replacement-place]")][at]!
  .querySelectorAll<HTMLButtonElement>("button:not(.replacement-sentence)")].find((button) => button.textContent === name)!;
export const presses = (at: number, name: "换" | "不换") => userEvent.click(placeButton(at, name));

/** The page with the waiting card, and no open candidate. */
export async function startCard(prepare: (server: Server) => void = () => {}, options: Parameters<typeof suggestReplacement>[1] = {}): Promise<Workspace> {
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, undoEdits: true });
    suggestReplacement(server, options);
    prepare(server);
  });
  await expect.poll(line).not.toBe(undefined);
  return workspace;
}
