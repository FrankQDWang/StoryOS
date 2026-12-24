import { expect, it } from "vitest";
import { page as testPage, userEvent } from "vitest/browser";

import { applyTrustedInput } from "../support/browser-command-client.ts";
import { AUTHOR_EDITS, CHALLENGE, CHAPTER_B, P, UNDO, openProposals, openWorkspace } from "./chapter-arrival-harness.ts";
import { FIRST_PART, ONE, ROUTES, SECOND, THIRD, cards, click, suggest, useDecisionPage, type Workspace } from "./decision-page.ts";
import { BLOCK, CHAPTER } from "./scenario.ts";

// Issue 2577: the ⋯ of the manuscript has 撤销 and 重做, with the effect of the keys.
useDecisionPage();

const MORE = "[data-manuscript-more]";
const element = (selector: string) => document.querySelector<HTMLElement>(selector);
const rows = () => [...document.querySelectorAll<HTMLButtonElement>("[data-manuscript-menu] [data-menu-row]")]
  .map((row) => [row.textContent, !row.disabled]);
const menu = (undo: boolean, redo: boolean) => [["撤销⌘Z", undo], ["重做⇧⌘Z", redo]];
const follows = (undo: boolean, redo: boolean) => expect.poll(rows).toEqual(menu(undo, redo));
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
const RENAME_B = `PATCH ${P}/chapters/${CHAPTER_B}`;
const rename = async () => {
  await click(`[data-chapter-menu="${CHAPTER_B}"]`);
  await click('[data-menu-row="rename"]');
  await userEvent.keyboard("{End}!{Enter}");
};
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
  await choose("redo");
  await userEvent.keyboard("d");
  await expect.poll(() => workspace.shown().body).toBe("Baseabcd");
  await shows(true, false);
});

it.each([["{Enter}", "Base"], ["{ArrowDown}{Enter}", "Baseab"]])(
  "takes the row of %s when both rows are active", async (keys, text) => {
  const workspace = await start();
  await typeAtEnd("a");
  await applyTrustedInput({ operation: "click_block_start", block: 0 });
  await typeAtEnd("b");
  await choose("undo");
  expect(workspace.shown().body).toBe("Basea");
  await click(MORE);
  expect(rows()).toEqual(menu(true, true));
  await userEvent.keyboard(keys);
  expect(workspace.shown().body).toBe(text);
});

it("shows the arrow of each row", async () => {
  await start();
  await click(MORE);
  expect(["undo", "redo"].map((row) => {
    const box = element(`[data-menu-row="${row}"] svg`)!.getBoundingClientRect();
    return [box.width, box.height, element(`[data-menu-row="${row}"] path`)!.getAttribute("d")];
  })).toEqual([[15, 15, "M5.5 2 2.5 5l3 3 M2.5 5h7a4 4 0 0 1 0 8H6.5"],
    [15, 15, "M10.5 2l3 3-3 3 M13.5 5h-7a4 4 0 0 0 0 8h3"]]);
});

it("has 撤销 disabled directly after the undo of a saved text, with no action before it", async () => {
  const workspace = await start();
  await typeAtEnd("a");
  await saved(workspace, "Basea");
  workspace.server.hold(AUTHOR_EDITS);
  await choose("undo");
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  await click(MORE);
  expect(rows()).toEqual(menu(false, true));
  workspace.server.release(AUTHOR_EDITS);
  await saved(workspace, "Base");
  await new Promise(requestAnimationFrame);
  expect(rows()).toEqual(menu(false, true));
});

it("has 撤销 disabled after a letter and its deletion, with no action before them", async () => {
  const workspace = await start();
  await typeAtEnd("a");
  await saved(workspace, "Basea");
  await userEvent.keyboard("{Backspace}");
  await saved(workspace, "Base");
  await shows(false, false);
});

it("follows the state in an open menu", async () => {
  const workspace = await start();
  await rename();
  await expect.poll(() => workspace.button(CHAPTER_B).textContent).toBe("Chapter B!");
  await click(MORE);
  await follows(true, false);
  await userEvent.keyboard("{Escape}");
  workspace.server.hold(UNDO);
  await choose("undo");
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  // The Author Undo runs, so a press does nothing.
  await click(MORE);
  await follows(false, false);
  workspace.server.release(UNDO);
  await expect.poll(() => workspace.button(CHAPTER_B).textContent).toBe("Chapter B");
  await userEvent.keyboard("{Escape}");
  await typeAtEnd("a");
  await saved(workspace, "Basea");
  // A command runs, so a press does nothing. Its answer comes under the open menu.
  workspace.server.hold(RENAME_B);
  await rename();
  await expect.poll(() => workspace.server.isHeld(RENAME_B)).toBe(true);
  await click(MORE);
  await follows(false, false);
  workspace.server.release(RENAME_B);
  await follows(true, false);
});

