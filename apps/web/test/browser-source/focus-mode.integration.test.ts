import { afterEach, beforeEach, expect, it } from "vitest";
import { page as browser, userEvent } from "vitest/browser";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import { editsProject } from "../../src/project-edit-lock.ts";
import { clearDraftReferences, draftEntries } from "../../src/selection-reference-draft.ts";
import { useWorkspaceColumns, type WorkspaceColumns } from "../../src/workspace-columns.ts";
import "../support/short-poll.ts";
import { CHAPTER_B, P, openWorkspace } from "./chapter-arrival-harness.ts";
import { FIRST_PART, ONE, SCOPE, askNewVersion, cards, click, element, suggest, useDecisionPage } from "./decision-page.ts";
import { editInOtherTab } from "./other-page-lock.ts";
import { withActEnvironment } from "./proposal-display-harness.ts";
import { BLOCK, CHAPTER, PROJECT, jsonResponse } from "./scenario.ts";

// docs/design/ui-standards.md, "Workspace": 专注模式 shows only the manuscript (#2753).
useDecisionPage();
beforeEach(async () => {
  await browser.viewport(1440, 860);
  clearDraftReferences(SCOPE, draftEntries(SCOPE).map((entry) => entry.key));
});

type Server = Awaited<ReturnType<typeof openWorkspace>>["server"];
const LINE = "江上的雾一直没有散，渡口的人都在等那条迟到的船。";
const start = (prepare: (server: Server) => void = () => {}, options: { editable?: boolean } = {}) =>
  openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, undoEdits: true, deleteChapter: true, sessionBases: true, assistance: true });
    server.routes.set(`GET ${P}/skills`, () => jsonResponse({ ...skillsFixture, project_scope: SCOPE }));
    prepare(server);
  }, options);
const button = () => element<HTMLButtonElement>("[data-focus-mode-toggle]")!;
const shows = (selector: string) => element(selector)?.checkVisibility({ visibilityProperty: true }) ?? false;
/** What shows: the tree and its button, the assistant and its button, and the dividers. */
const view = () => [["tree", '[data-chapter-title]'], ["tree button", "[data-tree-toggle]"], ["assistant", "[name=assistant-message]"],
  ["assistant button", "[data-assistant-toggle]"], ["tree divider", '[data-column-divider="tree"]'],
  ["assistant divider", '[data-column-divider="assistant"]']].filter(([, selector]) => shows(selector!)).map(([name]) => name);
const state = () => [button().ariaLabel, ...view()];
const [TREE, ASSISTANT] = [["tree", "tree button"], ["assistant", "assistant button"]];
const USUAL = ["专注模式", ...TREE, ...ASSISTANT, "tree divider", "assistant divider"];
const ONLY_TEXT = ["退出专注模式"];
const WITH_ASSISTANT = ["退出专注模式", ...ASSISTANT, "assistant divider"];
const WITH_TREE = ["退出专注模式", ...TREE, "tree divider"];
const manuscript = () => element("[data-manuscript-editor]")!;
const card = () => element("[data-selection-card]");
const enter = async () => {
  await userEvent.click(button());
  expect(state()).toEqual(ONLY_TEXT);
};
/** Selects two characters of the first paragraph with the keyboard, and waits for the card. */
const selectText = async () => {
  manuscript().focus();
  await userEvent.keyboard("{Shift}");
  const text = manuscript().querySelector(":scope > p")!.firstChild!;
  getSelection()!.setBaseAndExtent(text, 1, text, 3);
  await expect.poll(card).not.toBeNull();
};
const findsKey = "{Meta>}{Shift>}f{/Shift}{/Meta}";

it("shows only the manuscript, and keeps the caret and the text at the top of the view", async () => {
  await start((server) => {
    const blocks = Array.from({ length: 40 }, (_, index) => ({ text: LINE.repeat(4),
      manuscript_block_id: index === 0 ? BLOCK : `018f0000-0000-7001-8000-0000002753${String(index).padStart(2, "0")}` }));
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: blocks.map(({ text }) => text).join("\n") };
  });
  expect(state()).toEqual(USUAL);
  const panel = element(".editor-panel")!;
  const paragraph = manuscript().querySelectorAll(":scope > p")[20]!;
  manuscript().focus();
  getSelection()!.setBaseAndExtent(paragraph.firstChild!, 60, paragraph.firstChild!, 60);
  // The third line of the paragraph is at the top of the view.
  const line = document.createRange();
  line.setStart(paragraph.firstChild!, 60);
  line.setEnd(paragraph.firstChild!, 61);
  const top = () => line.getBoundingClientRect().top - panel.getBoundingClientRect().top;
  panel.scrollTop += top();
  const place = () => [document.activeElement === manuscript(), getSelection()!.anchorNode === paragraph.firstChild, getSelection()!.anchorOffset];
  const before = top();
  await enter();
  const lineHeight = Number.parseFloat(getComputedStyle(paragraph).lineHeight);
  expect([place(), Math.abs(top() - before) <= lineHeight]).toEqual([[true, true, 60], true]);
  expect([shows(".editor-panel h2"), shows("[data-chapter-count]"), shows("[data-manuscript-more]"), shows(".paragraph-rail")])
    .toEqual([true, true, true, true]);
  await userEvent.click(button());
  expect([state(), place(), Math.abs(top() - before) <= lineHeight, localStorage.getItem("column_widths")])
    .toEqual([USUAL, [true, true, 60], true, null]);
});

