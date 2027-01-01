import { expect, it, onTestFinished } from "vitest";
import { page, userEvent } from "vitest/browser";

import { searchManuscriptFor, showMatches } from "../support/manuscript-search.ts";
import "../support/short-poll.ts";
import { CHAPTER_B, REPLACE, UNDO } from "./chapter-arrival-harness.ts";
import { click, element, useDecisionPage } from "./decision-page.ts";
import { CHOOSE, READY, TEXT, WAITING_LINE, card, controls, drawer, foot, line, placeButton, places, presses, startCard } from "./replacement-page.ts";
import { body, count, end, rests, undo } from "./undo-decision-page.ts";

// The drawer 逐处查看 of a replacement that the assistant suggests (issue 2744).
useDecisionPage();

const each = () => element("[data-replacement-each]");
const JUDGED = [["unsure", "unsure", "林舟和小舟。第2章 Chapter B · 都说得通"], ["keep", "keep", "小舟说，小舟靠岸了。第1章 Chapter A · 说的是船"]];
const CHANGE_A = [["change", "change", "林舟林晚来了。"], ["change", "change", "小舟小晚说，小舟靠岸了。"]];
async function opensDrawer(prepare?: Parameters<typeof startCard>[0]) {
  const workspace = await startCard(prepare);
  await expect.poll(controls).toEqual(READY);
  await click("[data-replacement-each]");
  await expect.poll(() => drawer()).not.toBeNull();
  return workspace;
}

it("has 拿不准, 不换, and 要换 by Chapter with the open one first, and the counts of the card (case 2)", async () => {
  await opensDrawer();
  expect([places(), foot(), line()]).toEqual([[...JUDGED, ...CHANGE_A], "要换 3 处，2 处不动替换 3 处", WAITING_LINE]);
  expect([...drawer()!.querySelectorAll("h3")].map((title) => title.textContent)).toEqual(["拿不准 · 1 处先不换，由你来定", "不换 · 1 处", "要换 · 3 处"]);
  expect([...drawer()!.querySelectorAll(".replacement-chapter")].map((chapter) => [chapter.textContent, chapter.getAttribute("aria-expanded")]))
    .toEqual([["第1章 Chapter A2 处", "true"], ["第2章 Chapter B1 处", "false"]]);
  await userEvent.click([...drawer()!.querySelectorAll(".replacement-chapter")][1]!);
  expect(places()).toEqual([...JUDGED, ...CHANGE_A, ["change", "change", "林舟林晚和小舟。"]]);
});

it("follows each choice at its press, and goes back (case 9)", async () => {
  const { server, ...workspace } = await opensDrawer();
  server.hold(CHOOSE);
  await presses(0, "换");
  await expect.poll(() => server.isHeld(CHOOSE)).toBe(true);
  const chapters = () => [...drawer()!.querySelectorAll(".replacement-chapter")].map((chapter) => chapter.textContent);
  // The place stays in its part, and the counts are the ones of now.
  expect(chapters()).toEqual(["第1章 Chapter A2 处", "第2章 Chapter B2 处"]);
  expect([places()[0], foot(), line()]).toEqual([["unsure", "change", "林舟和小舟小晚。第2章 Chapter B · 都说得通"], "要换 4 处，1 处不动替换 4 处", "2 章，要换 4 处。1 处不换。"]);
  await presses(2, "不换");
  expect([places()[2], foot()]).toEqual([["change", "keep", "林舟来了。"], "要换 3 处，2 处不动替换 3 处"]);
  expect(chapters()).toEqual(["第1章 Chapter A1 处", "第2章 Chapter B2 处"]);
  server.release(CHOOSE);
  await expect.poll(() => server.requests.filter((name) => name === CHOOSE).length).toBe(2);
  await presses(0, "不换");
  await presses(2, "换");
  await expect.poll(() => [foot(), server.requests.filter((name) => name === CHOOSE).length]).toEqual(["要换 3 处，2 处不动替换 3 处", 4]);
  expect(workspace.shown().alert).toBe(undefined);
});

it("takes 不换 for a place that is not sure, one time, and keeps it after a reload", async () => {
  const workspace = await opensDrawer();
  await presses(0, "不换");
  // The place was at 不换 before, so only the counts move.
  const titles = () => [...drawer()!.querySelectorAll("h3")].map((title) => title.textContent);
  expect([titles(), line()]).toEqual([["拿不准 · 0 处先不换，由你来定", "不换 · 2 处", "要换 · 3 处"], "2 章，要换 3 处。2 处不换。"]);
  await expect.poll(() => count(workspace, CHOOSE)).toBe(1);
  await presses(0, "不换");
  await rests(workspace);
  expect([count(workspace, CHOOSE), workspace.shown().alert]).toEqual([1, undefined]);
  await workspace.reload();
  await expect.poll(line).toBe("2 章，要换 3 处。2 处不换。");
});

it.each(["pointer", "key"])("keeps the focus in the drawer at 不换 of a place that changes, with the %s", async (by) => {
  const workspace = await startCard();
  await end(2);
  await userEvent.keyboard("又");
  await rests(workspace);
  const keeps = async () => {
    if (by === "pointer") return presses(2, "不换");
    placeButton(2, "不换").focus();
    await userEvent.keyboard("{Enter}");
  };
  await click("[data-replacement-each]");
  await expect.poll(() => drawer()).not.toBeNull();
  await keeps();
  await expect.poll(() => count(workspace, CHOOSE)).toBe(1);
  expect(document.activeElement).toBe(placeButton(2, "不换"));
  await undo();
  await rests(workspace);
  expect([count(workspace, UNDO), body(workspace)]).toEqual([0, `${TEXT}又`]);
  await userEvent.keyboard("{Escape}");
  expect(drawer()).toBeNull();
});

