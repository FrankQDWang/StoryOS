import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { searchManuscriptFor, showMatches } from "../support/manuscript-search.ts";
import "../support/short-poll.ts";
import { CHAPTER_B, REPLACE, UNDO } from "./chapter-arrival-harness.ts";
import { ONE, click, element, lostAnswer, useDecisionPage, type Workspace } from "./decision-page.ts";
import { editInOtherTab } from "./other-page-lock.ts";
import { drawer, foot, placeButton, PLACES, presses } from "./replacement-page.ts";
import { CHAPTER, PROJECT } from "./scenario.ts";
import { named, rows } from "./search-manuscript-page.ts";
import { body, count, eachFrame, end, opens, rests, serverText, start, undo } from "./undo-decision-page.ts";

// 换 and 不换 for one place of the search of the author (issue 2744, points 2, 3, 4, and 7 of the drawer).
useDecisionPage();

const TEXT = "Base\n林舟看林舟\nThird";
const OTHER = "林舟和林舟";
const all = () => element<HTMLButtonElement>("[data-replace-all]");
const status = () => element("[data-search-status]")?.textContent;
const sides = () => [...document.querySelectorAll<HTMLElement>("[data-replacement-place]")].map((row) => row.dataset.replacementSide);
/** The label of 全部替换 in the box and in the foot of the drawer, and whether it takes a press. */
const labels = () => [...document.querySelectorAll<HTMLButtonElement>("[data-replace-all]")].map((button) => [button.textContent, !button.disabled]);
/** The search of 林舟 with the open field, the new words 林晚, and the open drawer. */
async function drawn(prepare: Parameters<typeof start>[1] = named("Base", "林舟看林舟"), text = "林晚"): Promise<Workspace> {
  const workspace = await start(ONE, prepare);
  await searchManuscriptFor(workspace.root, "林舟");
  await click("[data-replace-open]");
  await userEvent.keyboard(text);
  await showMatches(workspace.root);
  await expect.poll(() => element("[data-replacement-list]")).not.toBeNull();
  return workspace;
}
const texts = (workspace: Workspace) => [CHAPTER, CHAPTER_B].map((id) => workspace.server.texts[id]!.body);

it("shows each place by Chapter, and 不换 of one place changes the counts and the two buttons at the press (S1 to S4)", async () => {
  await drawn();
  const chapters = () => [...document.querySelectorAll("[data-replacement-chapter] > button")].map((each) => [each.textContent, each.getAttribute("aria-expanded")]);
  expect([chapters(), rows(), document.querySelectorAll("[data-replacement-list] h3").length, foot(), labels()]).toEqual([
    [["第1章 Chapter A2 处", "true"], ["第2章 Chapter B2 处", "true"]],
    ["林舟林晚看林舟", "林舟看林舟林晚", "林舟林晚和林舟", "林舟和林舟林晚"], 0, "2 章，4 处全部替换", [["全部替换", true], ["全部替换", true]]]);
  await presses(1, "不换");
  expect([sides(), rows()[1], foot(), labels(), status(), chapters()]).toEqual([["change", "keep", "change", "change"], "林舟看林舟",
    "要换 3 处，1 处不动替换 3 处", [["替换 3 处", true], ["替换 3 处", true]], "2 章，4 处", [["第1章 Chapter A1 处", "true"], ["第2章 Chapter B2 处", "true"]]]);
  await presses(1, "换");
  expect([sides(), labels()]).toEqual([["change", "change", "change", "change"], [["全部替换", true], ["全部替换", true]]]);
  for (const at of [0, 1, 2, 3]) await presses(at, "不换");
  expect([foot(), labels()]).toEqual(["要换 0 处，4 处不动全部替换", [["全部替换", false], ["全部替换", false]]]);
});

it("changes the other places in one act, and one ⌘Z gives the text and the choices back (S5 and S6)", async () => {
  const workspace = await drawn();
  await presses(1, "不换");
  await presses(2, "不换");
  await userEvent.click(drawer()!.querySelector("[data-replace-all]")!);
  const changed = "Base\n林晚看林舟\nThird";
  await expect.poll(() => [body(workspace), status()]).toEqual([changed, "已替换 2 处。"]);
  await expect.poll(() => texts(workspace)).toEqual([changed, "林舟和林晚"]);
  await rests(workspace);
  expect([drawer(), element("[data-replace-kept]")]).toEqual([null, null]);
  await undo();
  await expect.poll(() => [body(workspace), texts(workspace), count(workspace, UNDO)]).toEqual([TEXT, [TEXT, OTHER], 1]);
  await expect.poll(labels).toEqual([["替换 2 处", true]]);
  await showMatches(workspace.root);
  expect(sides()).toEqual(["change", "keep", "keep", "change"]);
});

it("shows at ⌘Z in another Chapter the text from before an act that kept a match (S5 and S6)", async () => {
  const workspace = await drawn();
  await presses(2, "不换");
  await userEvent.click(all()!);
  await rests(workspace);
  await opens(workspace, "Chapter B");
  expect(body(workspace)).toBe("林舟和林晚");
  workspace.server.hold(UNDO);
  await undo();
  expect([body(workspace), workspace.footer()]).toEqual([OTHER, ""]);
  workspace.server.release(UNDO);
  await expect.poll(() => texts(workspace)).toEqual([TEXT, OTHER]);
});

