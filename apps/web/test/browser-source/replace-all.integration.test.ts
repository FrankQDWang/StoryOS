import { expect, it, onTestFinished, vi } from "vitest";
import { page as browser, userEvent } from "vitest/browser";

import { useManuscriptSearch } from "../../src/manuscript-search.tsx";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { searchManuscriptFor, showMatches } from "../support/manuscript-search.ts";
import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, REPLACE, SEARCH, SWITCH, UNDO, asksToStay, searchMatch } from "./chapter-arrival-harness.ts";
import { ONE, ROUTES, SECOND, THIRD, cards, click, element, useDecisionPage, type Server, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { BLOCK, CHAPTER } from "./scenario.ts";
import { body, count, eachFrame, end, opens, redo, rename, rests, serverText, start, undo } from "./undo-decision-page.ts";

// 全部替换 of the search (issue 2653). The paragraph `BLOCK` of Chapter A has the open suggestion of `start`.
useDecisionPage();
// The workspace calls it one time at each draw.
vi.mock("../../src/manuscript-search.tsx", { spy: true });

const DELETE = `DELETE ${P}/chapters/${CHAPTER}`;
const TEXT = "Base\n林舟来了\nThird";
const CHANGED = "Base\n林晚来了\nThird";
/** Chapter A has a match in its second paragraph, and Chapter B two matches. The search reads the texts of the Server. */
const named = (first = "Base", second = "林舟来了", other = "林舟和林舟") => (server: Server) => {
  server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: `${first}\n${second}\nThird`, blocks: [[BLOCK, first], [SECOND, second],
    [THIRD, "Third"]].map(([id, text]) => ({ manuscript_block_id: id!, text: text! })) };
  server.texts[CHAPTER_B] = { ...server.texts[CHAPTER_B]!, body: other };
  const open = (chapterId: string, blockId: string) => chapterId === CHAPTER && blockId === BLOCK && server.lists[CHAPTER] !== undefined;
  Object.defineProperty(server, "search", { get: () => {
    const query = server.searchQueries.at(-1)!;
    return Object.entries(server.texts).flatMap(([id, { blocks, body: text }]) => (blocks ?? [{ manuscript_block_id: BLOCK, text }])
      .flatMap((block) => [...block.text.matchAll(new RegExp(query, "g"))].map(({ index }) => searchMatch(id, block.manuscript_block_id,
        index, index + query.length, { before_text: block.text.slice(0, index), after_text: block.text.slice(index + query.length),
          open_suggestion: open(id, block.manuscript_block_id) }))));
  } });
};
/** The matches of the open drawer. */
const rows = () => [...document.querySelectorAll("[data-search-text]")].map((row) => row.textContent);
const matches = () => Number(element("[data-search-outcome]")?.dataset.searchCount);
const status = () => element("[data-search-status]")?.textContent;
const drawer = () => element("[data-manuscript-drawer]");
const all = () => element<HTMLButtonElement>("[data-replace-all]");
const field = () => element<HTMLInputElement>('[name="manuscript-replacement"]')!;
/** Searches 林舟, opens the field, and writes `text` in it. */
async function writes(workspace: Workspace, text = "林晚") {
  await searchManuscriptFor(workspace.root, "林舟");
  await click("[data-replace-open]");
  if (text !== "") await userEvent.keyboard(text);
}
const press = () => userEvent.click(all()!);
const applied = async (workspace: Workspace, text = CHANGED) => {
  await expect.poll(() => [body(workspace), serverText(workspace), count(workspace, REPLACE)]).toEqual([text, text, 1]);
  await rests(workspace);
};

it("shows the new words at each match before the act, and has its keys", async () => {
  const workspace = await start(ONE, named("林舟"));
  await searchManuscriptFor(workspace.root, "没有");
  expect([status(), element("[data-replace-open]"), element("[data-search-each]")]).toEqual(["没有找到“没有”", null, null]);
  await searchManuscriptFor(workspace.root, "林舟");
  await showMatches(workspace.root);
  expect([status(), rows(), drawer()?.querySelector("h2")?.textContent, drawer()?.querySelector("footer")])
    .toEqual(["2 章，4 处", ["林舟", "林舟来了", "林舟和林舟", "林舟和林舟"], "林舟", null]);
  await click("[data-replace-open]");
  await expect.poll(() => document.activeElement).toBe(field());
  expect([field().placeholder, element("[data-replace-open]"), all()!.disabled]).toEqual(["替换为", null, false]);
  await userEvent.keyboard("林舟");
  // The new words are the old ones.
  expect(all()!.disabled).toBe(true);
  await userEvent.keyboard("远{Enter}");
  // The paragraph with an open suggestion does not change.
  expect([all()!.disabled, rows()]).toEqual([false, ["林舟", "林舟林舟远来了", "林舟林舟远和林舟", "林舟和林舟林舟远"]]);
  expect([...document.querySelectorAll("[data-search-text] del, [data-search-text] mark")].slice(0, 3).map((part) => part.localName))
    .toEqual(["mark", "del", "mark"]);
  expect([drawer()?.querySelector("h2")?.textContent, drawer()?.querySelector("footer")?.textContent])
    .toEqual(["林舟 → 林舟远", "2 章，4 处全部替换"]);
  await userEvent.keyboard("{Tab}{Tab}");
  expect(document.activeElement).toBe(all());
  await userEvent.click(field());
  // The first Esc closes the drawer, and the focus stays in the field.
  await userEvent.keyboard("{Escape}");
  expect([drawer(), document.activeElement === field()]).toEqual([null, true]);
  await userEvent.keyboard("{Escape}");
  expect([field(), element("[data-replace-open]")?.textContent, document.activeElement?.getAttribute("name")])
    .toEqual([null, "替换", "manuscript-search-query"]);
  expect([body(workspace), count(workspace, REPLACE)]).toEqual([serverText(workspace), 0]);
  // The answer is not for the text in the field.
  await click("[data-replace-open]");
  workspace.holdPauses();
  await userEvent.click(element("[name=manuscript-search-query]")!);
  await userEvent.keyboard("{End}来");
  expect(all()!.disabled).toBe(true);
});