it("has a disabled 全部替换 when no place changes (case 10)", async () => {
  await opensDrawer();
  await userEvent.click([...drawer()!.querySelectorAll(".replacement-chapter")][1]!);
  for (const at of [2, 3, 4]) await presses(at, "不换");
  await expect.poll(() => [foot(), controls()]).toEqual(["要换 0 处，5 处不动全部替换", [["逐处查看", true], ["不换", true], ["全部替换", false]]]);
  expect([line(), element<HTMLButtonElement>("[data-replacement-press]:disabled") !== null]).toEqual(["4 处不换，1 处拿不准。", true]);
});

it("opens a place in the manuscript, and comes back to it in the list (point 5 of the drawer)", async () => {
  const workspace = await opensDrawer();
  await userEvent.click(drawer()!.querySelector('[data-replacement-part="unsure"] .replacement-sentence')!);
  expect(drawer()).toBeNull();
  await workspace.opened("Chapter B");
  await expect.poll(() => window.getSelection()?.toString()).toBe("小舟");
  await click("[data-replacement-each]");
  await expect.poll(() => places().length).toBe(3);
  // The open Chapter is the first one, and it is open.
  expect(drawer()!.querySelector(".replacement-chapter")?.textContent).toBe("第2章 Chapter B1 处");
});

it("closes with Esc, the cross, the dim layer, another drawer, a Chapter, and a collapse of the panel (point 6 of the drawer)", async () => {
  // The dim layer shows beside the drawer.
  const { innerWidth, innerHeight } = window;
  onTestFinished(async () => { await page.viewport(innerWidth, innerHeight); });
  await page.viewport(1440, 860);
  const workspace = await startCard();
  await expect.poll(controls).toEqual(READY);
  await searchManuscriptFor(workspace.root, "林舟");
  const closes: readonly (readonly [string, () => Promise<unknown>])[] = [
    ["Esc", () => userEvent.keyboard("{Escape}")],
    ["the cross", () => click("[data-close-manuscript-drawer]")],
    ["the dim layer", () => userEvent.click(element("[data-manuscript-drawer-layer]")!, { position: { x: 40, y: 200 } })],
    ["the drawer of the search", () => showMatches(workspace.root)],
    ["a Chapter", () => userEvent.click(workspace.button(CHAPTER_B))],
    ["a collapse", () => click("[data-assistant-toggle]")],
  ];
  const seen: unknown[] = [];
  for (const [name, close] of closes) {
    if (drawer()?.dataset.manuscriptDrawer !== "assistant") await click("[data-replacement-each]");
    await expect.poll(() => drawer()?.dataset.manuscriptDrawer).toBe("assistant");
    // Only one drawer shows.
    expect(document.querySelectorAll("[data-manuscript-drawer]").length).toBe(1);
    await close();
    await expect.poll(() => [name, drawer()?.dataset.manuscriptDrawer]).not.toEqual([name, "assistant"]);
    seen.push([name, drawer()?.dataset.manuscriptDrawer]);
  }
  expect(seen).toEqual(closes.map(([name]) => [name, name === "the drawer of the search" ? "tree" : undefined]));
});

it("closes at the press of its button, and the manuscript changes", async () => {
  const workspace = await opensDrawer();
  await userEvent.click(drawer()!.querySelector("[data-replacement-press]")!);
  expect(drawer()).toBeNull();
  await expect.poll(() => [line(), count(workspace, REPLACE)]).toEqual(["已替换 3 处。", 1]);
  await rests(workspace);
});

it("keeps the manuscript at ⌘Z in the drawer, and a choice is no act of ⌘Z (point 7 of the drawer)", async () => {
  const workspace = await startCard();
  await end(2);
  await userEvent.keyboard("又");
  await rests(workspace);
  await click("[data-replacement-each]");
  await expect.poll(() => places().length).toBe(4);
  await presses(0, "换");
  await expect.poll(() => count(workspace, CHOOSE)).toBe(1);
  expect(drawer()!.contains(document.activeElement)).toBe(true);
  await undo();
  expect([body(workspace), foot()]).toEqual([`${TEXT}又`, "要换 4 处，1 处不动替换 4 处"]);
  await userEvent.keyboard("{Escape}");
  await end(2);
  await undo();
  // The letter goes, and the choice stays.
  await expect.poll(() => [body(workspace), count(workspace, UNDO), controls().at(-1)]).toEqual([TEXT, 0, ["替换 4 处", true]]);
});

it("works with the keys, and gives the focus back to 逐处查看 (case 25)", async () => {
  await opensDrawer();
  expect(document.activeElement).toBe(element("[data-replacement-list]"));
  await userEvent.keyboard("{Tab}{Tab}");
  expect([document.activeElement, document.activeElement?.closest("[role=group]")?.getAttribute("aria-label"), document.activeElement?.getAttribute("aria-pressed")])
    .toEqual([placeButton(0, "换"), "小舟：换还是不换", "false"]);
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => foot()).toBe("要换 4 处，1 处不动替换 4 处");
  expect(document.activeElement).toBe(placeButton(0, "换"));
  await userEvent.keyboard("{Escape}");
  expect([drawer(), document.activeElement]).toEqual([null, each()]);
  expect(card()?.contains(document.activeElement)).toBe(true);
});
