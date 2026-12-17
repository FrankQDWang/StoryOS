import { act, createElement } from "react";
import { beforeAll, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { GetAgentRunResponse, SkillCatalogEntry }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import { AssistantComposer } from "../../src/assistant-composer.tsx";
import { addDraftReferences, clearDraftReferences } from "../../src/selection-reference-draft.ts";
import type { ChapterTextReference } from "../../src/selection-reference.ts";
import { openPanelHost } from "./assistant-panel-harness.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION } from "./scenario.ts";

const scope = { owner_user_id: OWNER, project_id: PROJECT };
// The golden Run is `queued`, so it is a Run that works.
const run = { ...agentRunFixture, project_scope: scope } as GetAgentRunResponse;
const SKILL: SkillCatalogEntry = { reference: { name: "dialogue-style-guide", package_digest: `sha256:${"a".repeat(64)}` },
  description: "对话风格的用法说明。" };
const reference: ChapterTextReference = { kind: "chapter_text", chapter_id: CHAPTER,
  base_authoritative_revision_id: REVISION, coordinate_profile: "storyos.editor.utf16-code-unit.v1",
  start: { manuscript_block_id: BLOCK, offset: 0 }, end: { manuscript_block_id: BLOCK, offset: 4 } };

beforeAll(async () => {
  // The panel colours are the variables of the workspace style sheet.
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

type Ink = (x: number, y: number) => boolean;

/** The luma of the screenshot of `element` as the browser shows it, at a point in CSS pixels of the element. */
async function lumaOf(element: Element) {
  const image = new Image();
  image.src = `data:image/png;base64,${await page.screenshot({ element, save: false })}`;
  await image.decode();
  const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, image.width, image.height);
  const scale = image.width / element.getBoundingClientRect().width;
  const luma = (x: number, y: number) => {
    const at = (Math.floor(y * scale) * image.width + Math.floor(x * scale)) * 4;
    return 0.299 * data[at]! + 0.587 * data[at + 1]! + 0.114 * data[at + 2]!;
  };
  return luma;
}

/** True at a point of `element` where the luma differs by more than 40 from the luma at `background`. */
async function inkOf(element: Element, background: [number, number]): Promise<Ink> {
  const luma = await lumaOf(element);
  const ground = luma(...background);
  return (x, y) => Math.abs(luma(x, y) - ground) > 40;
}

/** True when `ink` has a point in the box from `left`, `top` to `right`, `bottom`. */
function inked(ink: Ink, [left, top, right, bottom]: [number, number, number, number]) {
  for (let y = top; y <= bottom; y += 0.5) for (let x = left; x <= right; x += 0.5) if (ink(x, y)) return true;
  return false;
}

/** The width of the ink on the row `y` from `left` to `right`, from its first point to its last point. */
function inkWidth(ink: Ink, y: number, left: number, right: number) {
  const points: number[] = [];
  for (let x = left; x <= right; x += 0.5) if (ink(x, y)) points.push(x);
  return points.length === 0 ? 0 : points[points.length - 1]! - points[0]! + 0.5;
}

/**
 * The symbol of the button of 28 px as the browser shows it. The return arrow has a bar of at least 7 px across the
 * row 15.5 and no ink in the upper middle. The stop square has ink in the upper middle, at most 13 px wide, and no ink
 * near the corners of the button. The ground is the point 4, 14, left of each symbol.
 */
async function symbolOf(button: Element) {
  const ink = await inkOf(button, [4, 14]);
  const upperMiddle = inked(ink, [14, 9, 16, 11.5]);
  return { returnArrow: inkWidth(ink, 15.5, 6, 22) >= 7 && !upperMiddle,
    square: upperMiddle && !inked(ink, [4, 4, 7, 7]) && inkWidth(ink, 14, 4, 24) <= 13 };
}

/** The marks of a label as the browser shows them: ink left of the name, and ink in the remove control. */
async function labelMarks(label: Element) {
  const box = label.getBoundingClientRect();
  const name = label.querySelector(".reference-label")!.getBoundingClientRect().left - box.left;
  const remove = label.querySelector("button")!;
  return { beforeName: inked(await inkOf(label, [3, 12]), [3, 6, name - 1, 18]),
    remove: [remove.getAttribute("aria-label"), inked(await inkOf(remove, [1, 1]), [3, 3, 13, 13])] };
}

/** The look of a label of the next message. */
function labelLook(label: Element) {
  const style = getComputedStyle(label);
  return { height: style.height, border: `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`,
    radius: style.borderTopLeftRadius, fill: style.backgroundColor, text: style.color, size: style.fontSize };
}

/** Renders the composer in a panel of 390 px, so that the composer is 350 px wide. */
async function renderComposer(runState: "no-run" | "run-works") {
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    unexpected.push(String(input instanceof Request ? input.url : input));
    throw new Error("unexpected request");
  };
  const panel = openPanelHost();
  panel.host.style.width = "390px";
  await act(async () => {
    panel.root.render(createElement(AssistantComposer, {
      context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto },
      available: true, sending: false, skills: [SKILL], model: assistanceFixture.model,
      ...(runState === "run-works" ? { current: { runId: run.run_id, conversationId: run.conversation_id }, run } : {}),
      onSend: () => false, onHold: () => () => {},
      onRunControl: () => ({ refresh: async () => {}, selected: () => true }), onStatus: () => {},
    }));
  });
  const { host } = panel;
  const field = host.querySelector<HTMLTextAreaElement>("textarea[name=assistant-message]")!;
  const view = async () => {
    // The place of the send button grows in 160 ms, so the view waits for its end.
    await Promise.all(host.querySelector(".composer-actions")!.getAnimations().map((move) => move.finished));
    const button = host.querySelector<HTMLButtonElement>(".composer-actions button");
    const form = host.querySelector<HTMLFormElement>("form.composer")!;
    const row = host.querySelector(".composer-controls")!.getBoundingClientRect();
    const actions = host.querySelector(".composer-actions")!.getBoundingClientRect();
    const style = button === null ? null : getComputedStyle(button);
    return {
      placeholder: field.placeholder,
      // The place of the send button: no button, the send button, or the stop square.
      place: button === null || style === null ? null : { label: button.getAttribute("aria-label"),
        kind: button.className, size: [button.offsetWidth, button.offsetHeight], radius: style.borderTopLeftRadius,
        fill: style.backgroundColor, symbol: await symbolOf(button),
        ink: getComputedStyle(button.querySelector(".stop-square") ?? button).getPropertyValue(
          button.querySelector(".stop-square") === null ? "color" : "background-color") },
      width: Math.round(form.getBoundingClientRect().width),
      overflow: form.scrollWidth > form.clientWidth,
      // The actions stay at the right end of the bottom row.
      freeStart: actions.left - row.left >= 200,
    };
  };
  return { host, field, view, unexpected, close: () => panel.close() };
}

