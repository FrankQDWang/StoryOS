import { selectTreeChapter } from "../support/inline-chapter-creation.ts";
import { afterEach, expect, it } from "vitest";

import { updateClientSessionCookie } from "../support/browser-command-client.ts";
import { manuscriptIsEditable, MANUSCRIPT_EDITOR_SELECTOR } from "../support/manuscript-surface.ts";
import {
  appRoot,
  chapterButton,
  closeApplicationFrame,
  openApplicationFrame,
  openProjectWithChapters,
  typeIntoCurrent,
} from "../support/exact-dist-frame.ts";
import { searchManuscriptFor, showMatches, typeSearch } from "../support/manuscript-search.ts";
import { withoutNumber } from "../support/chapter-name.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TOKEN_A = "AlphaSearch";
const TOKEN_B = "BetaSearch";
// The text of Chapter A has text on each side of its match.
const TEXT_A = `前文${TOKEN_A}后文`;

afterEach(async () => {
  await closeApplicationFrame();
  await updateClientSessionCookie({ action: "clear" });
  document.body.replaceChildren();
});

async function search(frame: HTMLIFrameElement, query: string): Promise<Element> {
  const outcome = await searchManuscriptFor(appRoot(frame), query, 10_000);
  expect(outcome.getAttribute("data-search-outcome")).toBe("ready");
  return outcome;
}

function matchIdentities(matches: readonly Element[]): string[] {
  return matches.map((node) => [
    node.getAttribute("data-chapter-id"),
    node.getAttribute("data-block-id"),
    node.getAttribute("data-range-start"),
    node.getAttribute("data-range-end"),
  ].join(":"));
}