it("keeps each place of a paragraph that the author edits after 不换, before and after its save (S7)", async () => {
  const workspace = await drawn();
  await presses(1, "不换");
  await userEvent.keyboard("{Escape}");
  workspace.server.hold(REPLACE);
  await end(1);
  await userEvent.keyboard("又");
  await userEvent.click(all()!);
  // The page has the rule at the press, and the Server gets the letter before the act.
  await expect.poll(() => status()).toMatch(/^已替换/);
  expect(body(workspace)).toBe("Base\n林舟看林舟又\nThird");
  await expect.poll(() => workspace.server.isHeld(REPLACE)).toBe(true);
  workspace.server.release(REPLACE);
  await expect.poll(() => texts(workspace)).toEqual(["Base\n林舟看林舟又\nThird", "林晚和林晚"]);
  await rests(workspace);
  await expect.poll(status).toBe("已替换 2 处。");
});

it("shows the reason at the places of an edited paragraph, and gives the choices back with its text (S7)", async () => {
  const workspace = await drawn();
  await presses(1, "不换");
  await userEvent.keyboard("{Escape}");
  await end(1);
  await userEvent.keyboard("又");
  await rests(workspace);
  await userEvent.hover(element(".tree-search-box")!);
  await expect.poll(labels).toEqual([["替换 2 处", true]]);
  await showMatches(workspace.root);
  expect([sides(), rows()[0], element("[data-replacement-place] small")?.textContent]).toEqual([["unsure", "unsure", "change", "change"], "林舟看林舟又", "这一段后来改过"]);
  await presses(0, "换");
  expect(labels()[0]).toEqual(["替换 3 处", true]);
  // ⌘Z of the letter gives the text of the choice back.
  await userEvent.keyboard("{Escape}");
  await undo();
  await expect.poll(() => body(workspace)).toBe(TEXT);
  await rests(workspace);
  await userEvent.hover(element("[data-search-each]")!);
  await showMatches(workspace.root);
  await expect.poll(() => [sides(), labels()[0]]).toEqual([["change", "keep", "change", "change"], ["替换 3 处", true]]);
});

it("has each place also when the list of the search is not complete (S8)", async () => {
  const workspace = await drawn((server) => { named("Base", "林舟看林舟")(server); server.searchCompleteness = "truncated"; });
  expect(sides()).toHaveLength(4);
  await presses(0, "不换");
  await userEvent.keyboard("{Escape}");
  await userEvent.click(all()!);
  await expect.poll(status).toBe("已替换 3 处。");
  await expect.poll(() => texts(workspace)).toEqual(["Base\n林舟看林晚\nThird", "林晚和林晚"]);
});

it("gives a place in a paragraph with an open suggestion no choice, counts it as no change, and leaves it (S9)", async () => {
  const workspace = await drawn(named("林舟", "林舟看林舟"));
  const held = () => { const place = element("[data-replacement-place]")!; return [place.querySelector("small")?.textContent, place.querySelectorAll("button:not(.replacement-sentence)").length]; };
  // The label of the buttons is about the choices of the author only.
  expect([held(), foot(), labels()]).toEqual([["这一段有待处理的建议", 0], "要换 4 处，1 处不动全部替换", [["全部替换", true], ["全部替换", true]]]);
  await presses(1, "不换");
  expect(held()).toEqual(["这一段有待处理的建议", 0]);
  expect([rows()[0], foot(), labels()[0], [...document.querySelectorAll(".replacement-chapter")].map((each) => each.textContent)])
    .toEqual(["林舟", "要换 3 处，2 处不动替换 3 处", ["替换 3 处", true], ["第1章 Chapter A1 处", "第2章 Chapter B2 处"]]);
  await userEvent.click(drawer()!.querySelector("[data-replace-all]")!);
  await expect.poll(() => [status(), element("[data-replace-kept]")?.textContent])
    .toEqual(["已替换 3 处。", "还有 1 处没换：那一段有待处理的建议，接受或拒绝之后可以再换。逐处查看"]);
  await expect.poll(() => serverText(workspace)).toBe("林舟\n林舟看林晚\nThird");
});

it("ends the choices with the search, and keeps them while the drawer closes (S10 and S11)", async () => {
  const workspace = await drawn();
  await presses(3, "不换");
  await userEvent.keyboard("{Escape}");
  await click("[data-search-each]");
  expect(sides()).toEqual(["change", "change", "change", "keep"]);
  await searchManuscriptFor(workspace.root, "Third");
  await searchManuscriptFor(workspace.root, "林舟");
  await expect.poll(sides).toEqual(["change", "change", "change", "change"]);
  expect(labels()[0]).toEqual(["全部替换", true]);
});

