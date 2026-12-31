import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { act, createElement } from "react";
import type { SkillCatalogEntry } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";

import { publishComposerPort, takeKeptTexts, type ComposerPort } from "../../src/composer-port.ts";
import type { ChapterTextReference } from "../../src/selection-reference.ts";
import { addDraftReferences, draftEntries, removeDraftReference } from "../../src/selection-reference-draft.ts";
import {
  BLOCK_IDS, PROPOSAL, SCOPE, blocks, candidateOf, frames, loadWorkspaceStyles, showEditor, unmountEditor,
} from "./manuscript-editor-harness.ts";
import { withActEnvironment } from "./proposal-display-harness.ts";
import { CHAPTER, REVISION } from "./scenario.ts";
import { SOFT_EDGE, softEdgeOf } from "./screenshot-pixels.ts";

// The card of selected text (docs/design/ui-standards.md, "Manuscript"). The composer is a test port here: the send
// of the composer has its own tests (selection-card-send).

const LINE = "江上的雾一直没有散，渡口的人都在等那条迟到的船。";
const { width: windowWidth, height: windowHeight } = { width: innerWidth, height: innerHeight };

beforeAll(loadWorkspaceStyles);

afterEach(async () => {
  await unmountEditor();
  publishComposerPort(SCOPE, undefined);
  takeKeptTexts(SCOPE);
  for (const entry of draftEntries(SCOPE)) removeDraftReference(SCOPE, entry.key);
  sessionStorage.clear();
  vi.restoreAllMocks();
});

afterAll(async () => { await page.viewport(windowWidth, windowHeight); });

function skillsOf(count: number): SkillCatalogEntry[] {
  return Array.from({ length: count }, (_, index) => ({ description: `技能${index + 1}：说明`,
    reference: { name: `skill-${index + 1}`, package_digest: `sha256:${String(index).padStart(64, "0")}` } }));
}

/** Publishes a test port of the composer, with the calls that the card makes. */
function composerPort(change: Partial<ComposerPort> = {}) {
  const calls: unknown[][] = [];
  const port: ComposerPort = { canSend: true, skills: skillsOf(3),
    send: (text, entries) => {
      calls.push(["send", text, entries.length]);
      return true;
    },
    addSkill: (skill) => { calls.push(["skill", skill.name]); },
    reveal: () => { calls.push(["reveal"]); },
    regenerable: undefined, regenerate: () => false,
    ...change };
  publishComposerPort(SCOPE, port);
  return calls;
}

const card = () => document.querySelector<HTMLElement>("[data-selection-card]");
/**
 * Sets the selection of the document, waits for its `selectionchange`, at which the editor reads it, and then for two
 * frames, as `select` does before the card shows.
 */
async function setSelection(start: Text, from: number, end: Text, to: number) {
  const changed = new Promise((resolve) => { document.addEventListener("selectionchange", resolve, { once: true }); });
  document.getSelection()!.setBaseAndExtent(start, from, end, to);
  await changed;
  await frames(2);
}
const field = () => card()!.querySelector<HTMLInputElement>('input[name="selection-card-message"]')!;
const textOf = (editor: HTMLElement, index: number, selector = ":scope > :is(p, h1)") =>
  editor.querySelectorAll(selector)[index]!.firstChild as Text;

/** Selects from `from` in the block `start` to `to` in the block `end`, after a key of the author in the editor. */
async function select(editor: HTMLElement, start: Text, from: number, end: Text, to: number) {
  editor.focus({ preventScroll: true });
  editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
  document.getSelection()!.setBaseAndExtent(start, from, end, to);
  await frames(2);
  await expect.poll(() => card()?.tagName).toBe("DIV");
}


/** 正文 and 小标题. */
const KINDS = '[data-paragraph-action="paragraph"], [data-paragraph-action="heading"]';
/** The rows of the card: the kinds, `*` for the pressed one, the acts, the count, and the other rows. */
function rows() {
  const shown = card()!;
  return {
    kinds: [...shown.querySelectorAll<HTMLButtonElement>(KINDS)].map((kind) =>
      `${kind.getAttribute("aria-label")}${kind.getAttribute("aria-pressed") === "true" ? "*" : ""}${kind.disabled ? " off" : ""}`),
    acts: [...shown.querySelectorAll<HTMLButtonElement>(".text-card-acts button")].map((act) =>
      `${act.textContent}${act.disabled ? " off" : ""}`),
    count: shown.querySelector("[data-selection-count]")!.textContent,
    add: shown.querySelector("[data-add-selection-reference]:enabled") !== null,
    skills: shown.querySelectorAll("[data-selection-skill]:enabled").length,
    field: shown.querySelector('input[name="selection-card-message"]') !== null,
  };
}

