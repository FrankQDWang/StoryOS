import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { searchManuscriptFor } from "../support/manuscript-search.ts";
import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, JUMP, JUMP_PROPOSAL, P, READ_C, SESSION_READ, SWITCH, openProposals, openWorkspace,
  searchMatch, suggestFromRun, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { frames } from "./frames.ts";
import { BLOCK, CHAPTER, jsonResponse } from "./scenario.ts";

// A click in the contents, on a search result, and on the location of a change is one act: the selection of a Chapter. The two last
// ones also have a place in it.
useArrivalWorkspace();

type Page = Awaited<ReturnType<typeof openWorkspace>>;
type Server = Page["server"];
const FAR = "018f0000-0000-7001-8000-000000209201";
const LINES = "长".repeat(6000);
/** Chapter C has a paragraph below the screen. */
const longC = (server: Server) => {
  server.texts[CHAPTER_C] = { ...server.texts[CHAPTER_C]!, body: `${LINES}\nGamma`,
    blocks: [{ manuscript_block_id: BLOCK, text: LINES }, { manuscript_block_id: FAR, text: "Gamma" }] };
};
/** Chapter A has a second paragraph with no candidate. */
const longA = (server: Server) => {
  server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: "Base\nSecond",
    blocks: [{ manuscript_block_id: BLOCK, text: "Base" }, { manuscript_block_id: FAR, text: "Second" }] };
};
const WAYS = ["the contents", "a search result", "the location of a change"] as const;
type Way = typeof WAYS[number];
const target = (page: Page, way: Way, chapterId = CHAPTER_C) => way === "the contents" ? page.button(chapterId)
  : page.root.querySelector<HTMLElement>(way === "a search result" ? "[data-search-match]" : JUMP)!;
async function start(way: Way, prepare: (server: Server) => void = () => {}, { chapterId = CHAPTER_C, blockId = BLOCK,
  changes = () => {} }: { chapterId?: string; blockId?: string; changes?: (server: Server) => void } = {}) {
  const page = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, search: [searchMatch(chapterId, blockId, 0, 5)] });
    prepare(server);
    if (way === "the location of a change") suggestFromRun(server, chapterId, blockId);
    changes(server);
  });
  if (way === "a search result") await searchManuscriptFor(page.root, "Gamma");
  await expect.poll(() => target(page, way, chapterId)).not.toBeNull();
  return page;
}
/** Gives the page its copy of Chapter C, as a stay of the pointer on the row does. */
const copied = (page: Page, way: Way) => page.copy(CHAPTER_C, target(page, way));
const card = () => document.querySelector<HTMLElement>(".editor-panel [data-proposal-id]");
const inView = (element: Element | null | undefined) => {
  const box = document.querySelector(".editor-panel")!.getBoundingClientRect();
  const own = element?.getBoundingClientRect();
  return own !== undefined && own.bottom > box.top && own.top < Math.min(box.bottom, innerHeight);
};
const farBlock = (page: Page) => page.editor().querySelectorAll(":scope > p")[1];
const GONE = "候选位置已变化，请检查本次结果。";

it.each(WAYS)("shows the Chapter with its place at a click on %s, before each answer", async (way) => {
  const page = await start(way, longC, { blockId: FAR });
  await copied(page, way);
  page.server.holdsAnswers = () => true;
  target(page, way).click();
  await expect.poll(() => [page.shown().title, page.shown().body, page.ready().arriving]).toEqual(["Chapter C", `${LINES}\nGamma`, String(way !== "the location of a change")]);
  if (way !== "the contents") await expect.poll(() => inView(farBlock(page))).toBe(true);
  page.server.releaseAll();
  await page.opened("Chapter C");
  expect(page.server.switches).toEqual([[CHAPTER, CHAPTER_C]]);
  if (way === "a search result") await expect.poll(() => getSelection()!.toString()).toBe("Gamma");
  if (way === "the location of a change") {
    await expect.poll(() => [inView(card()), document.activeElement === page.editor(), card()?.contains(getSelection()!.anchorNode)])
      .toEqual([true, true, true]);
  }
  expect([page.shown().alert, page.server.unexpected]).toEqual([undefined, []]);
});

it("goes to a change of the open Chapter with no request", async () => {
  const page = await start("the location of a change", () => {}, { chapterId: CHAPTER });
  await expect.poll(card).not.toBeNull();
  const requests = page.server.requests.length;
  target(page, "the location of a change").click();
  await expect.poll(() => card()?.contains(getSelection()!.anchorNode)).toBe(true);
  await frames(3);
  expect([page.server.requests.slice(requests), page.shown().alert]).toEqual([[], undefined]);
});