it("shows the matches from before the act first when the author takes it back, and then the places with the choices (S5)", async () => {
  const workspace = await drawn();
  const { server } = workspace;
  await presses(1, "不换");
  await userEvent.click(drawer()!.querySelector("[data-replace-all]")!);
  await expect.poll(status).toBe("已替换 3 处。");
  await rests(workspace);
  // The read of the places from after the act.
  await expect.poll(() => count(workspace, PLACES)).toBe(2);
  await rests(workspace);
  server.hold(UNDO);
  await undo();
  await expect.poll(() => server.isHeld(UNDO)).toBe(true);
  await click("[data-search-each]");
  const shown = eachFrame(() => rows().length);
  server.hold(PLACES);
  server.release(UNDO);
  await expect.poll(() => server.isHeld(PLACES)).toBe(true);
  await expect.poll(() => all()?.disabled).toBe(true);
  expect(rows()).toHaveLength(4);
  server.release(PLACES);
  await expect.poll(sides).toEqual(["change", "keep", "change", "change"]);
  expect(new Set(shown())).toEqual(new Set([4]));
});

it("shows the list of the search with no choice and no new words after another tab takes the edit (S16)", async () => {
  await drawn();
  await presses(1, "不换");
  await editInOtherTab(PROJECT);
  await expect.poll(() => element("[data-read-only-line]")).not.toBeNull();
  expect([sides(), rows(), drawer()?.querySelector("h2")?.textContent, drawer()?.querySelector("footer"), [...drawer()!.querySelectorAll("button")].map((button) => button.textContent)
    .filter((name) => name === "换" || name === "不换")]).toEqual([[], ["林舟看林舟", "林舟看林舟", "林舟和林舟", "林舟和林舟"], "林舟", null, []]);
});

it("opens the drawer again at the place that the author opened last (S11)", async () => {
  await drawn(named("Base", "林舟。".repeat(60)));
  // Each match shows its own sentence.
  expect(rows()[0]).toBe("林舟林晚。");
  const { replacementPlace: key } = document.querySelectorAll<HTMLElement>("[data-replacement-place]")[40]!.dataset;
  const opened = () => element(`[data-replacement-place="${key}"] .replacement-sentence`)!;
  const inView = () => {
    const [row, list] = [opened(), element("[data-replacement-list]")!].map((each) => each.getBoundingClientRect()) as [DOMRect, DOMRect];
    return row.top >= list.top && row.bottom <= list.bottom;
  };
  expect(inView()).toBe(false);
  await userEvent.click(opened());
  expect(drawer()).toBeNull();
  await click("[data-search-each]");
  await expect.poll(() => element("[data-replacement-list]")).not.toBeNull();
  await expect.poll(inView).toBe(true);
});

it("shows a place in the manuscript, and has its keys (S11, S12, and S14)", async () => {
  const workspace = await drawn();
  await userEvent.keyboard("{ArrowDown}{ArrowDown}");
  const sentence = () => [...document.querySelectorAll(".replacement-sentence")].indexOf(document.activeElement!);
  expect(sentence()).toBe(1);
  // From the title of a Chapter, a key goes to the nearest sentence.
  const heading = document.querySelector<HTMLElement>(`[data-replacement-chapter="${CHAPTER_B}"] > button`)!;
  heading.focus();
  await userEvent.keyboard("{ArrowDown}");
  expect(sentence()).toBe(2);
  heading.focus();
  await userEvent.keyboard("{ArrowUp}");
  expect(sentence()).toBe(1);
  await userEvent.keyboard("{Tab}{Enter}");
  expect([sides()[1], document.activeElement === placeButton(1, "不换")]).toEqual(["keep", true]);
  // ⌘Z changes no text and no choice.
  await undo();
  await rests(workspace);
  expect([sides()[1], count(workspace, UNDO), body(workspace)]).toEqual(["keep", 0, TEXT]);
  await userEvent.keyboard("{ArrowUp}");
  expect(sentence()).toBe(0);
  await userEvent.keyboard("{Enter}");
  expect(drawer()).toBeNull();
  await expect.poll(() => workspace.editor().contains(document.activeElement)).toBe(true);
  expect(getSelection()!.toString()).toBe("林舟");
});

it("keeps the list with no choice while the read of the places fails, and reads again at the next move to the search (S13)", async () => {
  let fails = true;
  const workspace = await start(ONE, (server) => {
    named("Base", "林舟看林舟")(server);
    const read = server.routes.get(PLACES)!;
    server.routes.set(PLACES, (init) => fails ? lostAnswer() : read(init));
  });
  await searchManuscriptFor(workspace.root, "林舟");
  await click("[data-replace-open]");
  await userEvent.keyboard("林晚");
  await showMatches(workspace.root);
  await expect.poll(() => count(workspace, PLACES)).toBeGreaterThan(0);
  expect([rows().length, sides(), labels()[0]]).toEqual([4, [], ["全部替换", true]]);
  await userEvent.keyboard("{Escape}");
  fails = false;
  await userEvent.hover(workspace.editor());
  await userEvent.hover(element(".tree-search-box")!);
  await showMatches(workspace.root);
  await expect.poll(sides).toHaveLength(4);
});
