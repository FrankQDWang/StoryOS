import { act, createElement } from "react";
import { beforeAll, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { GetAgentRunResponse, SkillCatalogEntry }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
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

/** The number of separate runs of ink on the row `y` from `left` to `right`. */
function runs(ink: Ink, y: number, left: number, right: number) {
  let count = 0;
  let inside = false;
  for (let x = left; x <= right; x += 0.5) {
    if (ink(x, y) && !inside) count += 1;
    inside = ink(x, y);
  }
  return count;
}

/** The width of the ink on the row `y` from `left` to `right`, from its first point to its last point. */
function inkWidth(ink: Ink, y: number, left: number, right: number) {
  const points: number[] = [];
  for (let x = left; x <= right; x += 0.5) if (ink(x, y)) points.push(x);
  return points.length === 0 ? 0 : points[points.length - 1]! - points[0]! + 0.5;
}

/**
 * The symbol of the round button of 28 px as the browser shows it: ink in its middle, two separate bars on three rows
 * across its middle, or an arrow up: one narrow stem on a low row and a head at least 4 px wider on a high row. A point
 * inside the circle and outside the symbol gives the background.
 */
async function roundSymbol(button: Element) {
  const ink = await inkOf(button, [7, 7]);
  const head = inkWidth(ink, 12, 6, 22);
  const stem = inkWidth(ink, 17, 6, 22);
  return { drawn: inked(ink, [6, 6, 22, 22]), twoBars: [11, 14, 17].every((y) => runs(ink, y, 6, 22) === 2),
    arrowUp: runs(ink, 17, 6, 22) === 1 && stem <= 3 && head >= stem + 4 };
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
      available: true, sending: false, skills: [SKILL],
      ...(runState === "run-works" ? { current: { runId: run.run_id, conversationId: run.conversation_id }, run } : {}),
      onSend: () => false, onHold: () => () => {},
      onRunControl: () => ({ refresh: async () => {}, selected: () => true }), onStatus: () => {},
    }));
  });
  const { host } = panel;
  const field = host.querySelector<HTMLTextAreaElement>("textarea[name=assistant-message]")!;
  const view = async () => {
    const send = host.querySelector<HTMLButtonElement>("button.send-button")!;
    const stop = host.querySelector<HTMLButtonElement>("button[data-cancel-agent-run]");
    const form = host.querySelector<HTMLFormElement>("form.composer")!;
    const row = host.querySelector(".composer-controls")!.getBoundingClientRect();
    const actions = host.querySelector(".composer-actions")!.getBoundingClientRect();
    const style = getComputedStyle(send);
    return {
      placeholder: field.placeholder,
      send: { label: send.getAttribute("aria-label"), disabled: send.disabled, text: send.textContent,
        symbol: await roundSymbol(send), fill: style.backgroundColor, border: style.borderTopColor, arrow: style.color,
        opacity: style.opacity },
      stop: stop === null ? null : { text: stop.textContent,
        gap: send.getBoundingClientRect().left - stop.getBoundingClientRect().right },
      width: Math.round(form.getBoundingClientRect().width),
      overflow: form.scrollWidth > form.clientWidth,
      // The actions stay at the right end of the bottom row.
      freeStart: actions.left - row.left >= 200,
    };
  };
  return { host, field, view, unexpected, close: () => panel.close() };
}

const ARROW = { drawn: true, twoBars: false, arrowUp: true };

it("shows a dark filled send button when the composer can send and an outlined one when it cannot", async () => {
  const composer = await renderComposer("no-run");
  try {
    const empty = await composer.view();
    await userEvent.type(composer.field, "Help.");
    await expect.poll(() => composer.host.querySelector<HTMLButtonElement>("button.send-button")?.disabled).toBe(false);

    const outlined = { label: "发送", disabled: true, text: "", symbol: ARROW, fill: "rgba(0, 0, 0, 0)",
      border: "rgb(223, 220, 215)", arrow: "rgb(170, 167, 160)", opacity: "1" };
    const filled = { label: "发送", disabled: false, text: "", symbol: ARROW, fill: "rgb(35, 34, 30)",
      border: "rgb(35, 34, 30)", arrow: "rgb(251, 251, 250)", opacity: "1" };
    expect({ empty, message: await composer.view(), unexpected: composer.unexpected }).toEqual({
      empty: { placeholder: "给写作助手发消息…", send: outlined, stop: null, width: 350, overflow: false, freeStart: true },
      message: { placeholder: "给写作助手发消息…", send: filled, stop: null, width: 350, overflow: false, freeStart: true },
      unexpected: [],
    });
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

it("shows a pause symbol of two bars and the text button 停止 at its left while a Run works with an empty field", async () => {
  const composer = await renderComposer("run-works");
  try {
    const { stop, ...working } = await composer.view();

    expect({ working, stopText: stop?.text, clearGap: stop !== null && stop.gap >= 8,
      unexpected: composer.unexpected }).toEqual({
      working: { placeholder: "给写作助手发消息…", send: { label: "暂停", disabled: false, text: "",
        symbol: { drawn: true, twoBars: true, arrowUp: false }, fill: "rgb(35, 34, 30)", border: "rgb(35, 34, 30)",
        arrow: "rgb(251, 251, 250)", opacity: "1" },
      width: 350, overflow: false, freeStart: true },
      stopText: "停止",
      clearGap: true,
      unexpected: [],
    });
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

    expect({ reference: await label("[data-selection-reference-label]"), skill: await label("[data-skill-chip]"),
      overflow: (await composer.view()).overflow, unexpected: composer.unexpected }).toEqual({
      // Only the Skill label has a symbol before its name.
      reference: { look, text: "第 1 章 渡口（第 1 段）", beforeName: false, remove: ["移除引用", true] },
      skill: { look, text: "dialogue-style-guide", beforeName: true, remove: ["移除技能", true] },
      overflow: false,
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
