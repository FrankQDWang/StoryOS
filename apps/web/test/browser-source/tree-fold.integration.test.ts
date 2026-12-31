import { beforeAll, beforeEach, expect, it } from "vitest";
import { page as browser, userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { CHAPTER_B, P, openWorkspace, searchMatch, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { click, element } from "./decision-page.ts";
import { BLOCK, CHAPTER, jsonResponse } from "./scenario.ts";

// docs/design/ui-standards.md, "Workspace": the button of the tree folds it to a rail (#2753).
useArrivalWorkspace();
beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});
beforeEach(async () => { await browser.viewport(1440, 860); });

type Server = Awaited<ReturnType<typeof openWorkspace>>["server"];
const RENAME = `PATCH ${P}/chapters/${CHAPTER_B}`;
const start = (prepare: (server: Server) => void = () => {}) => openWorkspace((server) => {
  Object.assign(server, { acceptEdits: true, undoEdits: true, deleteChapter: true, sessionBases: true });
  prepare(server);
});
const toggle = () => element("[data-tree-toggle]")!;
const row = () => element(`[data-chapter-title][data-chapter-id="${CHAPTER_B}"]`);
/** The name of the button, and if the tree, its foot, and its divider show. */
const tree = () => [toggle().ariaLabel, row()?.checkVisibility() ?? false, element("[data-export-entry]")!.checkVisibility(),
  element('[data-column-divider="tree"]') !== null];
const [OPEN, FOLDED] = [["收起目录", true, true, true], ["展开目录", false, false, false]];
const searchField = () => element<HTMLInputElement>('[name="manuscript-search-query"]');
const findsKey = "{Meta>}{Shift>}f{/Shift}{/Meta}";
const beginRename = async (typed: string) => {
  await click(`[data-chapter-menu="${CHAPTER_B}"]`);
  await click('[data-menu-row="rename"]');
  await userEvent.keyboard(typed);
};

it("folds and opens the tree at the press, and a folded tree takes no focus", async () => {
  await start();
  expect(tree()).toEqual(OPEN);
  await userEvent.click(toggle());
  expect([tree(), document.activeElement === toggle()]).toEqual([FOLDED, true]);
  await userEvent.keyboard("{Tab}");
  expect(document.activeElement!.closest(".tree-panel")).toBeNull();
  toggle().focus();
  await userEvent.keyboard("{Enter}");
  expect([tree(), document.activeElement === toggle(), localStorage.getItem("column_widths")]).toEqual([OPEN, true, null]);
});

it("saves the field of a title at the press, and opens again for its failure", async () => {
  let refuses = () => {};
  const { server } = await start((prepared) => {
    prepared.routes.set(RENAME, () => new Promise<Response>((resolve) => {
      refuses = () => { resolve(jsonResponse({ effect: { kind: "refused", reason: "invalid_title" } })); };
    }));
  });
  await beginRename("新的一章");
  await userEvent.click(toggle());
  await expect.poll(() => server.requests.includes(RENAME)).toBe(true);
  expect(tree()).toEqual(FOLDED);
  refuses();
  await expect.poll(tree).toEqual(["收起目录", false, true, true]);
  expect([element("[data-rename-chapter-error]")?.textContent, element<HTMLInputElement>("[data-rename-chapter] input")?.value])
    .toEqual(["无法重命名章节。", "新的一章"]);
});

it("opens for ⌘⇧F, and 专注模式 closes the drawer and keeps the search", async () => {
  await start((server) => { server.search = [searchMatch(CHAPTER, BLOCK, 0, 1)]; });
  await userEvent.click(toggle());
  await userEvent.keyboard(findsKey);
  await userEvent.keyboard("a");
  await expect.poll(() => element("[data-search-each]")).not.toBeNull();
  await click("[data-search-each]");
  expect([tree()[0], element("[data-manuscript-drawer]") !== null]).toEqual(["收起目录", true]);
  // The dim layer of the drawer covers the button for the pointer.
  element("[data-focus-mode-toggle]")!.focus();
  await userEvent.keyboard("{Enter}");
  expect([searchField()!.checkVisibility(), element("[data-manuscript-drawer]")]).toEqual([false, null]);
  await userEvent.keyboard(findsKey);
  const input = searchField()!;
  expect([tree()[0], document.activeElement === input, input.value, input.selectionStart, input.selectionEnd,
    element("[data-search-status]")?.textContent]).toEqual(["收起目录", true, "a", 0, 1, "1 章，1 处"]);
});