const SEND = { label: "发送", kind: "send-button", size: [28, 28], radius: "8px", fill: "rgb(198, 98, 63)",
  ink: "rgb(255, 255, 255)", symbol: { returnArrow: true, square: false } };
const STOP = { label: "停止", kind: "stop-button", size: [28, 28], radius: "8px", fill: "rgba(0, 0, 0, 0)",
  ink: "rgb(35, 34, 30)", symbol: { returnArrow: false, square: true } };
const FRAME = { placeholder: "给写作助手发消息…", width: 350, overflow: false, freeStart: true };

it("shows no send button when the composer cannot send, and the accent button with the white return arrow for a"
  + " message", async () => {
  const composer = await renderComposer("no-run");
  try {
    const empty = await composer.view();
    await userEvent.type(composer.field, "Help.");
    await expect.poll(() => composer.host.querySelector(".send-button") !== null).toBe(true);

    expect({ empty, message: await composer.view(), unexpected: composer.unexpected }).toEqual({
      empty: { ...FRAME, place: null }, message: { ...FRAME, place: SEND }, unexpected: [] });
  } finally {
    await composer.close();
  }
});

it("shows the keyboard focus of the message field on the border of the composer, and no line on the field", async () => {
  // This file links ui-base.css after the style sheet of the composer, so its focus outline comes later.
  const composer = await renderComposer("no-run");
  try {
    await userEvent.type(composer.field, "Help.");
    const field = getComputedStyle(composer.field);

    expect({ visible: composer.field.matches(":focus-visible"), outline: field.outlineStyle,
      border: getComputedStyle(composer.host.querySelector("form.composer")!).borderTopColor })
      .toEqual({ visible: true, outline: "none", border: "rgb(170, 167, 160)" });
  } finally {
    await composer.close();
  }
});