it("shows the act at the press, sends the letters before it first, and keeps the letters after it", async () => {
  const workspace = await start(ONE, named());
  const { server } = workspace;
  await writes(workspace);
  await end(1);
  await userEvent.keyboard("林舟");
  server.hold(REPLACE);
  // Two presses are one act.
  const button = all()!;
  button.click();
  button.click();
  await expect.poll(() => [body(workspace), status(), matches()]).toEqual(["Base\n林晚来了林晚\nThird", "已替换 3 处。", 0]);
  await expect.poll(() => server.isHeld(REPLACE)).toBe(true);
  expect(server.requests.filter((name) => name === AUTHOR_EDITS || name === REPLACE)).toEqual([AUTHOR_EDITS, REPLACE]);
  // A changed paragraph takes no input, and each other one does.
  await end(1);
  await userEvent.keyboard("x");
  await end(2);
  await userEvent.keyboard("!");
  await frames(3);
  expect(body(workspace)).toBe("Base\n林晚来了林晚\nThird!");
  const shows = eachFrame(() => body(workspace));
  server.release(REPLACE);
  await applied(workspace, "Base\n林晚来了林晚\nThird!");
  expect(shows()).toEqual(["Base\n林晚来了林晚\nThird!"]);
  expect([server.texts[CHAPTER_B]!.body, workspace.shown().alert]).toEqual(["林晚和林晚", undefined]);
});

it("changes the letters of a composition that is open at the press", async () => {
  const workspace = await start(ONE, named());
  await writes(workspace);
  await end(1);
  workspace.editor().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
  await userEvent.keyboard("林舟");
  all()!.click();
  await frames(3);
  expect([body(workspace), count(workspace, REPLACE)]).toEqual(["Base\n林舟来了林舟\nThird", 0]);
  workspace.editor().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "林舟" }));
  await applied(workspace, "Base\n林晚来了林晚\nThird");
});

it("gives the count of the Server when the list does not have each match", async () => {
  const workspace = await start(ONE, (server) => { named()(server); server.searchCompleteness = "truncated"; });
  await writes(workspace);
  workspace.server.hold(REPLACE);
  await press();
  await expect.poll(() => [body(workspace), status(), all()?.disabled]).toEqual([CHANGED, "至少 3 处", true]);
  workspace.server.release(REPLACE);
  await applied(workspace);
  await expect.poll(status).toBe("已替换 3 处。");
});

it("does the act from the foot of the drawer, which closes, and a double click takes nothing back", async () => {
  const workspace = await start(ONE, named());
  await writes(workspace);
  await showMatches(workspace.root);
  await userEvent.click(drawer()!.querySelector("[data-replace-all]")!);
  expect(drawer()).toBeNull();
  await applied(workspace);
  await click("[data-replace-undo]");
  await expect.poll(() => [body(workspace), all()?.disabled]).toEqual([TEXT, false]);
  // 撤销 comes to the place of 全部替换.
  await userEvent.dblClick(all()!);
  await expect.poll(() => [count(workspace, REPLACE), serverText(workspace)]).toEqual([2, CHANGED]);
  await rests(workspace);
  expect([body(workspace), status(), count(workspace, UNDO)]).toEqual([CHANGED, "已替换 3 处。", 1]);
});

it.each([["⌘Z", undo], ["撤销", () => click("[data-replace-undo]")]])("takes the whole act back with one %s", async (_name, takesBack) => {
  const workspace = await start(ONE, named());
  await writes(workspace);
  await press();
  await applied(workspace);
  await expect.poll(() => [status(), matches()]).toEqual(["已替换 3 处。", 0]);
  workspace.server.hold(UNDO);
  await takesBack();
  // The manuscript and the matches show it before the answer.
  await expect.poll(() => [body(workspace), status()]).toEqual([TEXT, "2 章，3 处"]);
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  workspace.server.release(UNDO);
  await expect.poll(() => [serverText(workspace), workspace.server.texts[CHAPTER_B]!.body, all()?.disabled]).toEqual([TEXT, "林舟和林舟", false]);
  await rests(workspace);
  expect([count(workspace, UNDO), workspace.shown().alert, matches()]).toEqual([1, undefined, 3]);
});

