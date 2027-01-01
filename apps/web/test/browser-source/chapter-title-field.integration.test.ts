import { beforeAll, beforeEach, expect, it } from "vitest";
import { page as browser, userEvent } from "vitest/browser";

import { applyImeComposition, applyTrustedInput, updateClipboardPermission } from "../support/browser-command-client.ts";
import { withoutNumber } from "../support/chapter-name.ts";
import "../support/short-poll.ts";
import { baseColour } from "./base-colour.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, READ_B, SWITCH, UNDO, VOLUME, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { click, element } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { editInOtherTab } from "./other-page-lock.ts";
import { CHAPTER, PROJECT, jsonResponse } from "./scenario.ts";
import { count, undo } from "./undo-decision-page.ts";

// docs/design/ui-standards.md, "Manuscript": a click on the title above the text makes it a field (#2658).
useArrivalWorkspace();
beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});
beforeEach(async () => {
  await browser.viewport(1440, 860);
  // The pointer of the test before this one is not on the title.
  await userEvent.unhover(document.body);
});

type Page = Awaited<ReturnType<typeof openWorkspace>>;
type Server = Page["server"];
const patch = (id: string) => `PATCH ${P}/chapters/${id}`;
// The Chapter is the first one, so no reader shows the typed number.
const TITLE = "第三章 渡口";
const NAME = "渡口";
const first = (name: string) => `第1章 ${name}`;
const second = (name: string) => `第2章 ${name}`;
const SHOWN = first(NAME);
const start = (prepare: (server: Server) => void = () => {}, title = TITLE) => openWorkspace((server) => {
  Object.assign(server, { acceptEdits: true, undoEdits: true, deleteChapter: true, sessionBases: true });
  server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, title };
  prepare(server);
});
const heading = () => element(".editor-panel h2")!;
const control = () => element<HTMLButtonElement>(".editor-panel h2 button");
const field = () => element<HTMLTextAreaElement>('.editor-panel textarea[name="chapter-title"]');
const titleTop = () => heading().getBoundingClientRect().top - element(".editor-panel")!.getBoundingClientRect().top;
const row = (id = CHAPTER) => element(`[data-chapter-title][data-chapter-id="${id}"]`)?.textContent;
const commands = ({ server }: Page) => server.requests.filter((name) => name.startsWith("PATCH "));
const quiet = () => expect.poll(() => element("nav[aria-busy]")).toBeNull();
const sentence = () => element('.editor-panel [role="alert"]')?.textContent;
const inText = (page: Page) => document.activeElement === page.editor();
/** The left edge of the character `at` of the title. */
const edgeOf = (at: number) => {
  const range = document.createRange();
  range.setStart(control()!.firstChild!, at);
  range.setEnd(control()!.firstChild!, at + 1);
  return range.getBoundingClientRect();
};
const clickAt = async (at: number) => {
  const [box, edge] = [control()!.getBoundingClientRect(), edgeOf(at)];
  await userEvent.click(control()!, { position: { x: edge.left - box.left + 1, y: edge.top - box.top + edge.height / 2 } });
};
const LONG = "渡口的老人和客栈里的那个没有名字的人在下着雨的夜里说了很久很久的话然后各自走开";

it.each([["one line", NAME], ["two lines", LONG]])("makes a name of %s a field at its place after the number, with the caret at the click", async (_name, name) => {
  const page = await start(() => {}, `第三章 ${name}`);
  const title = first(name);
  const text = page.editor().querySelector("p")!;
  const places = () => [heading().getBoundingClientRect().height, text.getBoundingClientRect().top];
  const before = places();
  const lookOf = (item: Element) => { const { fontSize, fontWeight, fontFamily, lineHeight } = getComputedStyle(item); return [fontSize, fontWeight, fontFamily, lineHeight]; };
  const [start0, last, style, letters] = [edgeOf(0), edgeOf(title.length - 1), getComputedStyle(control()!), lookOf(control()!)];
  expect([Math.round(last.top - start0.top) > 0, style.backgroundColor, style.cursor]).toEqual([name === LONG, "rgba(0, 0, 0, 0)", "text"]);
  await userEvent.hover(control()!);
  const probe = getComputedStyle(control()!);
  expect([probe.backgroundColor, probe.borderRadius]).toEqual([baseColour("--fill"), "8px"]);
  await clickAt(5);
  const own = field()!;
  const box = own.getBoundingClientRect();
  expect({ value: own.value, caret: [own.selectionStart, own.selectionEnd], focused: document.activeElement === own, places: places(),
    left: Math.round(box.left - start0.left), top: Math.round(box.top - heading().getBoundingClientRect().top),
    whole: own.scrollHeight <= own.clientHeight, look: lookOf(own) })
    .toEqual({ value: name, caret: [1, 1], focused: true, places: before, left: 0, top: 0, whole: true,
      look: letters });
  // The letters stay at their pixels: a caret of the browser at the last character is at its earlier place.
  const at = document.caretPositionFromPoint(last.left + 1, last.top + last.height / 2);
  expect([at?.offsetNode, at?.offset]).toEqual([own, name.length - 1]);
});