it("shows the stop square in the place of the send button while a Run works with an empty field, and the arrow"
  + " for a message", async () => {
  const composer = await renderComposer("run-works");
  try {
    const working = await composer.view();
    await userEvent.type(composer.field, "Go on.");
    await expect.poll(() => composer.host.querySelector(".send-button") !== null).toBe(true);

    expect({ working, typed: await composer.view(), unexpected: composer.unexpected }).toEqual({
      working: { ...FRAME, place: STOP }, typed: { ...FRAME, place: SEND }, unexpected: [] });
  } finally {
    await composer.close();
  }
});

it("moves the model button to the left in 160 ms when the send button shows, and at once with reduced motion",
  async () => {
  const composer = await renderComposer("no-run");
  try {
    const model = () => composer.host.querySelector("[data-model-choice]")!.getBoundingClientRect().right;
    const actions = composer.host.querySelector(".composer-actions")!;
    const before = model();
    await userEvent.type(composer.field, "Help.");
    const moves = actions.getAnimations().map((move) => ({ property: (move as CSSTransition).transitionProperty,
      duration: move.effect?.getTiming().duration }));
    await Promise.all(actions.getAnimations().map((move) => move.finished));
    // The rule for reduced motion is in the style sheet of the composer.
    const reduced = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules])
      .filter((rule): rule is CSSMediaRule => rule instanceof CSSMediaRule
        && rule.conditionText === "(prefers-reduced-motion: reduce)")
      .flatMap((rule) => [...rule.cssRules]).filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule)
      .map((rule) => [rule.selectorText, rule.style.transitionProperty]);

    expect({ moves, moved: before - model(), reduced }).toEqual({
      moves: [{ property: "margin-left", duration: 160 }, { property: "width", duration: 160 }], moved: 36,
      reduced: [[".composer-actions", "none"]] });
  } finally {
    await composer.close();
  }
});

it("shows no button and puts the model button back when the text goes while the place still moves", async () => {
  const composer = await renderComposer("no-run");
  try {
    const model = () => composer.host.querySelector("[data-model-choice]")!.getBoundingClientRect().right;
    const before = model();
    await userEvent.type(composer.field, "H");
    const moving = composer.host.querySelector(".composer-actions")!.getAnimations().length > 0;
    await userEvent.keyboard("{Backspace}");
    await Promise.all(composer.host.querySelector(".composer-actions")!.getAnimations().map((move) => move.finished));

    expect({ moving, view: await composer.view(), moved: before - model() }).toEqual({ moving: true,
      view: { ...FRAME, place: null }, moved: 0 });
  } finally {
    await composer.close();
  }
});