it("takes the act back before its answer, and ⇧⌘Z gives it again", async () => {
  const workspace = await start(ONE, named());
  const { server } = workspace;
  await writes(workspace);
  server.hold(REPLACE);
  await press();
  await expect.poll(() => body(workspace)).toBe(CHANGED);
  await undo();
  await expect.poll(() => body(workspace)).toBe(TEXT);
  await redo();
  await expect.poll(() => [body(workspace), status()]).toEqual([CHANGED, "已替换 3 处。"]);
  await undo();
  await expect.poll(() => body(workspace)).toBe(TEXT);
  const shows = eachFrame(() => body(workspace));
  server.release(REPLACE);
  await expect.poll(() => [count(workspace, UNDO), serverText(workspace)]).toEqual([1, TEXT]);
  await rests(workspace);
  expect(shows()).toEqual([TEXT]);
});

it("takes a later letter back before the act, and the count comes back at the letter", async () => {
  const workspace = await start(ONE, named());
  await writes(workspace);
  await press();
  await applied(workspace);
  await expect.poll(status).toBe("已替换 3 处。");
  await end(1);
  await userEvent.keyboard("x");
  await expect.poll(() => [body(workspace), status()]).toEqual(["Base\n林晚来了x\nThird", "没有找到“林舟”"]);
  await undo();
  await expect.poll(() => [body(workspace), status()]).toEqual([CHANGED, "没有找到“林舟”"]);
  await undo();
  await expect.poll(() => [body(workspace), serverText(workspace)]).toEqual([TEXT, TEXT]);
});

it("draws the workspace at a letter only to end the line of the act", async () => {
  const workspace = await start(ONE, named());
  const draws = vi.mocked(useManuscriptSearch).mock.calls;
  /** The draws at a letter while the save of the letter before it has no answer. */
  const ofLetter = async () => {
    workspace.server.hold(AUTHOR_EDITS);
    await end(1);
    await userEvent.keyboard("x");
    await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
    await frames(3);
    const before = draws.length;
    await userEvent.keyboard("x");
    await frames(3);
    return draws.length - before;
  };
  expect(await ofLetter()).toBe(0);
  workspace.server.release(AUTHOR_EDITS);
  await rests(workspace);
  await writes(workspace);
  await press();
  await expect.poll(status).toBe("已替换 3 处。");
  await rests(workspace);
  expect(await ofLetter()).toBe(0);
  expect(status()).toBe("没有找到“林舟”");
});

it.each(["{Enter}", " "])("gives the focus to 撤销 after a press of 全部替换 with the key %j, and to a field after 撤销", async (key) => {
  const workspace = await start(ONE, named());
  await writes(workspace);
  all()!.focus();
  await userEvent.keyboard(key);
  await applied(workspace);
  expect(document.activeElement).toBe(element("[data-replace-undo]"));
  await userEvent.keyboard(key);
  await expect.poll(() => [body(workspace), serverText(workspace)]).toEqual([TEXT, TEXT]);
  await rests(workspace);
  expect(document.activeElement).toBe(field());
  // From the foot of the drawer, and with 替换为 closed at the press of 撤销.
  await showMatches(workspace.root);
  const inDrawer = () => drawer()?.querySelector<HTMLButtonElement>("[data-replace-all]");
  // The button waits for the read of the matches after the Undo.
  await expect.poll(() => inDrawer()?.disabled).toBe(false);
  inDrawer()!.focus();
  await userEvent.keyboard(key);
  await expect.poll(() => document.activeElement).toBe(element("[data-replace-undo]"));
  field().focus();
  await userEvent.keyboard("{Escape}");
  element("[data-replace-undo]")!.focus();
  await userEvent.keyboard(key);
  await expect.poll(() => [body(workspace), serverText(workspace)]).toEqual([TEXT, TEXT]);
  await rests(workspace);
  expect([document.activeElement?.getAttribute("name"), drawer()]).toEqual(["manuscript-search-query", null]);
});

// With each match in the list, 撤销 comes at the press, so the next key events of the held Enter go to it. Else it comes with the
// count of the answer. A second call of `keyboard` lets the key go first, so the test holds it in one call.
it.each(["complete", "truncated"] as const)("takes the act back with ⌘Z directly after a press with a held Enter, which takes nothing back: %s",
  async (completeness) => {
    const workspace = await start(ONE, (server) => { named()(server); server.searchCompleteness = completeness; });
    await writes(workspace);
    all()!.focus();
    await userEvent.keyboard("{Enter>5/}");
    await expect.poll(() => document.activeElement?.matches("[data-replace-undo]")).toBe(true);
    await applied(workspace);
    expect([status(), count(workspace, UNDO)]).toEqual(["已替换 3 处。", 0]);
    await undo();
    await expect.poll(() => [body(workspace), serverText(workspace), field().value]).toEqual([TEXT, TEXT, "林晚"]);
  });