it("saves at Enter as one act, shows the title in the tree at once, and gives the focus back to the text", async () => {
  const page = await start((server) => { server.hold(patch(CHAPTER)); });
  await applyTrustedInput({ operation: "click_block_end", block: 0 });
  await userEvent.keyboard("{ArrowLeft}");
  await clickAt(SHOWN.length - 1);
  await userEvent.keyboard("{End}的老人{Enter}");
  const after = first(`${NAME}的老人`);
  await expect.poll(() => inText(page)).toBe(true);
  expect([field(), heading().textContent, row(), document.title.split(" · ")[0], getSelection()!.anchorOffset])
    .toEqual([null, after, after, after, 3]);
  await expect.poll(() => page.server.isHeld(patch(CHAPTER))).toBe(true);
  page.server.release(patch(CHAPTER));
  await quiet();
  await userEvent.keyboard("x");
  await expect.poll(() => page.server.texts[CHAPTER]).toMatchObject({ title: `${NAME}的老人`, body: "Basxe" });
  await undo();
  await expect.poll(() => page.shown().body).toBe("Base");
  await undo();
  await expect.poll(() => [heading().textContent, row()]).toEqual([SHOWN, SHOWN]);
  await expect.poll(() => page.server.texts[CHAPTER]!.title).toBe(TITLE);
  expect(commands(page)).toEqual([patch(CHAPTER)]);
});

it("saves at a blur, and gives up at Esc with the focus in the text", async () => {
  const page = await start();
  await clickAt(0);
  await userEvent.keyboard("新{Escape}");
  await expect.poll(() => inText(page)).toBe(true);
  expect([field(), heading().textContent, row(), commands(page)]).toEqual([null, SHOWN, SHOWN, []]);
  await clickAt(0);
  await userEvent.keyboard("新");
  await userEvent.click(page.editor());
  expect([field(), heading().textContent, row(), inText(page)]).toEqual([null, first(`新${NAME}`), first(`新${NAME}`), true]);
  await quiet();
  expect([page.server.texts[CHAPTER]!.title, commands(page)]).toEqual([`新${NAME}`, [patch(CHAPTER)]]);
});

it.each(["above the text", "in the tree"])("sends nothing for an unchanged name that looks like a number, %s", async (place) => {
  const stored = "第三章 第一回";
  const page = await start(() => {}, stored);
  for (const leaves of ["{Enter}", "a click on the text"]) {
    if (place === "above the text") await clickAt(0);
    else await menu(CHAPTER, "rename");
    expect((document.activeElement as HTMLInputElement).value).toBe("第一回");
    if (leaves === "{Enter}") await userEvent.keyboard(leaves);
    else await userEvent.click(page.editor());
    await expect.poll(() => inText(page)).toBe(true);
  }
  await quiet();
  expect([heading().textContent, row(), page.server.texts[CHAPTER]!.title, commands(page)])
    .toEqual([first("第一回"), first("第一回"), stored, []]);
});

it.each([["", "{Enter}"], ["   ", "a click on the text"]])("takes the name away with the field %j at %s, as one act", async (typed, leaves) => {
  const page = await start();
  await clickAt(0);
  await userEvent.keyboard(`{Meta>}a{/Meta}{Backspace}${typed}`);
  if (leaves === "{Enter}") await userEvent.keyboard(leaves);
  else await userEvent.click(page.editor());
  await expect.poll(() => [field(), heading().textContent, row()]).toEqual([null, `第1章${NAME_PLACE}`, "第1章"]);
  await quiet();
  expect([page.server.texts[CHAPTER]!.title, commands(page)]).toEqual(["第1章", [patch(CHAPTER)]]);
  await undo();
  await expect.poll(() => [heading().textContent, row()]).toEqual([SHOWN, SHOWN]);
});

it("does nothing for a title that did not change", async () => {
  const page = await start();
  await clickAt(2);
  await userEvent.keyboard("a{Backspace}{Enter}");
  await expect.poll(() => inText(page)).toBe(true);
  await clickAt(2);
  await userEvent.click(page.editor());
  await undo();
  await frames(5);
  expect([field(), heading().textContent, commands(page), count(page, UNDO), sentence()]).toEqual([null, SHOWN, [], 0, undefined]);
});