it("leaves at Esc only when nothing else uses the key", async () => {
  await start();
  await enter();
  const steps: Record<string, unknown[]> = {};
  const escape = async (name: string, open: () => unknown) => {
    const before = open() !== null;
    await userEvent.keyboard("{Escape}");
    steps[name] = [before, open() === null, button().ariaLabel];
  };
  await click("[data-manuscript-more]");
  await escape("menu", () => element("[data-manuscript-menu]"));
  await selectText();
  await escape("card", card);
  await userEvent.hover(element("[data-chapter-count]")!);
  await escape("count", () => element("[data-count-card]"));
  await userEvent.click(element(".chapter-title h2 > button")!);
  await escape("title", () => element(".chapter-title textarea"));
  expect(steps).toEqual(Object.fromEntries(["menu", "card", "count", "title"].map((name) => [name, [true, true, "退出专注模式"]])));

  manuscript().focus();
  const key = (init: KeyboardEventInit) => manuscript().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, ...init }));
  key({ isComposing: true });
  key({ keyCode: 229 });
  expect(state()).toEqual(ONLY_TEXT);
  await userEvent.keyboard("{Escape}");
  expect([state(), document.activeElement === manuscript()]).toEqual([USUAL, true]);
  await userEvent.keyboard("{Escape}");
  expect(state()).toEqual(USUAL);
});

it("closes the card of the ink drop at Esc with the caret in the text, and then leaves", async () => {
  await start();
  await enter();
  const row = () => element(".look-switch > [role=group]");
  await click("[data-look-switch]");
  expect(row()).not.toBeNull();
  manuscript().focus();
  await userEvent.keyboard("{Escape}");
  expect([row(), state(), document.activeElement?.ariaLabel]).toEqual([null, ONLY_TEXT, "外观"]);
  await userEvent.keyboard("{Escape}");
  expect(state()).toEqual(USUAL);
});

it("leaves at Esc from the message field, after the list of the Skills", async () => {
  await start();
  await enter();
  await selectText();
  await click("[data-add-selection-reference]");
  await expect.poll(state).toEqual(WITH_ASSISTANT);
  await userEvent.click(element("[name=assistant-message]")!);
  await userEvent.keyboard("/");
  await expect.poll(() => element("[data-skill-picker]")).not.toBeNull();
  await userEvent.keyboard("{Escape}");
  expect([element("[data-skill-picker]"), state()]).toEqual([null, WITH_ASSISTANT]);
  await userEvent.keyboard("{Escape}");
  expect(state()).toEqual(USUAL);
});

it.each([
  ["添加到对话", () => click("[data-add-selection-reference]")],
  ["a Skill", () => click("[data-selection-skill]")],
  ["a send", async () => {
    await userEvent.fill(element<HTMLInputElement>('input[name="selection-card-message"]')!, "短一点");
    await userEvent.keyboard("{Enter}");
  }],
] as const)("opens the assistant for %s of the card, and its button hides it again", async (_name, choose) => {
  await start((server) => { server.acceptRuns = server.admitRuns = true; });
  await enter();
  await selectText();
  expect(state()).toEqual(ONLY_TEXT);
  await choose();
  await expect.poll(state).toEqual(WITH_ASSISTANT);
  await click("[data-assistant-toggle]");
  expect([state(), document.activeElement === button()]).toEqual([ONLY_TEXT, true]);
  await userEvent.click(button());
  expect(state()).toEqual(USUAL);
});

it("opens nothing when the assistant works, proposes a change, and ends, and the candidate takes 接受", async () => {
  const workspace = await start((server) => {
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks: [{ manuscript_block_id: BLOCK, text: "Base" }] };
    suggest(server, ONE);
  });
  const { server } = workspace;
  await expect.poll(cards).toEqual([FIRST_PART.operation_id]);
  const answers = await askNewVersion(workspace);
  await enter();
  const states: Record<string, unknown> = {};
  server.run = { ...server.run!, run_preview: { answer_text: "我先看渡口。", change_texts: ["短一点。"] } };
  server.watch.last.send(server.run);
  await expect.poll(() => element("[data-run-preview-change]")?.textContent).toBe("短一点。");
  states.works = state();
  await answers("Shorter.");
  await expect.poll(() => element(".block-proposal-text")?.textContent).toBe("Shorter.");
  states.ends = state();
  await click("[data-proposal-accept]");
  await expect.poll(() => manuscript().querySelector(":scope > p")?.textContent).toBe("Shorter.");
  states.accepts = state();
  expect(states).toEqual({ works: ONLY_TEXT, ends: ONLY_TEXT, accepts: ONLY_TEXT });
});