it("gives the focus to no field after a press with the pointer", async () => {
  const workspace = await start(ONE, named());
  await writes(workspace);
  await press();
  await applied(workspace);
  expect(document.activeElement).toBe(document.body);
  await click("[data-replace-undo]");
  await expect.poll(() => [body(workspace), serverText(workspace)]).toEqual([TEXT, TEXT]);
  // As with each ⌘Z, the caret is at the change.
  expect(document.activeElement).toBe(workspace.editor());
});

it("keeps a paragraph with an open suggestion, and tells the reason", async () => {
  const workspace = await start(ONE, named("林舟"));
  await writes(workspace);
  await press();
  await applied(workspace, "林舟\n林晚来了\nThird");
  const kept = () => element("[data-replace-kept]")?.textContent;
  await expect.poll(() => [status(), matches(), kept()])
    .toEqual(["已替换 3 处。", 1, "还有 1 处没换：那一段有待处理的建议，接受或拒绝之后可以再换。逐处查看"]);
  await showMatches(workspace.root);
  // ⌘Z with the focus in the drawer changes nothing in the manuscript.
  await undo();
  expect([rows(), body(workspace), count(workspace, UNDO)]).toEqual([["林舟"], "林舟\n林晚来了\nThird", 0]);
  await userEvent.keyboard("{Escape}");
  // 逐处查看 is at the count when the count is back.
  await end(1);
  await userEvent.keyboard("x");
  await expect.poll(() => [status(), all()?.disabled, kept(), document.querySelectorAll("[data-search-each]").length])
    .toEqual(["1 章，1 处", true, "还有 1 处没换：那一段有待处理的建议，接受或拒绝之后可以再换。", 1]);
  expect(cards()).toHaveLength(1);
  await click("[data-proposal-accept]");
  await expect.poll(() => serverText(workspace)).toEqual("First new.\n林晚来了x\nThird");
});

it("can be pressed after a rejection of the only suggestion, and not after the ⌘Z of it", async () => {
  const workspace = await start(ONE, named("林舟", "Second", "Beta"));
  await writes(workspace);
  expect([status(), all()?.disabled]).toEqual(["1 章，1 处", true]);
  await click("[data-proposal-reject]");
  await expect.poll(() => all()?.disabled).toBe(false);
  await end(1);
  await undo();
  await expect.poll(() => [cards().length, all()?.disabled]).toEqual([1, true]);
  await click("[data-proposal-reject]");
  await expect.poll(() => all()?.disabled).toBe(false);
  await press();
  await applied(workspace, "林晚\nSecond\nThird");
});

it.each([["accept", "First old.", "First new."], ["reject", "old 1", "new 1"]] as const)(
  "changes the paragraph of a decision (%s) with no answer at the press", async (decision, changed, decided) => {
    const workspace = await start(ONE, named("new 1", "new 2", "Beta"));
    const { server } = workspace;
    await searchManuscriptFor(workspace.root, "new");
    await click("[data-replace-open]");
    await userEvent.keyboard("old");
    server.hold(ROUTES[decision]);
    await click(`[data-proposal-${decision}]`);
    await expect.poll(() => server.isHeld(ROUTES[decision])).toBe(true);
    await press();
    await expect.poll(() => body(workspace)).toBe(`${changed}\nold 2\nThird`);
    await undo();
    await expect.poll(() => body(workspace)).toBe(`${decided}\nnew 2\nThird`);
    await redo();
    await expect.poll(() => body(workspace)).toBe(`${changed}\nold 2\nThird`);
    const shows = eachFrame(() => body(workspace));
    server.release(ROUTES[decision]);
    await applied(workspace, `${changed}\nold 2\nThird`);
    expect(shows()).toEqual([`${changed}\nold 2\nThird`]);
  });

it("keeps the matches of the press while the read after the act or after its ⌘Z fails", async () => {
  const workspace = await start(ONE, named());
  const { server } = workspace;
  const box = () => element(".tree-search-box")!;
  await writes(workspace);
  const fails = async (act: () => Promise<unknown>) => {
    server.refuse.add(SEARCH);
    const before = server.searchQueries.length;
    await act();
    await expect.poll(() => server.searchQueries.length).toBeGreaterThan(before);
    await rests(workspace);
    server.refuse.delete(SEARCH);
  };
  await fails(press);
  expect([status(), matches()]).toEqual(["已替换 3 处。", 0]);
  await userEvent.hover(workspace.editor());
  await userEvent.hover(box());
  await expect.poll(() => server.searchQueries.length).toBe(3);
  await fails(undo);
  expect([body(workspace), status(), matches()]).toEqual([TEXT, "2 章，3 处", 3]);
  await userEvent.hover(workspace.editor());
  await userEvent.hover(box());
  await expect.poll(() => all()?.disabled).toBe(false);
  expect([status(), matches()]).toEqual(["2 章，3 处", 3]);
});

it("leaves ⌘Z to a field in the drawer", async () => {
  const workspace = await start(ONE, named());
  await searchManuscriptFor(workspace.root, "林舟");
  await showMatches(workspace.root);
  const keeps = (target: Element) => target.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true, cancelable: true }));
  expect([keeps(drawer()!), keeps(drawer()!.appendChild(document.createElement("input")))]).toEqual([false, true]);
});