it("takes the caret back to the card at a second click on the same change", async () => {
  const page = await start("the location of a change", longA, { chapterId: CHAPTER });
  const inCard = () => [document.activeElement === page.editor(), card()?.contains(getSelection()!.anchorNode)];
  await expect.poll(card).not.toBeNull();
  await userEvent.click(target(page, "the location of a change"));
  await expect.poll(inCard).toEqual([true, true]);
  await userEvent.click(farBlock(page)!);
  await expect.poll(inCard).toEqual([true, false]);
  await userEvent.click(target(page, "the location of a change"));
  await expect.poll(inCard).toEqual([true, true]);
});

it.each([
  ["a change that is not open now", CHAPTER_C, (server: Server) => { server.derived.splice(0); }],
  ["a change whose paragraph is gone", CHAPTER_C, (server: Server) => {
    server.texts[CHAPTER_C] = { ...server.texts[CHAPTER_C]!, blocks: [{ manuscript_block_id: FAR, text: "Gamma" }] };
  }],
  // The row is of the current turn, so it stays a jump.
  ["a change of the open Chapter that is not open now", CHAPTER, (server: Server) => { server.derived.splice(0); }],
] as const)("shows the Chapter of %s, and one sentence until the next act", async (_name, chapterId, changes) => {
  const page = await start("the location of a change", () => {}, { chapterId, changes });
  target(page, "the location of a change").click();
  await expect.poll(() => page.shown().alert).toBe(GONE);
  await page.opened(chapterId === CHAPTER ? "Chapter A" : "Chapter C");
  await page.typeAtEnd("!");
  await expect.poll(() => page.shown().alert).toBeUndefined();
  await expect.poll(page.saveState).toBe("saved");
});

it("tells that a change is gone at a click from before the first list of the open changes", async () => {
  const list = openProposals(CHAPTER);
  const page = await start("the location of a change", (server) => { server.holdsAnswers = (name) => name === list; },
    { chapterId: CHAPTER, changes: (server) => { server.derived.splice(0); } });
  // The read of the change comes before the list, so its card shows.
  await expect.poll(card).not.toBeNull();
  target(page, "the location of a change").click();
  await frames(3);
  page.server.releaseAll();
  await expect.poll(() => [page.shown().alert, card()]).toEqual([GONE, null]);
});

it("does not tell that a change is gone when its read fails and the list of the open changes is not complete", async () => {
  const page = await start("the location of a change", () => {}, { changes: (server) => {
    server.derived.splice(0);
    server.truncated = true;
  } });
  const [list, read] = [openProposals(CHAPTER_C), `GET ${P}/proposals/${JUMP_PROPOSAL}`];
  page.server.routes.set(read, () => jsonResponse({ schema_id: "storyos.problem.v1", code: "service_unavailable", message: "Unavailable." }, 503));
  target(page, "the location of a change").click();
  await page.opened("Chapter C");
  await expect.poll(() => [list, read].every((name) => page.server.answered.includes(name))).toBe(true);
  await frames(5);
  expect(page.shown().alert).toBeUndefined();
});

it("goes to the present card of a change that has a later version", async () => {
  const page = await start("the location of a change");
  const later = "018f0000-0000-7001-8000-000000000c99";
  const earlier = page.server.derived[0]![1];
  page.server.derived.splice(0, 1, [JUMP_PROPOSAL, later, CHAPTER_C]);
  const read = `GET ${P}/proposals/${JUMP_PROPOSAL}`;
  const answers = page.server.routes.get(read)!;
  page.server.routes.set(read, async (init) => new Response((await (await answers(init)).text()).replaceAll(earlier, later)
    .replaceAll("Gamma two.", "Gamma three."), { headers: { "content-type": "application/json" } }));
  target(page, "the location of a change").click();
  await expect.poll(() => [card()?.textContent?.includes("Gamma three."), card()?.contains(getSelection()!.anchorNode)]).toEqual([true, true]);
  await frames(3);
  expect([page.shown().title, page.shown().alert]).toEqual(["Chapter C", undefined]);
});