it("shows the controls of the paragraph only for a selection in one paragraph, disabled at an open candidate", async () => {
  composerPort();
  const { editor } = await showEditor(blocks({ heading: "第一节" }, "渡口的雾。", "船还没来。"),
    { proposals: [candidateOf(BLOCK_IDS[2]!, "船终于来了。")] });
  const heading = textOf(editor, 0);
  const paragraph = textOf(editor, 1);
  const target = textOf(editor, 2);
  const candidate = editor.querySelector(".block-proposal-text")!.firstChild as Text;
  const seen: Record<string, unknown> = {};
  await select(editor, paragraph, 0, paragraph, 3);
  seen.paragraph = rows();
  await select(editor, heading, 0, heading, 2);
  seen.heading = rows();
  await select(editor, heading, 1, paragraph, 2);
  seen.headingAndParagraph = rows();
  await select(editor, target, 0, target, 2);
  seen.withCandidate = rows();
  await select(editor, candidate, 0, candidate, 4);
  seen.inCandidate = rows();
  const all = { add: true, skills: 3, field: true };
  expect(seen).toEqual({
    paragraph: { kinds: ["正文*", "小标题"], acts: ["上移", "下移 off", "删除段落"], count: "3 字", ...all },
    heading: { kinds: ["正文", "小标题*"], acts: ["上移 off", "下移", "删除段落"], count: "2 字", ...all },
    headingAndParagraph: { kinds: [], acts: [], count: "4 字", ...all },
    withCandidate: { kinds: ["正文* off", "小标题 off"], acts: ["上移 off", "下移 off", "删除段落 off"], count: "2 字", ...all },
    inCandidate: { kinds: [], acts: [], count: "4 字", ...all },
  });
});

it("shows the count only for several paragraphs of one kind, and no card in a read-only Chapter", async () => {
  composerPort();
  const { editor } = await showEditor(blocks("渡口的雾。", "船还没来。"));
  await select(editor, textOf(editor, 0), 2, textOf(editor, 1), 2);
  const several = rows();
  await unmountEditor();
  // A read-only editor takes no focus and has no selection of its own, as for the control before the card.
  const readOnly = await showEditor(blocks("渡口的雾。"), { editable: false });
  readOnly.editor.focus();
  document.getSelection()!.setBaseAndExtent(textOf(readOnly.editor, 0), 0, textOf(readOnly.editor, 0), 2);
  await frames(5);
  expect({ several: several.kinds, count: several.count, readOnly: card() })
    .toEqual({ several: [], count: "5 字", readOnly: null });
});

it("changes the kind of the Block by the present edit, and keeps the selection, the card, and the focus", async () => {
  composerPort();
  const { editor } = await showEditor(blocks("渡口的雾。", "船还没来。"));
  await select(editor, textOf(editor, 1), 0, textOf(editor, 1), 2);
  await userEvent.click(card()!.querySelector('[data-paragraph-action="heading"]')!);
  await expect.poll(() => editor.querySelector("h1")?.textContent).toBe("船还没来。");
  await expect.poll(() => rows().kinds).toEqual(["正文", "小标题*"]);
  await userEvent.click(card()!.querySelector('[data-paragraph-action="heading"]')!);
  expect({ heading: editor.querySelector("h1")?.textContent, focus: document.activeElement === editor,
    selected: document.getSelection()!.toString() }).toEqual({ heading: "船还没来。", focus: true, selected: "船还" });
});