it("gives the count of an answer only to its own act", async () => {
  const workspace = await start(ONE, (server) => { named()(server); server.searchCompleteness = "truncated"; });
  const { server } = workspace;
  await writes(workspace);
  server.hold(REPLACE);
  await press();
  await expect.poll(() => server.isHeld(REPLACE)).toBe(true);
  await searchManuscriptFor(workspace.root, "Third");
  await press();
  await expect.poll(() => body(workspace)).toBe("Base\n林晚来了\n林晚");
  const shows = eachFrame(status);
  // The second one waits, so the page shows the time between the two answers.
  server.hold(REPLACE);
  server.release(REPLACE);
  await expect.poll(() => server.isHeld(REPLACE)).toBe(true);
  await frames(3);
  server.release(REPLACE);
  await expect.poll(status).toBe("已替换 1 处。");
  expect(shows()).not.toContain("已替换 3 处。");
});

it("does not go while letters from before the load wait for the open of their Chapter", async () => {
  const workspace = await start(ONE, (server) => { named()(server); server.sessionBases = true; });
  workspace.stopIdle();
  await workspace.typeAtEnd("甲");
  await expect.poll(asksToStay).toBe(false);
  workspace.server.moveTo(CHAPTER_B);
  await workspace.reload();
  await workspace.opened("Chapter B");
  await writes({ ...workspace, root: document.body });
  await press();
  await expect.poll(() => workspace.shown().alert).toBe("无法替换：《Chapter A》还有没保存的文字，先打开那一章。");
  expect([body(workspace), count(workspace, REPLACE), workspace.server.texts[CHAPTER]!.body]).toEqual(["林舟和林舟", 0, TEXT]);
});

it("counts only the paragraphs that stay when the new words have the old ones", async () => {
  const workspace = await start(ONE, named("林舟"));
  await writes(workspace, "林舟远");
  await press();
  await applied(workspace, "林舟\n林舟远来了\nThird");
  // The read after the answer finds the old words in the new ones too.
  await expect.poll(matches).toBe(4);
  expect([status(), element("[data-replace-kept]")?.textContent])
    .toEqual(["已替换 3 处。", "还有 1 处没换：那一段有待处理的建议，接受或拒绝之后可以再换。逐处查看"]);
});

it("shows no old word in a Chapter that opens during the act, and takes the act back there", async () => {
  const workspace = await start(ONE, named());
  const { server } = workspace;
  await workspace.copy(CHAPTER_B);
  await writes(workspace);
  server.hold(REPLACE);
  await press();
  await expect.poll(() => server.isHeld(REPLACE)).toBe(true);
  const shows = eachFrame(() => [workspace.shown().title, body(workspace)]);
  await userEvent.click(workspace.button(CHAPTER_B));
  await frames(5);
  expect(count(workspace, SWITCH)).toBe(0);
  server.release(REPLACE);
  await workspace.opened("Chapter B");
  expect(body(workspace)).toBe("林晚和林晚");
  expect(shows().filter((frame) => String(frame).includes("林舟"))).toEqual([]);
  await undo();
  await expect.poll(() => [body(workspace), serverText(workspace)]).toEqual(["林舟和林舟", TEXT]);
  await opens(workspace, "Chapter A");
  expect(body(workspace)).toBe(TEXT);
});

/** The search gives only its first `length` matches. */
const cut = (server: Server, length: number) => {
  const { get } = Object.getOwnPropertyDescriptor(server, "search")!;
  Object.defineProperty(server, "search", { get: () => (get!.call(server) as unknown[]).slice(0, length) });
  server.searchCompleteness = "truncated";
};
const shownB = (workspace: Workspace) => [workspace.shown().title, body(workspace), workspace.footer()];
const restsB = (workspace: Workspace) => expect.poll(() => [workspace.saveState(), workspace.shown().editable,
  body(workspace) === workspace.server.texts[CHAPTER_B]!.body]).toEqual(["saved", true, true]);
const UNDOING = "正在撤销…";
/**
 * What ⌘Z in Chapter B shows at the press, after 全部替换 in Chapter A. The list of the search has one match of Chapter A first.
 * With `list`, it has only that number of matches, and Chapter C has two more.
 */
