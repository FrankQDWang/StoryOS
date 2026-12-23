import { expect, it } from "vitest";
import { page as testPage, userEvent } from "vitest/browser";

import { applyTrustedInput } from "../support/browser-command-client.ts";
import { AUTHOR_EDITS, CHAPTER_B, P, UNDO, openWorkspace } from "./chapter-arrival-harness.ts";
import { click, useDecisionPage, type Workspace } from "./decision-page.ts";
import { BLOCK, CHAPTER } from "./scenario.ts";

// Issue 2577: the ⋯ of the manuscript has 撤销 and 重做, with the effect of the keys.
useDecisionPage();

const MORE = "[data-manuscript-more]";
const element = (selector: string) => document.querySelector<HTMLElement>(selector);
const rows = () => [...document.querySelectorAll<HTMLButtonElement>("[data-manuscript-menu] [data-menu-row]")]
  .map((row) => [row.textContent, !row.disabled]);
const menu = (undo: boolean, redo: boolean) => [["撤销⌘Z", undo], ["重做⇧⌘Z", redo]];
const choose = async (row: "undo" | "redo") => {
  await click(MORE);
  await click(`[data-manuscript-menu] [data-menu-row="${row}"]`);
};
const shows = async (undo: boolean, redo: boolean) => {
  await click(MORE);
  expect(rows()).toEqual(menu(undo, redo));
  await userEvent.keyboard("{Escape}");
  expect([element("[data-manuscript-menu]"), document.activeElement]).toEqual([null, element(MORE)]);
};
const saved = async (workspace: Workspace, text: string) => {
  await expect.poll(() => [workspace.shown().body, workspace.server.texts[CHAPTER]!.body, workspace.saveState()])
    .toEqual([text, text, "saved"]);
};
const start = (prepare: (server: Workspace["server"]) => void = () => {}) => openWorkspace((server) => {
  Object.assign(server, { acceptEdits: true, undoEdits: true });
  prepare(server);
});
const typeAtEnd = async (text: string) => {
  await applyTrustedInput({ operation: "click_block_end", block: 0 });
  await userEvent.keyboard(text);
};

it("stands at the top right of the manuscript column, also after a scroll, and shows its name at hover", async () => {
  await testPage.viewport(1440, 800);
  await start((server) => {
    const blocks = Array.from({ length: 80 }, (_, at) => ({ text: `Line ${at}`,
      manuscript_block_id: at === 0 ? BLOCK : `018f0000-0000-7001-8000-0000002577${String(at).padStart(2, "0")}` }));
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: blocks.map((block) => block.text).join("\n") };
  });
  const panel = element(".editor-panel")!;
  const place = () => {
    const [box, column] = [element(MORE)!.getBoundingClientRect(), panel.getBoundingClientRect()];
    return { size: [box.width, box.height], top: box.top - column.top, right: Math.round(column.right - box.right) };
  };
  const expected = { size: [28, 28], top: 6, right: 14 };
  expect(place()).toEqual(expected);
  panel.scrollTop = 900;
  await new Promise(requestAnimationFrame);
  expect([panel.scrollTop, place()]).toEqual([900, expected]);
  await userEvent.hover(element(MORE)!);
  await expect.poll(() => element("[data-hover-name]")?.textContent).toBe("更多");
  await click(MORE);
  const [button, box] = [element(MORE)!, element("[data-manuscript-menu]")!].map((item) => item.getBoundingClientRect());
  expect([box!.width, box!.top - button!.bottom, box!.right - button!.right]).toEqual([172, 4, 0]);
  await click("[data-assistant-toggle]");
  expect(place()).toEqual(expected);
});

it("has the two rows disabled with no change, and a press on one does nothing", async () => {
  const workspace = await start();
  await click(MORE);
  expect(rows()).toEqual(menu(false, false));
  element('[data-manuscript-menu] [data-menu-row="undo"]')!.click();
  await userEvent.keyboard("{Enter}");
  expect(rows()).toEqual(menu(false, false));
  expect(workspace.server.requests.filter((name) => name === UNDO || name === AUTHOR_EDITS)).toEqual([]);
});

it("takes the typed text back at the press and gives it again, and the author types on", async () => {
  const workspace = await start();
  await typeAtEnd("abc");
  await shows(true, false);
  workspace.server.silent = (name) => name.startsWith("POST");
  await choose("undo");
  expect([workspace.shown().body, element("[data-manuscript-menu]"), document.activeElement === workspace.editor()])
    .toEqual(["Base", null, true]);
  workspace.server.silent = () => false;
  await shows(false, true);
  await click(MORE);
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await userEvent.keyboard("d");
  await expect.poll(() => workspace.shown().body).toBe("Baseabcd");
  await shows(true, false);
});

it("takes a rename back through the Server, and the caret stays", async () => {
  const workspace = await start();
  await applyTrustedInput({ operation: "click_block_start", block: 0 });
  await userEvent.keyboard("{ArrowRight}");
  await click(`[data-chapter-menu="${CHAPTER_B}"]`);
  await click('[data-menu-row="rename"]');
  await userEvent.keyboard("{End}!{Enter}");
  await expect.poll(() => [workspace.server.answered.includes(`PATCH ${P}/chapters/${CHAPTER_B}`),
    workspace.button(CHAPTER_B).textContent]).toEqual([true, "Chapter B!"]);
  await choose("undo");
  await expect.poll(() => workspace.button(CHAPTER_B).textContent).toBe("Chapter B");
  await userEvent.keyboard("x");
  await saved(workspace, "Bxase");
});

it("has 撤销 for a save from before the load, and not for an undo of the page", async () => {
  const workspace = await start((server) => { server.compensates = false; });
  await typeAtEnd("a");
  await saved(workspace, "Basea");
  await choose("undo");
  await saved(workspace, "Base");
  await shows(false, true);
  await workspace.reload();
  await shows(true, false);
});

it("leaves the undo key to the open menu", async () => {
  const workspace = await start();
  await typeAtEnd("a");
  await saved(workspace, "Basea");
  await click(MORE);
  await userEvent.keyboard("{Meta>}z{/Meta}");
  expect([workspace.shown().body, rows()]).toEqual(["Basea", menu(true, false)]);
});