it("moves or removes the paragraph of the selection by the present edit, and the card closes", async () => {
  composerPort();
  const { editor } = await showEditor(blocks("渡口的雾。", "船还没来。", "江水。"));
  const texts = () => [...editor.querySelectorAll(":scope > p")].map((block) => block.textContent);
  const press = async (index: number, action: string) => {
    await select(editor, textOf(editor, index), 0, textOf(editor, index), 2);
    await userEvent.click(card()!.querySelector(`[data-paragraph-action="${action}"]`)!);
    await frames(2);
    return { card: card(), focus: document.activeElement === editor, texts: texts() };
  };
  const closed = { card: null, focus: true };
  expect([await press(1, "up"), await press(0, "delete")]).toEqual([
    { ...closed, texts: ["船还没来。", "渡口的雾。", "江水。"] }, { ...closed, texts: ["渡口的雾。", "江水。"] }]);
});

it("shows no card while the pointer is down, and shows it at the end of the press", async () => {
  composerPort();
  const { editor } = await showEditor(blocks(LINE));
  editor.focus();
  // A key makes the next selection one of the author, as in `select`, so that only the press keeps the card.
  editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
  editor.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
  await setSelection(textOf(editor, 0), 0, textOf(editor, 0), 6);
  const during = card();
  editor.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
  await expect.poll(() => card()?.tagName).toBe("DIV");
  expect({ during, focus: document.activeElement === editor }).toEqual({ during: null, focus: true });
});

it("shows no card during an input-method composition", async () => {
  composerPort();
  const { editor } = await showEditor(blocks(LINE));
  editor.focus();
  // A key makes the next selection one of the author, as in `select`, so that only the composition keeps the card.
  editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
  editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
  await setSelection(textOf(editor, 0), 0, textOf(editor, 0), 6);
  expect(card()).toBeNull();
});

it("takes no focus: Tab goes into the card, Shift+Tab goes back to the selection, and Esc closes it", async () => {
  composerPort();
  const { editor } = await showEditor(blocks("渡口的雾。", "船还没来。"));
  await select(editor, textOf(editor, 1), 0, textOf(editor, 1), 3);
  const shown = { focus: document.activeElement === editor, role: card()!.getAttribute("role"),
    label: card()!.getAttribute("aria-label") };
  await userEvent.tab();
  const tabbed = document.activeElement?.getAttribute("aria-label");
  await userEvent.tab({ shift: true });
  const back = { focus: document.activeElement === editor, selected: document.getSelection()!.toString(),
    card: card() !== null };
  await userEvent.tab();
  await userEvent.keyboard("{Escape}");
  const closed = { card: card(), focus: document.activeElement === editor };
  // The card stays closed for this selection. Tab goes on as before.
  await userEvent.tab();
  expect({ shown, tabbed, back, closed, after: card() }).toEqual({
    shown: { focus: true, role: "dialog", label: "选中文字" }, tabbed: "正文",
    back: { focus: true, selected: "船还没", card: true }, closed: { card: null, focus: true }, after: null });
});

it("keeps the card and its text when the window loses the focus", async () => {
  composerPort();
  const { editor } = await showEditor(blocks(LINE));
  await select(editor, textOf(editor, 0), 0, textOf(editor, 0), 4);
  const away = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  // The focus leaves the editor because the window loses it.
  editor.blur();
  await frames(3);
  const fromEditor = card() !== null;
  away.mockRestore();
  await select(editor, textOf(editor, 0), 0, textOf(editor, 0), 4);
  await userEvent.click(field());
  await userEvent.keyboard("改短");
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  field().blur();
  await frames(3);
  expect({ fromEditor, card: card() !== null, text: card() === null ? undefined : field().value,
    kept: takeKeptTexts(SCOPE).texts }).toEqual({ fromEditor: true, card: true, text: "改短", kept: [] });
});

it("sends the text of the field by the composer at Enter, and Enter with no send keeps the text", async () => {
  const calls = composerPort({ canSend: false });
  const { editor } = await showEditor(blocks(LINE));
  await select(editor, textOf(editor, 0), 0, textOf(editor, 0), 4);
  await userEvent.click(field());
  await userEvent.keyboard("改短{Enter}");
  const blocked = { calls: [...calls], text: field().value,
    arrow: card()!.querySelector("[data-selection-card-send]") !== null };
  const sending = composerPort();
  await expect.poll(() => card()!.querySelector("[data-selection-card-send]") !== null).toBe(true);
  // The Enter that ends an input-method composition does not send.
  field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
  const composed = [...sending];
  await userEvent.keyboard("{Enter}");
  expect({ blocked, composed, sent: sending, card: card(), focus: document.activeElement === editor, kept: takeKeptTexts(SCOPE).texts })
    .toEqual({ blocked: { calls: [], text: "改短", arrow: false }, composed: [], sent: [["send", "改短", 1]], card: null,
      focus: true,
      kept: [] });
});