it("disables the rows of an open menu when the editor stops its input", async () => {
  const workspace = await start();
  await typeAtEnd("a");
  await saved(workspace, "Basea");
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready()]).toEqual(["Chapter B", false]);
  await workspace.copy(CHAPTER);
  // The Chapter arrives with its step. Then the Server refuses the Challenge of the switch.
  workspace.server.hold(CHALLENGE);
  await userEvent.click(workspace.button(CHAPTER));
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready()]).toEqual(["Chapter A", true]);
  await click(MORE);
  await follows(true, false);
  await expect.poll(() => workspace.server.isHeld(CHALLENGE)).toBe(true);
  workspace.server.limited = true;
  workspace.server.release(CHALLENGE);
  await expect.poll(() => workspace.shown().editable).toBe(false);
  await follows(false, false);
});

it("keeps the selected words after a choice, and gives the focus to the manuscript from the assistant", async () => {
  const workspace = await start((server) => { server.assistance = true; });
  await typeAtEnd("a");
  await applyTrustedInput({ operation: "click_block_start", block: 0 });
  await userEvent.keyboard("b{Shift>}{ArrowRight}{ArrowRight}{/Shift}");
  expect(getSelection()!.toString()).toBe("Ba");
  await click(MORE);
  await userEvent.keyboard("{Escape}");
  await click('textarea[name="assistant-message"]');
  await choose("undo");
  expect([workspace.shown().body, document.activeElement === workspace.editor()]).toEqual(["Basea", true]);
  await userEvent.keyboard("x");
  await expect.poll(() => workspace.shown().body).toBe("xBasea");
});

it.each([["the key", () => userEvent.keyboard("{Meta>}z{/Meta}")], ["the menu", () => choose("undo")]] as const)(
  "puts the next letter at the end of the paragraph that an undo through the Server changed, by %s", async (_name, press) => {
  const workspace = await start((server) => {
    const blocks = [[BLOCK, "One two"], [SECOND, "Second"]].map(([id, text]) => ({ manuscript_block_id: id!, text: text! }));
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: "One two\nSecond" };
  });
  await applyTrustedInput({ operation: "click_block_end", block: 1 });
  await userEvent.keyboard("a");
  await saved(workspace, "One two\nSeconda");
  await workspace.reload();
  await applyTrustedInput({ operation: "click_block_start", block: 0 });
  await userEvent.keyboard("{Shift>}{ArrowRight}{ArrowRight}{ArrowRight}{/Shift}");
  await press();
  await saved(workspace, "One two\nSecond");
  await userEvent.keyboard("x");
  await expect.poll(() => workspace.shown().body).toBe("One two\nSecondx");
});