it.each([["the first jump", undefined], ["a jump back during the command to another Chapter", SWITCH],
  ["a jump back after another Chapter opened", "open"]] as const)(
  "tells at %s that a change is not open when the list has its Proposal and the read of it has the decision", async (_name, during) => {
    const page = await start("the location of a change");
    const row = target(page, "the location of a change");
    if (during !== undefined) {
      row.click();
      await expect.poll(() => card()?.contains(getSelection()!.anchorNode)).toBe(true);
      if (during === SWITCH) page.server.holdAnswer(SWITCH);
      page.button(CHAPTER_B).click();
      if (during === "open") await page.opened("Chapter B");
      else await expect.poll(() => page.server.isHeld(during)).toBe(true);
    }
    const read = `GET ${P}/proposals/${JUMP_PROPOSAL}`;
    const answers = page.server.routes.get(read)!;
    page.server.routes.set(read, async (init) => {
      const body = await (await answers(init)).json() as { proposal: { operations: object[] } };
      for (const operation of body.proposal.operations) Object.assign(operation, { resolution: "rejected", reservation_state: "resolved" });
      return jsonResponse(body);
    });
    await userEvent.click(row);
    page.server.releaseAll();
    await expect.poll(() => [page.shown().title, page.shown().alert, card()]).toEqual(["Chapter C", GONE, null]);
  });

it("goes to a change whose read fails at first, and tells that its text did not come", async () => {
  const page = await start("the location of a change");
  const read = `GET ${P}/proposals/${JUMP_PROPOSAL}`;
  const answers = page.server.routes.get(read)!;
  page.server.routes.set(read, () => jsonResponse({ schema_id: "storyos.problem.v1", code: "service_unavailable", message: "Unavailable." }, 503));
  target(page, "the location of a change").click();
  await expect.poll(() => page.root.querySelector(`[data-proposal-unavailable="${JUMP_PROPOSAL}"]`)?.textContent ?? "").toContain("候选文字暂不可用");
  expect([page.shown().title, page.shown().alert]).toEqual(["Chapter C", undefined]);
  page.server.routes.set(read, answers);
  await expect.poll(() => card()?.contains(getSelection()!.anchorNode), { timeout: 5_000 }).toBe(true);
});

const NEXT = [["the same one", CHAPTER_C, "Chapter C"], ["another one", CHAPTER_B, "Chapter B"], ["the earlier one", CHAPTER, "Chapter A"]] as const;
it.each(WAYS.flatMap((way) => [`GET ${P}`, SESSION_READ].flatMap((request) => NEXT.map((next) => [way, request, ...next] as const))))(
  "keeps the workspace after a click on %s when %s after the command fails, and opens %s at the next click", async (way, request, _name, next, title) => {
    const page = await start(way);
    page.server.holdAnswer(SWITCH);
    target(page, way).click();
    await expect.poll(() => page.server.isHeld(SWITCH)).toBe(true);
    page.server.refuse.add(request);
    page.server.release(SWITCH);
    await expect.poll(page.ready).toEqual({ title: "Chapter A", body: "Base", editable: false, alert: "无法打开这一章。" });
    page.server.refuse.delete(request);
    if (way === "a search result" && next === CHAPTER_C) target(page, way).click();
    else {
      page.root.querySelector<HTMLElement>("[data-search-close]")?.click();
      await expect.poll(() => page.root.querySelector<HTMLElement>('nav[aria-label="稿件目录"]')?.hidden).toBe(false);
      (next === CHAPTER_C ? target(page, way) : page.button(next)).click();
    }
    await page.opened(title);
    expect(page.shown().alert).toBeUndefined();
    // The paragraph of an open change takes no letter.
    if (way === "the location of a change" && next === CHAPTER_C) return expect.poll(card).not.toBeNull();
    page.editor().focus();
    getSelection()!.collapse(page.editor().querySelector("p")!.firstChild, 1);
    await userEvent.keyboard("!");
    await expect.poll(() => page.server.texts[next]!.body).toContain("!");
    await expect.poll(page.saveState).toBe("saved");
  });

const LATER = [["the same Chapter", CHAPTER_C, "Chapter C"], ["another Chapter", CHAPTER_B, "Chapter B"], ["the open Chapter", CHAPTER, "Chapter A"]] as const;
it.each(["the location of a change", "a search result"].flatMap((way) => [READ_C, SWITCH].flatMap((step) =>
  LATER.map((later) => [way as Way, step, ...later] as const))))(
  "goes on from a click on %s, while %s waits, to a later click in the contents on %s", async (way, step, _name, later, title) => {
    const page = await start(way);
    if (step === SWITCH) page.server.holdAnswer(SWITCH);
    else page.server.hold(READ_C);
    target(page, way).click();
    await expect.poll(() => page.server.isHeld(step)).toBe(true);
    page.root.querySelector<HTMLElement>("[data-search-close]")?.click();
    await expect.poll(() => page.root.querySelector<HTMLElement>('nav[aria-label="稿件目录"]')?.hidden).toBe(false);
    page.button(later).click();
    page.server.release(step);
    await page.opened(title);
    await frames(3);
    // One command goes from the Current Chapter that the one before it gave.
    const first = step === SWITCH || later === CHAPTER_C ? [[CHAPTER, CHAPTER_C]] : [];
    const second = later === CHAPTER_C || later === CHAPTER && step === READ_C ? [] : [[step === SWITCH ? CHAPTER_C : CHAPTER, later]];
    expect([page.server.switches, page.shown().title, page.shown().alert]).toEqual([[...first, ...second], title, undefined]);
  });