it("puts the text of the field and its references into the composer when the card closes", async () => {
  composerPort();
  const { editor } = await showEditor(blocks("渡口的雾。", "船还没来。"));
  await select(editor, textOf(editor, 1), 0, textOf(editor, 1), 3);
  await userEvent.click(field());
  await userEvent.keyboard("改短");
  const marked = CSS.highlights.get("selection-card")?.size;
  // A click in the editor ends the card.
  await userEvent.click(editor.querySelector("p")!);
  const clicked = { card: card(), kept: takeKeptTexts(SCOPE).texts, references: draftEntries(SCOPE).length,
    marked, after: CSS.highlights.has("selection-card") };
  for (const entry of draftEntries(SCOPE)) removeDraftReference(SCOPE, entry.key);
  // An end of the editor, as at a switch of the Chapter, ends the card too.
  await select(editor, textOf(editor, 0), 0, textOf(editor, 0), 2);
  await userEvent.click(field());
  await userEvent.keyboard("再看看");
  await unmountEditor();
  expect({ clicked, unmounted: takeKeptTexts(SCOPE).texts, references: draftEntries(SCOPE).length }).toEqual({
    clicked: { card: null, kept: ["改短"], references: 1, marked: 1, after: false }, unmounted: ["再看看"],
    references: 1 });
});

it("adds the references with 添加到对话 or a Skill, by the composer", async () => {
  const calls = composerPort();
  const { editor } = await showEditor(blocks(LINE));
  await select(editor, textOf(editor, 0), 0, textOf(editor, 0), 4);
  const names = [...card()!.querySelectorAll("[data-selection-skill]")].map((row) => row.textContent);
  await userEvent.click(card()!.querySelector("[data-add-selection-reference]")!);
  const added = { card: card(), references: draftEntries(SCOPE).length, calls: [...calls] };
  for (const entry of draftEntries(SCOPE)) removeDraftReference(SCOPE, entry.key);
  await select(editor, textOf(editor, 0), 4, textOf(editor, 0), 8);
  await userEvent.click(card()!.querySelector('[data-selection-skill="skill-2"]')!);
  expect({ names, added, skill: { card: card(), references: draftEntries(SCOPE).length, calls: calls.slice(1) } })
    .toEqual({ names: ["技能1", "技能2", "技能3"],
      added: { card: null, references: 1, calls: [["reveal"]] },
      skill: { card: null, references: 1, calls: [["skill", "skill-2"]] } });
});

it.each([[1440, 860], [1000, 700]])("keeps the card in a window of %i × %i px with many Skills, and the list scrolls",
  async (width, height) => {
    await page.viewport(width, height);
    composerPort({ skills: skillsOf(20) });
    const { editor } = await showEditor(blocks(LINE.repeat(6), LINE), { height: `${height}px` });
    await select(editor, textOf(editor, 1), 0, textOf(editor, 1), 4);
    const box = card()!.getBoundingClientRect();
    const list = card()!.querySelector<HTMLElement>(".text-card-skill-list")!;
    // The list has its own limit: four rows and a half, so that a cut row shows that more follow.
    expect({ inside: box.top >= 0 && box.bottom <= innerHeight && box.right <= innerWidth,
      scrolls: list.scrollHeight > list.clientHeight, limit: list.clientHeight <= 135,
      ...await softEdgeOf(list),
      field: field().getBoundingClientRect().bottom <= box.bottom })
      .toEqual({ inside: true, scrolls: true, limit: true, ...SOFT_EDGE, field: true });
  });