it("does not save at an Enter that ends a composition, and saves the composed letters at a click away", async () => {
  const page = await start();
  await clickAt(0);
  await userEvent.keyboard("{End}");
  await applyImeComposition({ text: "de", selectionStart: 2, selectionEnd: 2 });
  await expect.poll(() => field()!.value).toBe(`${NAME}de`);
  // The key of an input method that ends its composition.
  field()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing: true }));
  await applyTrustedInput({ operation: "insert_text", text: "的" });
  await frames(2);
  expect([field()?.value, commands(page)]).toEqual([`${NAME}的`, []]);
  await applyImeComposition({ text: "ren", selectionStart: 3, selectionEnd: 3 });
  await expect.poll(() => field()!.value).toBe(`${NAME}的ren`);
  await userEvent.click(page.editor());
  await expect.poll(() => [field(), row()]).toEqual([null, first(`${NAME}的ren`)]);
  await quiet();
  expect(page.server.texts[CHAPTER]!.title).toBe(`${NAME}的ren`);
});

it("takes a paste with a line feed as one line, and no more than 1024 characters", async () => {
  await updateClipboardPermission({ action: "grant" });
  const page = await start();
  await clickAt(0);
  await userEvent.keyboard("{Meta>}a{/Meta}");
  await navigator.clipboard.writeText("一\r\n二\n三");
  await applyTrustedInput({ operation: "paste" });
  await expect.poll(() => field()!.value).toBe("一 二 三");
  expect(heading().textContent).toBe(first("一 二 三"));
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await expect.poll(() => field()!.value).toBe(NAME);
  await userEvent.keyboard("{Meta>}a{/Meta}");
  for (const typed of ["a".repeat(1100), `${"a".repeat(1100)}\n`]) {
    await navigator.clipboard.writeText(typed);
    await userEvent.keyboard("{Meta>}a{/Meta}");
    await applyTrustedInput({ operation: "paste" });
    await expect.poll(() => field()!.value).toBe("a".repeat(1024));
  }
  await userEvent.keyboard("{Enter}");
  await quiet();
  expect([page.server.texts[CHAPTER]!.title.length, page.server.unexpected]).toEqual([1024, []]);
  await updateClipboardPermission({ action: "clear" });
});

it("saves the title for its own Chapter at a click on another Chapter, and at 重命名 in the tree", async () => {
  const page = await start();
  await clickAt(0);
  await userEvent.keyboard("新");
  await userEvent.click(page.button(CHAPTER_B));
  await page.opened("Chapter B");
  await quiet();
  expect([row(), row(CHAPTER_B), field(), heading().textContent]).toEqual([first(`新${NAME}`), second("Chapter B"), null, second("Chapter B")]);
  await clickAt(0);
  await userEvent.keyboard("{End}!");
  await click(`[data-chapter-menu="${CHAPTER_B}"]`);
  await click('[data-menu-row="rename"]');
  expect([field(), heading().textContent, element<HTMLInputElement>("nav form input")!.value]).toEqual([null, second("Chapter B!"), "Chapter B!"]);
  await userEvent.keyboard("{Escape}");
  await quiet();
  expect([page.server.texts[CHAPTER]!.title, page.server.texts[CHAPTER_B]!.title, commands(page)])
    .toEqual([`新${NAME}`, "Chapter B!", [patch(CHAPTER), patch(CHAPTER_B)]]);
});

it("saves the letters of the field for its Chapter when the page shows another one with no blur", async () => {
  // With no copy of the other Chapter, the earlier one shows until the read ends.
  const page = await start((server) => { server.hold(READ_B); });
  await userEvent.click(page.button(CHAPTER_B));
  await expect.poll(() => page.server.isHeld(READ_B)).toBe(true);
  await clickAt(0);
  await userEvent.keyboard("新");
  expect(field()?.value).toBe(`新${NAME}`);
  page.server.release(READ_B);
  await page.opened("Chapter B");
  await quiet();
  expect([field(), row(), row(CHAPTER_B), page.server.texts[CHAPTER]!.title, commands(page)])
    .toEqual([null, first(`新${NAME}`), second("Chapter B"), `新${NAME}`, [patch(CHAPTER)]]);
});