const ELSEWHERE: Record<string, { text?: string; words?: string; list?: number; late?: string; after: string; waits?: true }> = {
  "longer words with the old ones in them": { words: "小林舟", after: "小林舟和小林舟" },
  "the new words from before the act beside a match": { text: "林晚和林舟", after: "林晚和林晚" },
  "no match": { text: "一条河", after: "一条河" },
  "no match, and a list with a part of the matches": { text: "一条河", list: 1, after: "一条河" },
  "each match of the Chapter in a list with a part of them": { list: 3, after: "林晚和林晚" },
  "a match that the list does not have": { list: 2, after: "林晚和林晚", waits: true },
  "a letter before the matches that the list does not have": { late: "在林舟和林舟", after: "在林晚和林晚", waits: true },
  "no match and no new words": { text: "一条河", words: "", after: "一条河" },
  "no match and no new words, and a list with a part of the matches": { text: "一条河", words: "", list: 1, after: "一条河", waits: true },
  "no new words": { words: "", after: "和", waits: true },
  "no new words, and a match that the list does not have": { text: "林舟林舟", words: "", list: 2, after: "", waits: true },
  "no new words, and a letter that the list does not have": { late: "在林舟和林舟", words: "", after: "在和", waits: true },
};
it.each(Object.entries(ELSEWHERE))("shows at ⌘Z in another Chapter the text from before the act: %s",
  async (_name, { text = "林舟和林舟", words = "林晚", list, late, after, waits }) => {
    const [before, shows, footer] = [late ?? text, waits ? after : text, waits ? UNDOING : ""];
    const workspace = await start(ONE, (server) => {
      named("Base", "林舟来了", text)(server);
      if (list === undefined) return;
      server.texts[CHAPTER_C] = { ...server.texts[CHAPTER_C]!, body: "林舟见林舟" };
      cut(server, list);
    });
    const { server } = workspace;
    await writes(workspace, words);
    server.texts[CHAPTER_B] = { ...server.texts[CHAPTER_B]!, body: before };
    await press();
    await rests(workspace);
    await opens(workspace, "Chapter B");
    expect(shownB(workspace)).toEqual(["Chapter B", after, ""]);
    server.hold(UNDO);
    await undo();
    expect(shownB(workspace)).toEqual(["Chapter B", shows, footer]);
    await expect.poll(() => server.isHeld(UNDO)).toBe(true);
    // The open of a text that the page does not know has frames with no editor.
    const seen = eachFrame(() => element("[data-manuscript-editor]") === null ? null : body(workspace));
    server.release(UNDO);
    await expect.poll(() => [server.texts[CHAPTER_B]!.body, serverText(workspace)]).toEqual([before, TEXT]);
    await restsB(workspace);
    expect([shownB(workspace), workspace.shown().alert]).toEqual([["Chapter B", before, ""], undefined]);
    expect(seen().filter((shown) => shown !== null && shown !== shows && shown !== before)).toEqual([]);
  });

// The new words are the start of the old ones, so the kept paragraph has them at the place of its match.
it.each([["from before the list", true], ["that the list does not have", false]])(
  "keeps a paragraph with an open suggestion %s at ⌘Z in its Chapter after an act in another one", async (_name, listed) => {
    const workspace = await start(ONE, (server) => {
      named("林舟")(server);
      // A Block has one identity in the Project, and the answer names the kept Block by it.
      server.texts[CHAPTER_B]!.blocks = [{ manuscript_block_id: "018f0000-0000-7001-8000-0000000009b1", text: "林舟和林舟" }];
      const { get } = Object.getOwnPropertyDescriptor(server, "search")!;
      if (!listed) Object.defineProperty(server, "search", { get: () => (get!.call(server) as object[]).map((match) => ({ ...match, open_suggestion: false })) });
    });
    await opens(workspace, "Chapter B");
    await writes(workspace, "林");
    await press();
    await restsB(workspace);
    await opens(workspace, "Chapter A");
    await expect.poll(() => [body(workspace), cards().length]).toEqual(["林舟\n林来了\nThird", 1]);
    workspace.server.hold(UNDO);
    await undo();
    expect([body(workspace), cards().length, workspace.footer()]).toEqual(["林舟\n林舟来了\nThird", 1, ""]);
    workspace.server.release(UNDO);
    await expect.poll(() => workspace.server.texts[CHAPTER_B]!.body).toBe("林舟和林舟");
    await rests(workspace);
    expect([body(workspace), serverText(workspace), cards().length]).toEqual(["林舟\n林舟来了\nThird", "林舟\n林舟来了\nThird", 1]);
  });

it("gives the act again at ⇧⌘Z in another Chapter before the request of its ⌘Z", async () => {
  const workspace = await start(ONE, named());
  const { server } = workspace;
  await writes(workspace);
  await press();
  await rests(workspace);
  await opens(workspace, "Chapter B");
  await rename();
  await restsB(workspace);
  server.hold(UNDO);
  // The first press takes the rename back, and the second one waits for its answer.
  await undo();
  await undo();
  expect([body(workspace), workspace.footer()]).toEqual(["林舟和林舟", ""]);
  await redo();
  expect([body(workspace), workspace.footer()]).toEqual(["林晚和林晚", ""]);
  server.release(UNDO);
  await restsB(workspace);
  expect([body(workspace), serverText(workspace), count(workspace, UNDO)]).toEqual(["林晚和林晚", CHANGED, 1]);
  await undo();
  await expect.poll(() => [body(workspace), serverText(workspace)]).toEqual(["林舟和林舟", TEXT]);
});

it("takes a letter from before the act back at a second ⌘Z in its Chapter", async () => {
  const workspace = await start(ONE, named());
  const { server } = workspace;
  await opens(workspace, "Chapter B");
  await workspace.typeAtEnd("甲");
  await expect.poll(() => server.texts[CHAPTER_B]!.body).toBe("林舟和林舟甲");
  await opens(workspace, "Chapter A");
  await writes(workspace);
  await press();
  await rests(workspace);
  await opens(workspace, "Chapter B");
  server.hold(UNDO);
  await undo();
  expect([body(workspace), workspace.footer()]).toEqual(["林舟和林舟甲", ""]);
  await undo();
  server.release(UNDO);
  await expect.poll(() => [body(workspace), server.texts[CHAPTER_B]!.body, serverText(workspace)]).toEqual(["林舟和林舟", "林舟和林舟", TEXT]);
  expect(workspace.shown().alert).toBe(undefined);
});