/** Fills the draft of the composer with references to another Chapter text. */
function fillDraft() {
  addDraftReferences(SCOPE, Array.from({ length: 8 }, (_, index) => {
    const reference: ChapterTextReference = { kind: "chapter_text", chapter_id: CHAPTER,
      base_authoritative_revision_id: REVISION, coordinate_profile: "storyos.editor.utf16-code-unit.v1",
      start: { manuscript_block_id: BLOCK_IDS[2]!, offset: index }, end: { manuscript_block_id: BLOCK_IDS[2]!,
        offset: index + 1 } };
    return { reference, label: { chapter: "第一章", part: { kind: "paragraphs", first: 3, last: 3 } }, moved: false };
  }), new Set());
}

it("shows no card for a selection that the program makes, and a card after a key of the author", async () => {
  composerPort();
  const { editor } = await showEditor(blocks(LINE));
  // A search match: the editor takes the focus and the program selects the text.
  editor.focus();
  document.getSelection()!.setBaseAndExtent(textOf(editor, 0), 0, textOf(editor, 0), 6);
  await frames(5);
  const programmed = card();
  await select(editor, textOf(editor, 0), 2, textOf(editor, 0), 6);
  expect({ programmed, authored: rows().count }).toEqual({ programmed: null, authored: "4 字" });
});

it("keeps the card closed after 添加到对话, also at a scroll or a new size of the window", async () => {
  composerPort();
  const { editor, panel } = await showEditor(blocks(LINE, LINE.repeat(40)));
  await select(editor, textOf(editor, 0), 0, textOf(editor, 0), 4);
  await userEvent.click(card()!.querySelector("[data-add-selection-reference]")!);
  panel.scrollTop = 10;
  panel.dispatchEvent(new Event("scroll"));
  dispatchEvent(new Event("resize"));
  await frames(3);
  expect({ card: card(), references: draftEntries(SCOPE).length }).toEqual({ card: null, references: 1 });
});

it("disables each Skill and 添加到对话 while the draft of the composer cannot hold the references", async () => {
  composerPort();
  fillDraft();
  const { editor } = await showEditor(blocks(LINE));
  await select(editor, textOf(editor, 0), 0, textOf(editor, 0), 4);
  expect({ ...rows(), rows: card()!.querySelectorAll("[data-selection-skill]").length }).toEqual({ kinds: ["正文*", "小标题"],
    acts: ["上移 off", "下移 off", "删除段落"], count: "4 字", add: false, skills: 0, rows: 3, field: true });
});

it("keeps the whole card in the window over a selection that fills the window", async () => {
  await page.viewport(1000, 700);
  composerPort();
  const { editor } = await showEditor(blocks(LINE.repeat(60)), { height: "700px" });
  const text = textOf(editor, 0);
  await select(editor, text, 0, text, text.length);
  const box = card()!.getBoundingClientRect();
  expect({ inside: box.top >= 0 && box.bottom <= innerHeight, whole: card()!.scrollHeight <= card()!.clientHeight + 1,
    tall: box.height > 200 }).toEqual({ inside: true, whole: true, tall: true });
});

it("places the card again at a scroll of the editor and a new window size, not at a scroll of the Skills", async () => {
  await page.viewport(1800, 700);
  composerPort({ skills: skillsOf(20) });
  const { editor, panel } = await showEditor(blocks(LINE.repeat(3), LINE), { height: "100vh" });
  await select(editor, textOf(editor, 1), 0, textOf(editor, 1), 4);
  const list = card()!.querySelector<HTMLElement>(".text-card-skill-list")!;
  // The first answer of the observer of the editor size comes after the first frames.
  await frames(3);
  const reads = vi.spyOn(panel, "getBoundingClientRect");
  list.scrollTop = 60;
  list.dispatchEvent(new Event("scroll"));
  await frames(3);
  const listScroll = { reads: reads.mock.calls.length, scrollTop: list.scrollTop };
  reads.mockRestore();
  await page.viewport(1800, 420);
  await frames(3);
  const box = card()!.getBoundingClientRect();
  // A new side space of the window moves the page of the manuscript, and the editor keeps its size.
  const width = editor.getBoundingClientRect().width;
  await page.viewport(2000, 420);
  await frames(3);
  const end = document.getSelection()!.getRangeAt(0).getClientRects();
  const edge = panel.getBoundingClientRect();
  const x = Math.max(edge.left + 24, Math.min([...end].at(-1)!.right, edge.right - 24 - 272));
  expect({ listScroll, inside: box.top >= 0 && box.bottom <= innerHeight, width: editor.getBoundingClientRect().width,
    x: Math.round(card()!.getBoundingClientRect().left) }).toEqual({ listScroll: { reads: 0, scrollTop: 60 },
    inside: true, width, x: Math.round(x) });
});