it("gives the composer 8 px free below the conversation and a soft edge of 4 px only while more text follows",
  async () => {
  const composer = await renderComposer("no-run");
  try {
    const body = composer.host;
    body.classList.add("assistant-body");
    const dock = body.querySelector(".composer-dock")!;
    const edge = () => {
      const look = getComputedStyle(dock, "::before");
      return { height: look.height, right: look.right, bottom: look.bottom, opacity: look.opacity };
    };
    body.setAttribute("data-conversation-more", "false");
    const last = edge();
    body.setAttribute("data-conversation-more", "true");

    expect({ free: getComputedStyle(dock).paddingTop, last, more: edge() }).toEqual({ free: "8px",
      // The edge leaves the scrollbar of the conversation clear at the right.
      last: { height: "4px", right: "12px", bottom: `${dock.getBoundingClientRect().height}px`, opacity: "0" },
      more: { height: "4px", right: "12px", bottom: `${dock.getBoundingClientRect().height}px`, opacity: "1" } });
  } finally {
    await composer.close();
  }
});

it("gives a reference label and a Skill label one look, and shows the Skill with its symbol and no $", async () => {
  const composer = await renderComposer("no-run");
  const keys = addDraftReferences(scope, [{ reference, moved: false,
    label: { chapter: "第 1 章 渡口", part: { kind: "paragraphs", first: 1, last: 1 } } }]) ?? [];
  try {
    await userEvent.type(composer.field, "$");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => composer.host.querySelector("[data-skill-chip]") !== null).toBe(true);
    const label = async (selector: string) => {
      const item = composer.host.querySelector(selector)!;
      return { look: labelLook(item), text: item.querySelector(".reference-label")?.textContent,
        ...await labelMarks(item) };
    };
    const look = { height: "24px", border: "1px solid rgb(236, 233, 229)", radius: "6px",
      fill: "rgb(240, 238, 234)", text: "rgb(63, 61, 56)", size: "12px" };

    // A chip with no text does not let the author send, so no send button shows.
    expect({ reference: await label("[data-selection-reference-label]"), skill: await label("[data-skill-chip]"),
      overflow: (await composer.view()).overflow, place: (await composer.view()).place,
      unexpected: composer.unexpected }).toEqual({
      // Only the Skill label has a symbol before its name.
      reference: { look, text: "第 1 章 渡口（第 1 段）", beforeName: false, remove: ["移除引用", true] },
      skill: { look, text: "dialogue-style-guide", beforeName: true, remove: ["移除技能", true] },
      overflow: false,
      place: null,
      unexpected: [],
    });
  } finally {
    clearDraftReferences(scope, keys);
    await composer.close();
  }
});

// The luma of the text colour of the panel (`--ink`, #23221e) and of the muted colour (`--muted`, #77756e).
const INK_LUMA = 0.299 * 0x23 + 0.587 * 0x22 + 0.114 * 0x1e;
const MUTED_LUMA = 0.299 * 0x77 + 0.587 * 0x75 + 0.114 * 0x6e;

it("shows the remove symbol of a label in the text colour of its control while the pointer is on the control",
  async () => {
    const composer = await renderComposer("no-run");
    const keys = addDraftReferences(scope, [{ reference, moved: false,
      label: { chapter: "第 1 章 渡口", part: { kind: "paragraphs", first: 1, last: 1 } } }]) ?? [];
    try {
      await expect.poll(() => composer.host.querySelector("[data-remove-selection-reference]") !== null).toBe(true);
      const remove = composer.host.querySelector<HTMLButtonElement>("[data-remove-selection-reference]")!;
      await userEvent.hover(remove);
      // The colour of the darkest point of the symbol, as the browser shows it. A thin stroke has no point darker than
      // its colour.
      const colour = async () => {
        const luma = await lumaOf(remove);
        let darkest = 255;
        for (let y = 3; y <= 13; y += 0.5) for (let x = 3; x <= 13; x += 0.5) darkest = Math.min(darkest, luma(x, y));
        return Math.abs(darkest - INK_LUMA) < Math.abs(darkest - MUTED_LUMA) ? "ink" : "muted";
      };

      await expect.poll(colour).toBe("ink");
      expect(composer.unexpected).toEqual([]);
    } finally {
      clearDraftReferences(scope, keys);
      await composer.close();
    }
  });