it("takes a rename back through the Server, and the caret stays", async () => {
  const workspace = await start();
  await applyTrustedInput({ operation: "click_block_start", block: 0 });
  await userEvent.keyboard("{ArrowRight}");
  await rename();
  await expect.poll(() => [workspace.server.answered.includes(RENAME_B),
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

it("has no 撤销 in another Chapter after an undo of the page that has no way back", async () => {
  // The fake Server makes no save a Compensation, so the page has no way back past the undo.
  const workspace = await start((server) => { server.compensates = false; });
  await typeAtEnd("a");
  await saved(workspace, "Basea");
  await choose("undo");
  await saved(workspace, "Base");
  await shows(false, true);
  // The action has no way back in each Chapter, so the row of another Chapter is disabled too.
  await userEvent.keyboard("{Escape}");
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().editable])
    .toEqual(["Chapter B", false, true]);
  await shows(false, false);
});

// Issue 2599: each of these ends starts the editor part again. `begins` holds the answer and gives the route of it.
it.each<[string, (workspace: Workspace) => Promise<string>, string, boolean]>([
  ["接受", async (workspace) => {
    suggest(workspace.server, ONE);
    await applyTrustedInput({ operation: "click_block_end", block: 1 });
    await userEvent.keyboard("v");
    await expect.poll(() => cards()).toEqual([FIRST_PART.operation_id]);
    workspace.server.hold(ROUTES.accept);
    await click("[data-proposal-accept]");
    return ROUTES.accept;
  }, "Chapter A", false],
  ["the undo of a new Chapter", async (workspace) => {
    await click("[data-add-chapter]");
    await click('[data-chapter-placement="append"]');
    await userEvent.keyboard("Chapter D{Enter}");
    await expect.poll(() => [workspace.shown().title, workspace.shown().editable, workspace.footer()]).toEqual(["Chapter D", true, ""]);
    workspace.server.hold(UNDO);
    await userEvent.keyboard("{Meta>}z{/Meta}");
    return UNDO;
  }, "Chapter A", false],
  ["a click on another Chapter", async (workspace) => {
    const read = `GET ${P}/chapters/${CHAPTER_B}`;
    workspace.server.hold(read);
    await userEvent.click(workspace.button(CHAPTER_B));
    return read;
  }, "Chapter B", false],
  ["the read of a later text of another tab", async (workspace) => {
    const read = `GET ${P}/chapters/${CHAPTER}`;
    workspace.server.editElsewhere(CHAPTER);
    workspace.server.hold(read);
    document.dispatchEvent(new Event("visibilitychange"));
    return read;
  }, "Chapter A", true],
])("keeps the open menu, with its focus, at the end of %s", async (_name, begins, title, newSession) => {
  const workspace = await start((server) => {
    Object.assign(server, { deleteChapter: true, sessionBases: newSession });
    // An edit of another tab in the fake Server is for a Chapter with one paragraph.
    if (newSession) return;
    const blocks = [[BLOCK, "Base"], [SECOND, "Second"]].map(([id, text]) => ({ manuscript_block_id: id!, text: text! }));
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: "Base\nSecond" };
  });
  await typeAtEnd("a");
  await expect.poll(() => workspace.saveState()).toBe("saved");
  const route = await begins(workspace);
  await expect.poll(() => workspace.server.isHeld(route)).toBe(true);
  const editor = workspace.editor();
  await click(MORE);
  const menuBox = element("[data-manuscript-menu]");
  expect(menuBox?.contains(document.activeElement)).toBe(true);
  workspace.server.release(route);
  await expect.poll(() => [workspace.editor() !== editor, workspace.shown().title, workspace.shown().editable, workspace.saveState()])
    .toEqual([true, title, true, "saved"]);
  // The rows show the state of the new editor. A new Editor Session of the fake Server has no action to take back.
  await follows(!newSession, false);
  expect([element("[data-manuscript-menu]") === menuBox, menuBox?.contains(document.activeElement)]).toEqual([true, true]);
  await userEvent.keyboard("{Escape}");
  expect([element("[data-manuscript-menu]"), document.activeElement]).toEqual([null, element(MORE)]);
});

// The card of the paragraph rail is in the editor part, so the new one starts with the state of the earlier one.
it("keeps the open card of the paragraph rail, at its place, at the end of 接受, until the pointer leaves it", async () => {
  const blocks = Array.from({ length: 40 }, (_, index) => ({ text: `Line ${index}`,
    manuscript_block_id: [BLOCK, SECOND][index] ?? `018f0000-0000-7001-8000-00000000d1${String(index).padStart(2, "0")}` }));
  const workspace = await start((server) => {
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: blocks.map((block) => block.text).join("\n") };
  });
  suggest(workspace.server, ONE);
  await applyTrustedInput({ operation: "click_block_end", block: 1 });
  await userEvent.keyboard("v");
  await expect.poll(() => cards()).toEqual([FIRST_PART.operation_id]);
  workspace.server.hold(ROUTES.accept);
  await click("[data-proposal-accept]");
  await expect.poll(() => workspace.server.isHeld(ROUTES.accept)).toBe(true);
  const editor = workspace.editor();
  const top = () => element("[data-paragraph-rail-card]")?.scrollTop;
  await userEvent.hover(element(".paragraph-rail-place")!);
  await expect.poll(top).toBe(0);
  element("[data-paragraph-rail-card]")!.scrollTop = 200;
  await new Promise(requestAnimationFrame);
  workspace.server.release(ROUTES.accept);
  const seen = new Set<number | undefined>();
  for (let after = 0; after < 5; after += workspace.editor() === editor ? 0 : 1) {
    seen.add(top());
    await new Promise(requestAnimationFrame);
  }
  expect([...seen]).toEqual([200]);
  await userEvent.hover(element(".editor-panel h2")!);
  await expect.poll(top).toBe(undefined);
  // The next opening starts at the row of the current paragraph.
  await userEvent.hover(element(".paragraph-rail-place")!);
  await expect.poll(top).toBe(0);
});