it("hides the card while its selection is out of view, and keeps its text", async () => {
  composerPort();
  const { editor, panel } = await showEditor(blocks(LINE, LINE.repeat(60)));
  await select(editor, textOf(editor, 0), 0, textOf(editor, 0), 4);
  await userEvent.click(field());
  await userEvent.keyboard("改短");
  panel.scrollTop = panel.scrollHeight;
  panel.dispatchEvent(new Event("scroll"));
  await expect.poll(() => card()?.hidden).toBe(true);
  const away = { kept: takeKeptTexts(SCOPE).texts, references: draftEntries(SCOPE).length };
  panel.scrollTop = 0;
  panel.dispatchEvent(new Event("scroll"));
  await expect.poll(() => card()?.hidden).toBe(false);
  // The next update keeps the card too.
  dispatchEvent(new Event("resize"));
  await frames(3);
  expect({ away, text: field().value, hidden: card()!.hidden })
    .toEqual({ away: { kept: [], references: 0 }, text: "改短", hidden: false });
});

it("goes from the selection into the card at Tab, before the controls of an open candidate", async () => {
  composerPort();
  const { editor } = await showEditor(blocks("渡口的雾。", "船还没来。"),
    { proposals: [candidateOf(BLOCK_IDS[0]!, "渡口的雾散了。")] });
  await select(editor, textOf(editor, 0), 0, textOf(editor, 0), 2);
  await userEvent.tab();
  const tabbed = card()?.contains(document.activeElement) === true ? document.activeElement!.textContent : undefined;
  await userEvent.tab({ shift: true });
  expect({ tabbed, back: document.activeElement === editor, card: card() !== null })
    .toEqual({ tabbed: "下移", back: true, card: true });
});

it("keeps the card at Esc during an input-method composition in the field", async () => {
  composerPort();
  const { editor } = await showEditor(blocks(LINE));
  await select(editor, textOf(editor, 0), 0, textOf(editor, 0), 4);
  await userEvent.click(field());
  field().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true }));
  await frames(2);
  const composed = card() !== null;
  await userEvent.keyboard("{Escape}");
  expect({ composed, after: card() }).toEqual({ composed: true, after: null });
});

it("has the look of the standard: symbol buttons, rows, the field, and its words", async () => {
  composerPort();
  const { editor } = await showEditor(blocks(LINE));
  await select(editor, textOf(editor, 0), 0, textOf(editor, 0), 4);
  await userEvent.click(field());
  await userEvent.keyboard("改");
  const probe = document.body.appendChild(document.createElement("span"));
  probe.style.cssText = "color: var(--faint); background: var(--surface)";
  const { color: faint, backgroundColor: surface } = getComputedStyle(probe);
  probe.remove();
  const size = (selector: string) => {
    const box = card()!.querySelector(selector)!.getBoundingClientRect();
    return `${box.width}x${box.height}`;
  };
  const start = (row: Element) => row.querySelector(".menu-label")!.getBoundingClientRect().left;
  const box = getComputedStyle(card()!.querySelector(".text-card-field")!);
  expect({
    kind: size('[data-paragraph-action="paragraph"]'), send: size("[data-selection-card-send]"),
    labels: new Set([card()!.querySelector("[data-add-selection-reference]")!,
      ...card()!.querySelectorAll("[data-selection-skill]")].map(start)).size,
    placeholder: field().placeholder, label: field().getAttribute("aria-label"),
    placeholderColor: getComputedStyle(field(), "::placeholder").color,
    focus: { border: box.borderTopColor, ground: box.backgroundColor, ring: getComputedStyle(field()).outlineStyle },
  }).toEqual({ kind: "28x28", send: "28x28", labels: 1, placeholder: "让助手怎么改这段…", label: "让助手怎么改这段",
    placeholderColor: faint, focus: { border: faint, ground: surface, ring: "none" } });
});