it.each(WAYS)("takes input again, with no sentence, at a click on the open Chapter after a command of a click on %s with no answer", async (way) => {
  const page = await start(way, (server) => { server.unreachableSwitch = 2; });
  page.server.refuse.add(SESSION_READ);
  target(page, way).click();
  await expect.poll(page.ready).toEqual({ title: "Chapter A", body: "Base", editable: false, alert: "无法打开这一章。" });
  page.server.refuse.delete(SESSION_READ);
  page.root.querySelector<HTMLElement>("[data-search-close]")?.click();
  await expect.poll(() => page.root.querySelector<HTMLElement>('nav[aria-label="稿件目录"]')?.hidden).toBe(false);
  page.button(CHAPTER).click();
  await expect.poll(page.ready).toEqual({ title: "Chapter A", body: "Base", editable: true, alert: undefined });
  expect(page.server.switches).toEqual([]);
});

it.each(WAYS)("ends the sentence of a failed click on %s at the next act, and sends the letters after it", async (way) => {
  const page = await start(way, (server) => { server.refuse.add(READ_C); });
  target(page, way).click();
  await expect.poll(page.ready).toEqual({ title: "Chapter A", body: "Base", editable: true, alert: "无法打开这一章：快照已过期。" });
  await page.typeAtEnd("!");
  await expect.poll(() => [page.shown().alert, page.server.texts[CHAPTER]!.body]).toEqual([undefined, "Base!"]);
  expect(page.server.requests).toContain(AUTHOR_EDITS);
});

it.each(WAYS)("keeps the open Chapter at a click on %s during an IME composition", async (way) => {
  const page = await start(way);
  await copied(page, way);
  const requests = page.server.requests.length;
  page.editor().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  target(page, way).click();
  await expect.poll(page.ready).toEqual({ title: "Chapter A", body: "Base", editable: true, alert: "无法切换章节：请先完成当前输入。" });
  expect(page.server.requests.slice(requests)).toEqual([]);
  page.editor().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
  target(page, way).click();
  await page.opened("Chapter C");
});

it("keeps the caret that the author put into the earlier text before the open failed", async () => {
  const page = await start("a search result");
  page.server.hold(READ_C);
  target(page, "a search result").click();
  await expect.poll(() => page.server.isHeld(READ_C)).toBe(true);
  await userEvent.click(page.editor().querySelector("p")!);
  getSelection()!.collapse(page.editor().querySelector("p")!.firstChild, 2);
  await frames(3);
  page.server.refuse.add(READ_C);
  page.server.release(READ_C);
  await expect.poll(page.ready).toMatchObject({ title: "Chapter A", editable: true });
  await expect.poll(() => document.activeElement === page.editor()).toBe(true);
  await userEvent.keyboard("x");
  await expect.poll(() => page.server.texts[CHAPTER]!.body).toBe("Baxse");
});

it.each(WAYS.flatMap((way) => [["a copy", true], ["no copy", false]].map((copy) => [way, ...copy] as [Way, string, boolean])))(
  "keeps the caret in the earlier text after a failed click on %s with %s", async (way, _name, hasCopy) => {
    const page = await start(way);
    if (hasCopy) await copied(page, way);
    await userEvent.click(page.editor().querySelector("p")!);
    getSelection()!.collapse(page.editor().querySelector("p")!.firstChild, 2);
    await frames(3);
    page.server.refuse.add(READ_C);
    await userEvent.click(target(page, way));
    await expect.poll(page.ready).toEqual({ title: "Chapter A", body: "Base", editable: true, alert: "无法打开这一章：快照已过期。" });
    await expect.poll(() => document.activeElement === page.editor()).toBe(true);
    await userEvent.keyboard("x");
    await expect.poll(() => page.server.texts[CHAPTER]!.body).toBe("Baxse");
  });