it("shows the new words again in another Chapter when the Server refuses the ⌘Z", async () => {
  const workspace = await start(ONE, named());
  const { server } = workspace;
  await writes(workspace);
  await press();
  await rests(workspace);
  await opens(workspace, "Chapter B");
  server.refuse.add(UNDO);
  server.hold(UNDO);
  await undo();
  expect(body(workspace)).toBe("林舟和林舟");
  server.release(UNDO);
  await expect.poll(() => workspace.shown().alert).not.toBe(undefined);
  await expect.poll(() => [body(workspace), server.texts[CHAPTER_B]!.body, workspace.shown().editable]).toEqual(["林晚和林晚", "林晚和林晚", true]);
});

it("opens a Chapter during the ⌘Z of the act in another one with the earlier text", async () => {
  const workspace = await start(ONE, named());
  const { server } = workspace;
  await writes(workspace);
  await press();
  await rests(workspace);
  await opens(workspace, "Chapter B");
  server.hold(UNDO);
  await undo();
  await expect.poll(() => server.isHeld(UNDO)).toBe(true);
  const switches = count(workspace, SWITCH);
  const seen = eachFrame(() => body(workspace));
  await userEvent.click(workspace.button(CHAPTER));
  await frames(5);
  expect(count(workspace, SWITCH)).toBe(switches);
  server.release(UNDO);
  await workspace.opened("Chapter A");
  expect([body(workspace), serverText(workspace), server.texts[CHAPTER_B]!.body, workspace.shown().alert]).toEqual([TEXT, TEXT, "林舟和林舟", undefined]);
  expect(seen().filter((text) => String(text).includes("林晚"))).toEqual([]);
});