it.each(["letters", "a composition"])("keeps the field with its %s over the open of its Chapter", async (kind) => {
  const page = await start((server) => { server.hold(SWITCH); });
  await userEvent.click(page.button(CHAPTER_B));
  await expect.poll(() => page.shown().title).toBe("Chapter B");
  await expect.poll(() => page.server.isHeld(SWITCH)).toBe(true);
  await clickAt(0);
  await userEvent.keyboard("新的{ArrowLeft}");
  if (kind === "a composition") {
    await applyImeComposition({ text: "zhong", selectionStart: 5, selectionEnd: 5 });
    await expect.poll(() => field()!.value).toBe("新zhong的Chapter B");
  }
  page.server.release(SWITCH);
  if (kind === "a composition") {
    await frames(20);
    expect([field()!.value, document.activeElement === field()]).toEqual(["新zhong的Chapter B", true]);
    await applyTrustedInput({ operation: "insert_text", text: "中" });
  }
  await expect.poll(() => ["arriving" in page.ready(), page.shown().editable]).toEqual([false, true]);
  await frames(5);
  const typed = kind === "letters" ? "新的Chapter B" : "新中的Chapter B";
  expect([field()?.value, heading().textContent, document.activeElement === field(), field()?.selectionStart, commands(page)])
    .toEqual([typed, second(typed), true, typed.indexOf("的"), []]);
  await userEvent.keyboard("1{Enter}");
  await expect.poll(() => [row(CHAPTER_B), inText(page)]).toEqual([second(typed.replace("的", "1的")), true]);
  await quiet();
  expect([page.server.texts[CHAPTER_B]!.title, commands(page)]).toEqual([typed.replace("的", "1的"), [patch(CHAPTER_B)]]);
});