it("searches the manuscript with bounded Snapshot identity, with the open Chapter first", { timeout: 90_000 }, async () => {
  const frame = await openApplicationFrame("StoryOS exact-dist manuscript search");
  await openProjectWithChapters(frame, "Search Novel", ["Chapter A", "Chapter B"]);

  const root = appRoot(frame);
  await typeIntoCurrent(frame, TEXT_A);
  const chapterAId = chapterButton(root, "Chapter A")?.getAttribute("data-chapter-id");
  const chapterBId = chapterButton(root, "Chapter B")?.getAttribute("data-chapter-id");
  if (chapterAId === null || chapterAId === undefined
    || chapterBId === null || chapterBId === undefined) {
    throw new Error("the Chapter identity is missing");
  }
  await selectTreeChapter(root, chapterBId);
  await expect.poll(() => {
    const nextRoot = appRoot(frame);
    const editor = nextRoot.querySelector(MANUSCRIPT_EDITOR_SELECTOR);
    return withoutNumber(nextRoot.querySelector("h2")?.textContent) === "Chapter B"
      && editor !== null
      && manuscriptIsEditable(editor);
  }, { timeout: 15_000 }).toBe(true);
  await typeIntoCurrent(frame, TOKEN_B);

  // The search is in the whole manuscript, and 逐处查看 shows each match.
  const currentHit = await search(frame, TOKEN_B);
  expect(currentHit.getAttribute("data-search-count")).toBe("1");
  expect(currentHit.getAttribute("data-search-completeness")).toBe("complete");
  expect(currentHit.getAttribute("data-search-lag")).toBe("0");
  expect(currentHit.getAttribute("data-search-snapshot-id")).toMatch(UUID);
  expect(currentHit.getAttribute("data-search-watermark")).toMatch(/^[1-9][0-9]*$/);
  const [currentMatch] = await showMatches(appRoot(frame));
  expect({ line: appRoot(frame).querySelector("[data-search-status]")?.textContent,
    group: appRoot(frame).querySelector("[data-search-heading]")?.textContent }).toEqual({ line: "1 章，1 处", group: "第2章 Chapter B1 处" });
  expect(currentMatch?.getAttribute("data-chapter-id")).toBe(chapterBId);
  expect(currentMatch?.getAttribute("data-block-id")).toMatch(UUID);
  expect(currentMatch?.getAttribute("data-range-start")).toBe("0");
  expect(currentMatch?.getAttribute("data-range-end")).toBe(String(TOKEN_B.length));

  // 全部替换 changes the text of the two Chapters, and one ⌘Z, here the row 撤销 of the menu, gives it back.
  await search(frame, "Search");
  expect(appRoot(frame).querySelector("[data-search-status]")?.textContent).toBe("2 章，2 处");
  const at = <Item extends Element>(selector: string) => appRoot(frame).querySelector<Item>(selector);
  const text = () => at(MANUSCRIPT_EDITOR_SELECTOR)?.textContent;
  at<HTMLButtonElement>("[data-replace-open]")?.click();
  await expect.poll(() => at("[data-replace-all]")).not.toBeNull();
  const field = at<HTMLInputElement>('[name="manuscript-replacement"]')!;
  typeSearch(field, "搜索");
  await expect.poll(() => at<HTMLButtonElement>("[data-replace-all]")?.disabled).toBe(false);
  at<HTMLButtonElement>("[data-replace-all]")?.click();
  await expect.poll(() => [text(), at("[data-search-status]")?.textContent, at("[data-search-outcome]")?.getAttribute("data-search-count")],
    { timeout: 10_000 }).toEqual(["Beta搜索", "已替换 2 处。", "0"]);
  expect((await search(frame, "Alpha搜索")).getAttribute("data-search-count")).toBe("1");
  at<HTMLButtonElement>("[data-manuscript-more]")?.click();
  await expect.poll(() => at('[data-menu-row="undo"]')).not.toBeNull();
  at<HTMLButtonElement>('[data-menu-row="undo"]')?.click();
  await expect.poll(text, { timeout: 10_000 }).toBe(TOKEN_B);
  // With 替换为 open, a row shows what the replacement does. The end of the search closes it.
  at<HTMLButtonElement>("[data-search-close]")?.click();
  await expect.poll(() => at("[data-replace-row]")).toBeNull();

  const manuscriptHit = await search(frame, TOKEN_A);
  expect(manuscriptHit.getAttribute("data-search-count")).toBe("1");
  const matches = await showMatches(appRoot(frame));
  const [result] = matches;
  expect(result?.getAttribute("data-chapter-id")).toBe(chapterAId);
  expect(matchIdentities(matches)).toHaveLength(1);
  // The row shows the text of the match, and a click selects the match in Chapter A, which the editor does not show.
  expect({ title: appRoot(frame).querySelector("[data-search-heading]")?.textContent,
    line: result?.querySelector("[data-search-text]")?.textContent, marked: result?.querySelector("mark")?.textContent })
    .toEqual({ title: "第1章 Chapter A1 处", line: TEXT_A, marked: TOKEN_A });
  result?.click();
  await expect.poll(() => ({ title: withoutNumber(appRoot(frame).querySelector("h2")?.textContent),
    selected: frame.contentWindow?.getSelection()?.toString() }), { timeout: 15_000 })
    .toEqual({ title: "Chapter A", selected: TOKEN_A });

  const none = await search(frame, "zzz-no-match");
  expect(none.getAttribute("data-search-count")).toBe("0");
  expect(none.getAttribute("data-search-completeness")).toBe("complete");
  expect(appRoot(frame).querySelector("[data-search-status]")?.textContent).toBe("没有找到“zzz-no-match”");
  // The cross closes the search.
  appRoot(frame).querySelector<HTMLButtonElement>("[data-search-close]")?.click();
  await expect.poll(() => appRoot(frame).querySelector(".tree-search-box")).toBeNull();

  const row = [...(frame.contentDocument?.querySelectorAll("li[data-chapter-id]") ?? [])]
    .find((item) => item.getAttribute("data-chapter-id") === chapterBId);
  row?.querySelector<HTMLButtonElement>("[data-chapter-menu]")?.click();
  await expect.poll(() => row?.querySelector("button[data-delete-chapter]")?.tagName).toBe("BUTTON");
  row?.querySelector<HTMLButtonElement>("button[data-delete-chapter]")?.click();
  await expect.poll(() =>
    row?.querySelector("button[data-confirm-delete-chapter]")?.tagName
  ).toBe("BUTTON");
  row?.querySelector<HTMLButtonElement>("button[data-confirm-delete-chapter]")?.click();
  await expect.poll(() => {
    const next = appRoot(frame);
    return next.querySelector("nav[aria-busy]") === null && next.querySelector(`[data-chapter-id="${chapterBId}"]`) === null
      && withoutNumber(next.querySelector("h2")?.textContent) === "Chapter A";
  }, { timeout: 15_000 }).toBe(true);

  const afterDelete = await search(frame, TOKEN_B);
  expect(afterDelete.getAttribute("data-search-count")).toBe("0");
  const stillA = await search(frame, TOKEN_A);
  expect(stillA.getAttribute("data-search-count")).toBe("1");
  expect((await showMatches(appRoot(frame)))[0]?.getAttribute("data-chapter-id")).toBe(chapterAId);
});