it("gives back the columns that showed before, and the assistant that opened in the mode", async () => {
  await start();
  await click("[data-tree-toggle]");
  await click("[data-assistant-toggle]");
  const folded = ["专注模式", "tree button", "assistant button"];
  expect(state()).toEqual(folded);
  await enter();
  await userEvent.keyboard("{Escape}");
  expect(state()).toEqual(folded);
  await enter();
  await selectText();
  await click("[data-add-selection-reference]");
  await expect.poll(state).toEqual(WITH_ASSISTANT);
  await userEvent.click(button());
  expect(state()).toEqual(["专注模式", "tree button", ...ASSISTANT, "assistant divider"]);
});

it("opens the tree for ⌘⇧F, and hides it when the search closes", async () => {
  await start();
  await click("[data-tree-toggle]");
  await enter();
  await userEvent.keyboard(findsKey);
  const field = () => element<HTMLInputElement>('[name="manuscript-search-query"]');
  expect([state(), document.activeElement === field()]).toEqual([["退出专注模式", "tree", "tree divider"], true]);
  await userEvent.keyboard("{Escape}");
  expect([field(), state(), document.activeElement === button()]).toEqual([null, ONLY_TEXT, true]);
  await userEvent.keyboard("{Escape}");
  expect(state()).toEqual(["专注模式", "tree button", ...ASSISTANT, "assistant divider"]);
});

it("saves the field of a title in the tree that goes away, and opens the tree for its failure", async () => {
  const rename = `PATCH ${P}/chapters/${CHAPTER_B}`;
  let refuses = () => {};
  const { server } = await start((prepared) => {
    prepared.routes.set(rename, () => new Promise<Response>((resolve) => {
      refuses = () => { resolve(jsonResponse({ effect: { kind: "refused", reason: "invalid_title" } })); };
    }));
  });
  await click(`[data-chapter-menu="${CHAPTER_B}"]`);
  await click('[data-menu-row="rename"]');
  await userEvent.keyboard("新的一章");
  await enter();
  expect(document.activeElement).toBe(button());
  await expect.poll(() => server.requests.includes(rename)).toBe(true);
  refuses();
  await expect.poll(state).toEqual(WITH_TREE);
  expect(element("[data-rename-chapter-error]")?.textContent).toBe("无法重命名章节。");
});

it("stays through ⌘Z that opens another Chapter, and a page load gives the usual view", async () => {
  const workspace = await start();
  for (const row of [`[data-chapter-menu="${CHAPTER}"]`, '[data-menu-row="delete"]', "[data-confirm-delete-chapter]"]) await click(row);
  await workspace.opened("Chapter B");
  await enter();
  manuscript().focus();
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await workspace.opened("Chapter A");
  expect(state()).toEqual(ONLY_TEXT);
  await workspace.reload();
  await expect.poll(state).toEqual(USUAL);
});

it("starts each Project with the usual view", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  let columns: WorkspaceColumns;
  function Columns({ project }: { project: string }) {
    columns = useWorkspaceColumns(project);
    return null;
  }
  const draw = (project: string) => withActEnvironment(async () => { await act(async () => { root.render(createElement(Columns, { project })); }); });
  await draw("one");
  await withActEnvironment(async () => { await act(async () => { columns.toggleFocusMode(); }); });
  expect(columns!.open).toEqual({ tree: false, assistant: false, focusMode: true });
  await draw("two");
  await draw("one");
  expect(columns!.open).toEqual({ tree: true, assistant: true, focusMode: false });
  await withActEnvironment(async () => { await act(async () => { root.unmount(); }); });
  host.remove();
});

let closeOtherTab = () => {};
afterEach(async () => {
  closeOtherTab();
  window.dispatchEvent(new Event("focus"));
  await expect.poll(() => editsProject(PROJECT)).toBe(true);
});
it("works in a tab that does not edit, and the line of the tab stays", async () => {
  closeOtherTab = await editInOtherTab(PROJECT);
  await start(() => {}, { editable: false });
  await expect.poll(() => shows("[data-read-only-line]")).toBe(true);
  await enter();
  expect(shows("[data-read-only-line]")).toBe(true);
  await userEvent.keyboard("{Escape}");
  expect(state()).toEqual(USUAL);
});