it("waits for the open of the next Chapter after a delete of the open one, and keeps the deleted text", async () => {
  const workspace = await start(ONE, (server) => { named()(server); server.deleteChapter = true; });
  const { server } = workspace;
  await writes(workspace);
  server.hold(DELETE);
  await click(`[data-chapter-menu="${CHAPTER}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
  await expect.poll(() => [workspace.shown().title, server.isHeld(DELETE), all()?.disabled, status()])
    .toEqual(["Chapter B", true, true, "1 章，2 处"]);
  server.release(DELETE);
  await workspace.opened("Chapter B");
  await expect.poll(() => all()?.disabled).toBe(false);
  await press();
  await expect.poll(() => [body(workspace), server.texts[CHAPTER_B]!.body, status()]).toEqual(["林晚和林晚", "林晚和林晚", "已替换 2 处。"]);
  await undo();
  await expect.poll(() => [body(workspace), server.texts[CHAPTER_B]!.body]).toEqual(["林舟和林舟", "林舟和林舟"]);
  expect([server.texts[CHAPTER], workspace.shown().alert]).toEqual([undefined, undefined]);
});

it("shows the earlier text and one sentence when the act gets no answer, and the next press goes", async () => {
  const workspace = await start(ONE, named());
  const { server } = workspace;
  await writes(workspace);
  server.refuse.add(REPLACE);
  await press();
  await expect.poll(() => workspace.shown().alert).toBe("无法替换。");
  await expect.poll(() => [body(workspace), status(), all()?.disabled, workspace.shown().editable]).toEqual([TEXT, "2 章，3 处", false, true]);
  server.refuse.clear();
  const tries = count(workspace, REPLACE);
  await press();
  await expect.poll(() => [body(workspace), serverText(workspace), count(workspace, REPLACE)]).toEqual([CHANGED, CHANGED, tries + 1]);
  await expect.poll(() => workspace.shown().alert).toBe(undefined);
});

it("names the Chapter that would be too long, and keeps the list and the two fields", async () => {
  const workspace = await start(ONE, named());
  await writes(workspace);
  workspace.server.tooLarge = CHAPTER_B;
  await press();
  await expect.poll(() => workspace.shown().alert).toBe("无法替换：《Chapter B》会超过长度上限。");
  await expect.poll(() => [body(workspace), status(), field().value, all()?.disabled]).toEqual([TEXT, "2 章，3 处", "林晚", false]);
});

it("gives the count back at a new search text", async () => {
  const workspace = await start(ONE, named());
  await writes(workspace);
  await press();
  await applied(workspace);
  await expect.poll(status).toBe("已替换 3 处。");
  await searchManuscriptFor(workspace.root, "林晚");
  expect([status(), field().value]).toEqual(["2 章，3 处", "林晚"]);
});

// A drag of a Chapter and an edit of the title above the text are acts of the same queue (#2658).
const patch = (chapterId: string) => `PATCH ${P}/chapters/${chapterId}`;
const chapters = () => [...document.querySelectorAll("nav [data-chapter-title]")].map((title) => title.textContent);
const sent = ({ server }: Workspace) => server.requests.filter((name) => name === REPLACE || name.startsWith("PATCH "));
const line = () => element(".chapter-drop-line")?.getBoundingClientRect().top;
/** Presses Chapter C and moves the pointer to the upper half of Chapter B. */
const dragsC = async () => {
  await browser.viewport(1440, 860);
  await applyTrustedInput({ operation: "pointer_down", selector: `[data-chapter-title][data-chapter-id="${CHAPTER_C}"]` });
  onTestFinished(async () => { await applyTrustedInput({ operation: "pointer_up" }); });
  const { left, top } = element(`li[data-chapter-id="${CHAPTER_B}"]`)!.getBoundingClientRect();
  await applyTrustedInput({ operation: "pointer_move", selector: "nav", x: left + 60, y: top + 6 });
};

it("drags a Chapter below the box of the search during the act, and ⌘Z takes the drag back first", async () => {
  const workspace = await start(ONE, named());
  const { server } = workspace;
  await writes(workspace);
  // Esc ends the drag and not the search.
  await dragsC();
  expect(line()).toBeDefined();
  await userEvent.keyboard("{Escape}");
  await applyTrustedInput({ operation: "pointer_up" });
  expect([line(), field().value, chapters()]).toEqual([undefined, "林晚", ["Chapter A", "Chapter B", "Chapter C"]]);
  server.hold(REPLACE);
  await press();
  await expect.poll(() => server.isHeld(REPLACE)).toBe(true);
  // The answer comes during the drag.
  await dragsC();
  server.release(REPLACE);
  await applied(workspace);
  expect(Math.abs(line()! + 1 - element(`li[data-chapter-id="${CHAPTER_B}"]`)!.getBoundingClientRect().top)).toBeLessThan(2);
  await applyTrustedInput({ operation: "pointer_up" });
  expect([chapters(), body(workspace)]).toEqual([["Chapter A", "Chapter C", "Chapter B"], CHANGED]);
  await rests(workspace);
  expect([sent(workspace), Object.keys(server.texts)]).toEqual([[REPLACE, patch(CHAPTER_C)], [CHAPTER, CHAPTER_C, CHAPTER_B]]);
  await undo();
  await expect.poll(() => [chapters(), Object.keys(server.texts), serverText(workspace)])
    .toEqual([["Chapter A", "Chapter B", "Chapter C"], [CHAPTER, CHAPTER_B, CHAPTER_C], CHANGED]);
  await undo();
  await expect.poll(() => [body(workspace), serverText(workspace), server.texts[CHAPTER_B]!.body]).toEqual([TEXT, TEXT, "林舟和林舟"]);
});

const title = () => element<HTMLTextAreaElement>('.editor-panel textarea[name="chapter-title"]');
const edits = async () => {
  await browser.viewport(1440, 860);
  await userEvent.click(element(".editor-panel h2 button")!);
  await userEvent.keyboard("{End}!");
};
it("saves the open title at the press of 全部替换 and then does the act, and ⌘Z takes the act back first", async () => {
  const workspace = await start(ONE, named());
  const { server } = workspace;
  await writes(workspace);
  await edits();
  server.hold(patch(CHAPTER));
  await press();
  await expect.poll(() => [title(), chapters()[0], body(workspace), sent(workspace)]).toEqual([null, "Chapter A!", CHANGED, [patch(CHAPTER)]]);
  server.release(patch(CHAPTER));
  await applied(workspace);
  expect([sent(workspace), server.texts[CHAPTER]!.title, status()]).toEqual([[patch(CHAPTER), REPLACE], "Chapter A!", "已替换 3 处。"]);
  await undo();
  await expect.poll(() => [body(workspace), serverText(workspace), workspace.shown().title]).toEqual([TEXT, TEXT, "Chapter A!"]);
  await undo();
  await expect.poll(() => [workspace.shown().title, chapters()[0], server.texts[CHAPTER]!.title, body(workspace)])
    .toEqual(["Chapter A", "Chapter A", "Chapter A", TEXT]);
});

it("keeps a title that the author edits through the answer of 全部替换, and ⌘Z takes the title back first", async () => {
  const workspace = await start(ONE, named());
  const { server } = workspace;
  await writes(workspace);
  server.hold(REPLACE);
  await press();
  await expect.poll(() => server.isHeld(REPLACE)).toBe(true);
  await edits();
  server.release(REPLACE);
  await applied(workspace);
  expect([title()?.value, document.activeElement === title(), title()?.selectionStart, sent(workspace)]).toEqual(["Chapter A!", true, 10, [REPLACE]]);
  await userEvent.keyboard("?{Enter}");
  await rests(workspace);
  expect([server.texts[CHAPTER]!.title, sent(workspace)]).toEqual(["Chapter A!?", [REPLACE, patch(CHAPTER)]]);
  await undo();
  await expect.poll(() => [workspace.shown().title, server.texts[CHAPTER]!.title, body(workspace)]).toEqual(["Chapter A", "Chapter A", CHANGED]);
  await undo();
  await expect.poll(() => [body(workspace), serverText(workspace)]).toEqual([TEXT, TEXT]);
});