it("starts the card of the paragraph rail at the current paragraph of another Chapter", async () => {
  const lines = (first: number) => Array.from({ length: 40 }, (_, index) => ({ text: `Line ${index}`,
    manuscript_block_id: `018f0000-0000-7001-8000-00000000d${first + index}` }));
  const workspace = await start((server) => {
    for (const [chapter, first] of [[CHAPTER, 100], [CHAPTER_B, 200]] as const) {
      const blocks = lines(first);
      server.texts[chapter] = { ...server.texts[chapter]!, blocks, body: blocks.map((block) => block.text).join("\n") };
    }
  });
  const read = `GET ${P}/chapters/${CHAPTER_B}`;
  workspace.server.hold(read);
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => workspace.server.isHeld(read)).toBe(true);
  const editor = workspace.editor();
  const top = () => element("[data-paragraph-rail-card]")?.scrollTop;
  await userEvent.hover(element(".paragraph-rail-place")!);
  await expect.poll(top).toBe(0);
  element("[data-paragraph-rail-card]")!.scrollTop = 200;
  await new Promise(requestAnimationFrame);
  workspace.server.release(read);
  // The pointer stays at the rail, so the browser can open the card of the new Chapter again.
  const places = new Set<number | undefined>();
  for (let after = 0; after < 10; after += workspace.editor() === editor ? 0 : 1) {
    if (workspace.editor() !== editor) places.add(top());
    await new Promise(requestAnimationFrame);
  }
  expect([...places].filter((place) => place !== undefined && place !== 0)).toEqual([]);
  await expect.poll(() => [workspace.shown().title, workspace.shown().editable]).toEqual(["Chapter B", true]);
  await userEvent.hover(element(".editor-panel h2")!);
  await userEvent.hover(element(".paragraph-rail-place")!);
  await expect.poll(top).toBe(0);
});

it("has no row while an Author Undo runs, and while a step waits for the candidates", async () => {
  const workspace = await start((server) => {
    const blocks = [[BLOCK, "Base"], [SECOND, "Second"], [THIRD, "Third"]]
      .map(([id, text]) => ({ manuscript_block_id: id!, text: text! }));
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: "Base\nSecond\nThird" };
  });
  const { server } = workspace;
  const list = openProposals(CHAPTER);
  suggest(server, ONE);
  await applyTrustedInput({ operation: "click_block_end", block: 1 });
  await userEvent.keyboard("v");
  await expect.poll(() => cards()).toEqual([FIRST_PART.operation_id]);
  await userEvent.click(element(".block-proposal-text")!);
  await userEvent.keyboard("{End}y");
  await expect.poll(() => [workspace.saveState(), server.editRequests.at(-1)!.proposal_target != null]).toEqual(["saved", true]);
  await click("[data-proposal-accept]");
  // The card goes at the click. The editor takes input again after the end of 接受.
  await expect.poll(() => [cards(), workspace.saveState(), workspace.shown().editable]).toEqual([[], "saved", true]);
  await click(MORE);
  await follows(true, false);
  server.silent = (name) => name === list;
  await click('[data-manuscript-menu] [data-menu-row="undo"]');
  await expect.poll(() => [workspace.shown().body, workspace.footer()]).toEqual(["Base\nSecondv\nThird", ""]);
  await shows(false, false);
  // The text takes a letter. The page still does not know the candidate of the next step.
  await applyTrustedInput({ operation: "click_block_end", block: 2 });
  await userEvent.keyboard("z");
  await expect.poll(() => [workspace.saveState(), workspace.footer()]).toEqual(["saved", ""]);
  await shows(true, false);
  await choose("undo");
  await saved(workspace, "Base\nSecondv\nThird");
  await shows(false, true);
});

it("has no row until the tree shows the undo of a rename", async () => {
  const workspace = await start();
  const tree = `GET ${P}/manuscript/tree`;
  const titleB = () => element(`[data-chapter-id="${CHAPTER_B}"] [data-chapter-title]`)?.textContent;
  await typeAtEnd("a");
  await saved(workspace, "Basea");
  await rename();
  await expect.poll(() => [titleB(), workspace.saveState()]).toEqual(["Chapter B!", "saved"]);
  await click(MORE);
  await follows(true, false);
  workspace.server.hold(tree);
  await click('[data-manuscript-menu] [data-menu-row="undo"]');
  await expect.poll(() => workspace.server.isHeld(tree)).toBe(true);
  await shows(false, false);
  workspace.server.release(tree);
  await expect.poll(titleB).toBe("Chapter B");
  await click(MORE);
  await follows(true, false);
});

it("has 撤销 when the latest change is in another Chapter, and shows its sentence", async () => {
  const workspace = await start();
  await typeAtEnd("a");
  await saved(workspace, "Basea");
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().editable])
    .toEqual(["Chapter B", false, true]);
  await shows(true, false);
  await choose("undo");
  await expect.poll(() => workspace.shown().alert).toBe("无法撤销：最近的修改在《Chapter A》里，请先到那一章撤销。");
  await shows(true, false);
});

it("has 撤销 after a redo in another Chapter, and names that Chapter", async () => {
  const workspace = await start();
  await typeAtEnd("a");
  await saved(workspace, "Basea");
  await choose("undo");
  await saved(workspace, "Base");
  await choose("redo");
  await saved(workspace, "Basea");
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().editable])
    .toEqual(["Chapter B", false, true]);
  await shows(true, false);
  await choose("undo");
  await expect.poll(() => workspace.shown().alert).toBe("无法撤销：最近的修改在《Chapter A》里，请先到那一章撤销。");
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