// The next Chapter shows at the confirm of the delete, and its open waits for the answer (ADR 0168).
const deletesOpen = async (prepare: (server: Server) => void = () => {}) => {
  const remove = `DELETE ${P}/chapters/${CHAPTER}`;
  const page = await start((server) => { server.hold(remove); prepare(server); });
  await page.copy(CHAPTER_B);
  await click(`[data-chapter-menu="${CHAPTER}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
  await expect.poll(() => page.shown().title).toBe("Chapter B");
  await expect.poll(() => page.server.isHeld(remove)).toBe(true);
  await clickAt(0);
  await userEvent.keyboard("新的{ArrowLeft}");
  return { page, answers: () => { page.server.release(remove); } };
};
it.each(["letters", "a composition", "a saved title"])("keeps %s of the title of the next Chapter over the answer of a delete and its open", async (kind) => {
  const { page, answers } = await deletesOpen();
  if (kind === "a composition") await applyImeComposition({ text: "zhong", selectionStart: 5, selectionEnd: 5 });
  if (kind === "a saved title") {
    await userEvent.keyboard("1{Enter}");
    expect([row(CHAPTER_B), field(), inText(page), commands(page)]).toEqual([first("新1的Chapter B"), null, true, []]);
  }
  answers();
  if (kind === "a composition") {
    await frames(20);
    expect([field()!.value, document.activeElement === field()]).toEqual(["新zhong的Chapter B", true]);
    await applyTrustedInput({ operation: "insert_text", text: "1" });
  }
  await expect.poll(() => ["arriving" in page.ready(), page.shown().editable]).toEqual([false, true]);
  await frames(5);
  if (kind !== "a saved title") {
    const typed = kind === "letters" ? "新的Chapter B" : "新1的Chapter B";
    expect([field()?.value, document.activeElement === field(), field()?.selectionStart, commands(page)]).toEqual([typed, true, typed.indexOf("的"), []]);
    await userEvent.keyboard(kind === "letters" ? "1{Enter}" : "{Enter}");
  }
  await quiet();
  await expect.poll(() => inText(page)).toBe(true);
  expect([heading().textContent, row(CHAPTER_B), page.server.texts[CHAPTER_B]!.title, commands(page)])
    .toEqual([first("新1的Chapter B"), first("新1的Chapter B"), "新1的Chapter B", [patch(CHAPTER_B)]]);
});
it("stays in the next Chapter with its open title when the delete fails", async () => {
  const { page, answers } = await deletesOpen((server) => {
    server.deleteChapter = false;
    server.routes.set(`DELETE ${P}/chapters/${CHAPTER}`, () => jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404));
  });
  answers();
  await expect.poll(() => row(), { timeout: 8_000 }).toBe(SHOWN);
  await expect.poll(() => ["arriving" in page.ready(), page.shown().editable]).toEqual([false, true]);
  await quiet();
  expect([heading().textContent, field()?.value, document.activeElement === field(), page.shown().alert, commands(page)])
    .toEqual([second("新的Chapter B"), "新的Chapter B", true, "无法删除章节。", []]);
  await userEvent.keyboard("{Enter}");
  await quiet();
  expect([row(), row(CHAPTER_B), page.server.texts[CHAPTER]!.title, page.server.texts[CHAPTER_B]!.title, page.shown().alert])
    .toEqual([SHOWN, second("新的Chapter B"), TITLE, "新的Chapter B", undefined]);
});

it("keeps the field of the first Chapter of a Project over its open", async () => {
  const create = `POST ${P}/volumes/${VOLUME}/chapters`;
  const page = await openEmpty((server) => { server.hold(create); });
  await click("[data-add-chapter]");
  await click('[data-chapter-placement="append"]');
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => heading()?.textContent).toBe(`第1章${NAME_PLACE}`);
  await clickAt(0);
  await userEvent.keyboard("江");
  page.release(create);
  await expect.poll(() => element(".editor-status [data-unsettled-intent-count]")).not.toBeNull();
  await frames(5);
  expect([field()?.value, document.activeElement === field()]).toEqual(["江", true]);
  await userEvent.keyboard("南{Enter}");
  await quiet();
  await expect.poll(() => [heading().textContent, page.texts[page.created[0]!]!.title]).toEqual([first("江南"), "江南"]);
});
async function openEmpty(prepare: (server: Server) => void): Promise<Server> {
  const page = await start((server) => {
    for (const id of Object.keys(server.texts)) if (id !== CHAPTER) Reflect.deleteProperty(server.texts, id);
    server.texts["018f0000-0000-7001-8000-000000000804"] = { revision: "018f0000-0000-7001-8000-000000000806", title: "C", body: "" };
  });
  for (const id of ["018f0000-0000-7001-8000-000000000804", CHAPTER]) {
    await click(`[data-chapter-menu="${id}"]`);
    await click('[data-menu-row="delete"]');
    await click("[data-confirm-delete-chapter]");
    await quiet();
  }
  await expect.poll(() => element(".no-chapter-line")).not.toBeNull();
  prepare(page.server);
  return page.server;
}

it("undoes in the field with ⌘Z, and takes the new title back after the save", async () => {
  const page = await start();
  await clickAt(0);
  await userEvent.keyboard("新{Meta>}z{/Meta}");
  await expect.poll(() => field()!.value).toBe(NAME);
  await userEvent.keyboard("又");
  // The key of the search saves no part of a title.
  await userEvent.keyboard("{Meta>}{Shift>}f{/Shift}{/Meta}");
  expect([field()?.value, commands(page)]).toEqual([`又${NAME}`, []]);
  await userEvent.keyboard("{Enter}");
  await quiet();
  expect(row()).toBe(first(`又${NAME}`));
  await undo();
  await expect.poll(() => [row(), heading().textContent]).toEqual([SHOWN, SHOWN]);
  await expect.poll(() => [count(page, UNDO), page.server.texts[CHAPTER]!.title]).toEqual([1, TITLE]);
});

it("saves the letters of the text that wait at the end of their pause, with the field open", async () => {
  const page = await start();
  page.stopIdle();
  await applyTrustedInput({ operation: "click_block_end", block: 0 });
  await userEvent.keyboard("xy");
  expect(count(page, AUTHOR_EDITS)).toBe(0);
  await clickAt(0);
  await userEvent.keyboard("新");
  expect(page.runIdle()).toBe(true);
  await expect.poll(() => [page.server.texts[CHAPTER]!.body, page.saveState()]).toEqual(["Basexy", "saved"]);
  expect([field()?.value, document.activeElement === field()]).toEqual([`新${NAME}`, true]);
});

it("opens from the keyboard with the caret at the end, and stays the heading of the manuscript", async () => {
  await start();
  const headings = () => browser.getByRole("heading", { name: SHOWN, exact: true }).elements().length;
  expect([headings(), browser.getByRole("button", { name: SHOWN, exact: true }).elements().includes(control()!)]).toEqual([1, true]);
  // From the control before it.
  element<HTMLButtonElement>("[data-manuscript-more]")!.focus();
  await userEvent.keyboard("{Tab}");
  expect(document.activeElement).toBe(control());
  await userEvent.keyboard("{Enter}");
  expect([field()!.selectionStart, field()!.value, headings(), browser.getByRole("textbox", { name: "章标题" }).elements().length])
    .toEqual([NAME.length, NAME, 1, 1]);
});

it.each([[TITLE, SHOWN], ["第三章", "第1章"]])("shows the title %s as the plain heading %s in a tab that does not edit", async (title, shown) => {
  await start(() => {}, title);
  await editInOtherTab(PROJECT);
  await expect.poll(() => element("[data-read-only-line]")).not.toBeNull();
  await userEvent.click(heading(), { position: { x: 100, y: 15 } });
  expect([control(), field(), heading().textContent]).toEqual([null, null, shown]);
});

const NAME_PLACE = " 章节名";
const caret = () => [field()?.value, field()?.selectionStart, field()?.selectionEnd];
/** The two ways to the place for a name. */
const TO_NAME = {
  "a click on 章节名": () => userEvent.click(element(".editor-panel h2 span")!),
  "Enter on the title": async () => { control()!.focus(); await userEvent.keyboard("{Enter}"); },
};
it.each([["第1章", "a click on 章节名"], ["第十二回", "Enter on the title"]] as const)(
  "opens the title %s for a name at %s, and saves the name as one act", async (title, way) => {
    const page = await start(() => {}, title);
    const button = () => browser.getByRole("button", { name: "第1章", exact: true }).elements().includes(control()!);
    expect([heading().textContent, button(), row(), document.title.split(" · ")[0]]).toEqual([`第1章${NAME_PLACE}`, true, "第1章", "第1章"]);
    await TO_NAME[way]();
    expect([caret(), heading().textContent, field()!.placeholder]).toEqual([["", 0, 0], first(""), "章节名"]);
    await applyImeComposition({ text: "heming", selectionStart: 6, selectionEnd: 6 });
    await applyTrustedInput({ operation: "insert_text", text: "鹤鸣观" });
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => [field(), heading().textContent, row()]).toEqual([null, first("鹤鸣观"), first("鹤鸣观")]);
    await quiet();
    expect([page.server.texts[CHAPTER]!.title, commands(page)]).toEqual(["鹤鸣观", [patch(CHAPTER)]]);
    await undo();
    await expect.poll(() => [heading().textContent, row()]).toEqual([`第1章${NAME_PLACE}`, "第1章"]);
  });

it("keeps a title with no name when no name comes", async () => {
  const page = await start(() => {}, "第1章");
  await TO_NAME["a click on 章节名"]();
  await userEvent.click(page.editor());
  expect([field(), heading().textContent]).toEqual([null, `第1章${NAME_PLACE}`]);
  // A click on the number opens the field for the name too.
  await clickAt(1);
  expect(caret()).toEqual(["", 0, 0]);
  await userEvent.keyboard("{Enter}");
  await frames(3);
  expect([field(), heading().textContent, row(), commands(page)]).toEqual([null, `第1章${NAME_PLACE}`, "第1章", []]);
});

it("takes the number away at the save of a name that has none, and gives it to the next Chapter", async () => {
  const page = await start();
  await clickAt(0);
  await userEvent.keyboard("{Meta>}a{/Meta}楔子{Enter}");
  expect([heading().textContent, row(), row(CHAPTER_B)]).toEqual(["楔子", "楔子", first("Chapter B")]);
  await undo();
  await expect.poll(() => [heading().textContent, row(), row(CHAPTER_B)]).toEqual([SHOWN, SHOWN, second("Chapter B")]);
  await quiet();
  expect(page.server.texts[CHAPTER]!.title).toBe(TITLE);
});

it.each(["refuses", "gives no answer"])("gives the typed title back with the sentence of 重命名 when the Server %s", async (end) => {
  const page = await start((server) => {
    server.routes.set(patch(CHAPTER), async () => {
      if (end === "gives no answer") throw new TypeError("Failed to fetch");
      return jsonResponse({ effect: { kind: "refused", reason: "invalid_title" } });
    });
  });
  const top = heading().getBoundingClientRect().top;
  await clickAt(0);
  await userEvent.keyboard("新{Enter}");
  const said = end === "refuses" ? "无法重命名章节。" : "重命名未确认，标题已保留。请按 Enter 重试。";
  await expect.poll(sentence, { timeout: 20_000 }).toBe(said);
  // One field has it, and the author types on in the text.
  expect([field()?.value, element("nav form"), row(), heading().getBoundingClientRect().top, inText(page)])
    .toEqual([`新${NAME}`, null, SHOWN, top, true]);
  // While another Chapter shows, the row of the tree has the title.
  await userEvent.click(page.button(CHAPTER_B));
  await page.opened("Chapter B");
  expect([field(), sentence(), element<HTMLInputElement>("nav form input")?.value, element("[data-rename-chapter-error]")?.textContent])
    .toEqual([null, undefined, `新${NAME}`, said]);
  page.server.routes.delete(patch(CHAPTER));
  await userEvent.click(element("nav form input")!);
  await userEvent.keyboard("{Enter}");
  await quiet();
  expect([row(), page.server.texts[CHAPTER]!.title, element("[data-rename-chapter-error]")]).toEqual([first(`新${NAME}`), `新${NAME}`, null]);
}, 60_000);

const VOLUME_B = "018f0000-0000-7001-8000-000000265901";
const TYPED = "新的标题";
const UNSAVED = "重命名未确认，标题已保留。请按 Enter 重试。";
/** A field with a title that the Server did not save: above the text for the open Chapter A, or in the row of Chapter B. */
const PLACES = {
  "above the text": { id: CHAPTER, input: field, said: sentence },
  "in the tree": { id: CHAPTER_B, input: () => element<HTMLInputElement>("nav form input"), said: () => element("[data-rename-chapter-error]")?.textContent },
};
const menu = async (id: string, name: string) => {
  await click(`[data-chapter-menu="${id}"]`);
  await click(`[data-menu-row="${name}"]`);
};
const MOVES: Record<string, (id: string) => Promise<unknown>> = {
  "a drag": async (id) => {
    await applyTrustedInput({ operation: "pointer_down", selector: `[data-chapter-title][data-chapter-id="${id}"]` });
    const { left, bottom } = page.button(CHAPTER_C).getBoundingClientRect();
    await applyTrustedInput({ operation: "pointer_move", selector: "nav", x: left + 20, y: bottom - 2 });
    await applyTrustedInput({ operation: "pointer_up" });
  },
  "移到其他卷": async (id) => {
    await menu(id, "volume");
    await click(`[data-move-to-volume="${VOLUME_B}"]`);
  },
};
let page: Page;
const failsRename = async (place: keyof typeof PLACES, fails: () => Response) => {
  const { id, input, said } = PLACES[place];
  page = await start((server) => {
    server.laterVolumes.push({ id: VOLUME_B, title: "Volume B" });
    server.routes.set(patch(id), async () => fails());
  });
  if (place === "above the text") await clickAt(0);
  else await menu(id, "rename");
  await userEvent.keyboard(`{Meta>}a{/Meta}${TYPED}{Enter}`);
  await expect.poll(said, { timeout: 20_000 }).toBeTruthy();
  expect(input()?.value).toBe(TYPED);
  return PLACES[place];
};
const places = () => [...document.querySelectorAll("li[data-volume-id]")].map((volume) =>
  [...volume.querySelectorAll<HTMLElement>("li[data-chapter-id]")].map((item) => item.dataset.chapterId));
it.each<[string, keyof typeof PLACES]>([["a drag", "above the text"], ["移到其他卷", "above the text"],
  ["移到其他卷", "in the tree"]])("keeps an unsaved title at %s of its Chapter: %s", async (move, place) => {
  const { id, input, said } = await failsRename(place, () => { throw new TypeError("Failed to fetch"); });
  expect(said()).toBe(UNSAVED);
  page.server.routes.delete(patch(id));
  const before = places();
  await MOVES[move]!(id);
  expect([input()?.value, said()]).toEqual([TYPED, UNSAVED]);
  expect(places()).not.toEqual(before);
  await quiet();
  expect([input()?.value, said(), page.server.texts[id]!.title]).toEqual([TYPED, UNSAVED, place === "above the text" ? TITLE : "Chapter B"]);
  await userEvent.click(input()!);
  await userEvent.keyboard("{Enter}");
  await quiet();
  expect([withoutNumber(row(id)), page.server.texts[id]!.title, input() ?? null]).toEqual([TYPED, TYPED, null]);
}, 60_000);
it.each<keyof typeof PLACES>(["above the text", "in the tree"])("keeps an unsaved title when a move of its Chapter fails too: %s", async (place) => {
  const { id, input, said } = await failsRename(place, () => jsonResponse({ effect: { kind: "refused", reason: "invalid_title" } }));
  expect(said()).toBe("无法重命名章节。");
  await MOVES["移到其他卷"]!(id);
  await expect.poll(said, { timeout: 20_000 }).toBe("无法移动章节。");
  expect(input()?.value).toBe(TYPED);
  page.server.routes.delete(patch(id));
  await userEvent.click(input()!);
  await userEvent.keyboard("{Enter}");
  await quiet();
  expect([withoutNumber(row(id)), page.server.texts[id]!.title, input() ?? null, said()]).toEqual([TYPED, TYPED, null, undefined]);
}, 60_000);

const TREE = `GET ${P}/manuscript/tree`;
it("has an empty place for the title, and only the name of the Project in the tab, until the first read of the tree ends", async () => {
  page = await start();
  page.server.hold(TREE);
  await page.reload();
  await expect.poll(() => page.shown().editable).toBe(true);
  const top = page.editor().getBoundingClientRect().top;
  expect([element("nav"), control(), heading().textContent, document.title]).toEqual([null, null, "", "Project A"]);
  page.server.releaseAll();
  await expect.poll(() => [heading().textContent, row(), document.title]).toEqual([SHOWN, SHOWN, `${SHOWN} · Project A`]);
  // The text stays at its place.
  expect(page.editor().getBoundingClientRect().top).toBe(top);
});

it("shows the stored title after the first read of the tree failed, and keeps the field with its letters", async () => {
  page = await start();
  page.server.refuse.add(TREE);
  await page.reload();
  // The tree read tries three times, with waits of 0.5 s and 1 s.
  await expect.poll(() => [heading().textContent, page.shown().editable, element("nav")], { timeout: 5_000 }).toEqual([TITLE, true, null]);
  // A title that did not change needs no act.
  await clickAt(0);
  await userEvent.keyboard("{Enter}");
  expect([field(), inText(page)]).toEqual([null, true]);
  await clickAt(0);
  await userEvent.keyboard("新{Enter}");
  expect([field()?.value, document.activeElement === field()]).toEqual([`新${TITLE}`, true]);
  await userEvent.click(page.editor());
  expect([field()?.value, heading().textContent, commands(page)]).toEqual([`新${TITLE}`, `新${TITLE}`, []]);
});

it("gives the focus back to the text of a new Chapter after a rename and a drag in a Project with no other Chapter", async () => {
  const server = await openEmpty((empty) => { empty.hold(`POST ${P}/volumes/${VOLUME}/chapters`); });
  await click("[data-add-chapter]");
  await click('[data-chapter-placement="append"]');
  await userEvent.keyboard("{Enter}");
  const text = () => document.activeElement?.matches("[data-manuscript-editor]");
  // The title has the place that it has in a Project with Chapters.
  expect(titleTop()).toBe(91);
  await expect.poll(text).toBe(true);
  const title = element("nav [data-chapter-title]")!;
  await menu(title.dataset.chapterId!, "rename");
  await userEvent.keyboard("渡口{Enter}");
  await expect.poll(() => [heading().textContent, text()]).toEqual([SHOWN, true]);
  await applyTrustedInput({ operation: "pointer_down", selector: "nav [data-chapter-title]" });
  const { left, bottom } = title.getBoundingClientRect();
  await applyTrustedInput({ operation: "pointer_move", selector: "nav", x: left + 20, y: bottom + 30 });
  expect(element(".chapter-drag-card")?.textContent).toBe(SHOWN);
  await applyTrustedInput({ operation: "pointer_up" });
  expect(text()).toBe(true);
  server.releaseAll();
});

it("shows the next Chapter when a field with an open composition goes away with no end of it", async () => {
  page = await start((server) => { server.hold(SWITCH); });
  await page.copy(CHAPTER_C);
  await userEvent.click(page.button(CHAPTER_B));
  await expect.poll(() => page.shown().title).toBe("Chapter B");
  await expect.poll(() => page.server.isHeld(SWITCH)).toBe(true);
  await clickAt(0);
  await userEvent.keyboard("新");
  field()!.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
  page.server.release(SWITCH);
  await frames(20);
  expect([field()?.value, "arriving" in page.ready()]).toEqual(["新Chapter B", true]);
  // A click of a script moves no focus, so no blur ends the composition.
  page.button(CHAPTER_C).click();
  await expect.poll(() => page.shown().title).toBe("Chapter C");
  await page.opened("Chapter C");
  await quiet();
  expect([field(), page.shown().editable, page.server.texts[CHAPTER_B]!.title]).toEqual([null, true, "新Chapter B"]);
});

it("keeps the open field when another tab takes the edit, and saves it only after the author takes it back", async () => {
  page = await start();
  expect(titleTop()).toBe(91);
  await clickAt(0);
  await userEvent.keyboard("新");
  await editInOtherTab(PROJECT);
  await expect.poll(() => element("[data-read-only-line]")).not.toBeNull();
  await userEvent.click(field()!);
  await userEvent.keyboard("{Enter}");
  expect([field()?.value, commands(page)]).toEqual([`新${NAME}`, []]);
  await expect.poll(() => element("[data-edit-here]:not(:disabled)")).not.toBeNull();
  await click("[data-edit-here]");
  await expect.poll(() => [element("[data-read-only-line]"), page.shown().editable]).toEqual([null, true]);
  expect(field()?.value).toBe(`新${NAME}`);
  await userEvent.click(field()!);
  await userEvent.keyboard("{Enter}");
  await quiet();
  expect([field(), row(), page.server.texts[CHAPTER]!.title]).toEqual([null, first(`新${NAME}`), `新${NAME}`]);
});
