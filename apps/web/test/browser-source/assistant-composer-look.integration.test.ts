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
import { updateReducedMotion } from "../support/browser-command-client.ts";
import { openPanelHost } from "./assistant-panel-harness.ts";
import { baseColour } from "./base-colour.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION } from "./scenario.ts";
import { authorCanSend } from "./send-control.ts";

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
async function renderComposer(runState: "no-run" | "run-works", { saving = false } = {}) {
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    unexpected.push(String(input instanceof Request ? input.url : input));
    throw new Error("unexpected request");
  };
  const panel = openPanelHost();
  panel.host.style.width = "390px";
  await act(async () => {
    panel.root.render(createElement(AssistantComposer, {
      context: { scope, chapterId: CHAPTER, canSubmit: !saving, waitsForSave: saving, baseUrl: location.origin, fetchImpl,
        cryptoImpl: crypto },
      available: true, sending: false, skills: [SKILL], model: assistanceFixture.model,
      ...(runState === "run-works" ? { current: { runId: run.run_id, conversationId: run.conversation_id }, run } : {}),
      onSend: () => false, onHold: () => () => {},
      onRunControl: () => ({ refresh: async () => {}, shown: () => true, selected: () => true }), onStatus: () => {},
      onStopRun: () => {}, onStopsGoOn: () => {},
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
  /** Sets the text of the field in one input event, so that the place starts its move at once. */
  const enter = (text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const model = () => host.querySelector("[data-model-choice]")!.getBoundingClientRect().right;
  const actions = host.querySelector<HTMLElement>(".composer-actions")!;
  return { host, field, view, enter, model, actions, unexpected, close: () => panel.close() };
}

const SEND = () => ({ label: "发送", kind: "send-button", size: [28, 28], radius: "8px", fill: baseColour("--accent"),
  ink: baseColour("--surface"), symbol: { returnArrow: true, square: false } });
const STOP = () => ({ label: "停止", kind: "stop-button", size: [28, 28], radius: "8px", fill: "rgba(0, 0, 0, 0)",
  ink: baseColour("--ink"), symbol: { returnArrow: false, square: true } });
const FRAME = { placeholder: "给写作助手发消息…", width: 350, overflow: false, freeStart: true };

it("shows no send button when the composer cannot send, and the accent button with the white return arrow for a"
  + " message", async () => {
  const composer = await renderComposer("no-run");
  try {
    const empty = await composer.view();
    await userEvent.type(composer.field, "Help.");
    await expect.poll(() => authorCanSend(composer.host)).toBe(true);

    expect({ empty, message: await composer.view(), unexpected: composer.unexpected }).toEqual({
      empty: { ...FRAME, place: null }, message: { ...FRAME, place: SEND() }, unexpected: [] });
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
      .toEqual({ visible: true, outline: "none", border: baseColour("--faint") });
  } finally {
    await composer.close();
  }
});

// The send button and the stop square are symbol buttons, so each shows its name at hover (#2319).
it("shows 停止 at hover of the stop square and 发送 at hover of the arrow", async () => {
  const composer = await renderComposer("run-works");
  const name = async (selector: string) => {
    await userEvent.hover(composer.host.querySelector(selector)!);
    await expect.poll(() => document.querySelector("[data-hover-name]")?.textContent ?? null).not.toBeNull();
    const shown = document.querySelector("[data-hover-name]")!.textContent;
    await userEvent.unhover(composer.host.querySelector(selector)!);
    return shown;
  };
  try {
    const stop = await name(".stop-button");
    await composer.enter("Go on.");
    const send = await name(".send-button");

    expect({ stop, send }).toEqual({ stop: "停止", send: "发送" });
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
    await expect.poll(() => authorCanSend(composer.host)).toBe(true);

    expect({ working, typed: await composer.view(), unexpected: composer.unexpected }).toEqual({
      working: { ...FRAME, place: STOP() }, typed: { ...FRAME, place: SEND() }, unexpected: [] });
  } finally {
    await composer.close();
  }
});

it("moves the model button to the left in 160 ms when the place opens, and at once with reduced motion", async () => {
  const composer = await renderComposer("no-run");
  try {
    const before = composer.model();
    const look = getComputedStyle(composer.actions);
    const timing = { property: look.transitionProperty, duration: look.transitionDuration };
    await composer.enter("Help.");
    // The move is held at its middle, and then ended.
    const moves = composer.actions.getAnimations();
    for (const move of moves) {
      move.pause();
      move.currentTime = 80;
    }
    const half = before - composer.model();
    for (const move of moves) move.finish();
    const moved = before - composer.model();
    await composer.enter("");
    for (const move of composer.actions.getAnimations()) move.finish();
    await updateReducedMotion({ reducedMotion: "reduce" });
    const reduced = { property: getComputedStyle(composer.actions).transitionProperty,
      duration: getComputedStyle(composer.actions).transitionDuration };
    await composer.enter("Help.");
    const instant = { moves: composer.actions.getAnimations().length, moved: before - composer.model() };

    expect({ timing, moves: moves.length, half: half > 0 && half < 36, moved, reduced, instant }).toEqual({
      timing: { property: "width, margin-left", duration: "0.16s, 0.16s" }, moves: 2, half: true, moved: 36,
      reduced: { property: "none", duration: "0s" }, instant: { moves: 0, moved: 36 } });
  } finally {
    await updateReducedMotion({ reducedMotion: "no-preference" });
    await composer.close();
  }
});

it("shows no button and puts the model button back when the text goes while the place still moves", async () => {
  const composer = await renderComposer("no-run");
  try {
    const before = composer.model();
    await composer.enter("H");
    for (const move of composer.actions.getAnimations()) {
      move.pause();
      move.currentTime = 80;
    }
    const moving = before - composer.model() > 0;
    await composer.enter("");

    expect({ moving, view: await composer.view(), moved: before - composer.model() }).toEqual({ moving: true,
      view: { ...FRAME, place: null }, moved: 0 });
  } finally {
    await composer.close();
  }
});

it("shows the line of the keyboard focus of the send button in white inside the button", async () => {
  const composer = await renderComposer("no-run");
  try {
    await userEvent.type(composer.field, "Help.");
    const send = composer.host.querySelector<HTMLButtonElement>("button.send-button")!;
    send.focus();
    const look = getComputedStyle(send);

    expect({ visible: send.matches(":focus-visible"), line: [look.outlineStyle, look.outlineColor, look.outlineOffset] })
      .toEqual({ visible: true, line: ["solid", baseColour("--surface"), "-4px"] });
  } finally {
    await composer.close();
  }
});

// A steering input with no Selection Reference does not wait for the automatic save. With a reference it waits, and
// the stop square stays, because the stop does not wait.
it("shows the arrow for text with no reference and the stop square for text with a reference during the automatic"
  + " save of a Run in progress", async () => {
  const composer = await renderComposer("run-works", { saving: true });
  let keys: string[] = [];
  try {
    await composer.enter("Go on.");
    const plain = await composer.view();
    const canSend = authorCanSend(composer.host);
    keys = addDraftReferences(scope, [{ reference, moved: false,
      label: { chapter: "第 1 章 渡口", part: { kind: "paragraphs", first: 1, last: 1 } } }]) ?? [];
    await expect.poll(() => composer.host.querySelector("[data-selection-reference-label]") !== null).toBe(true);

    expect({ plain: plain.place, canSend, referenced: (await composer.view()).place })
      .toEqual({ plain: SEND(), canSend: true, referenced: STOP() });
  } finally {
    clearDraftReferences(scope, keys);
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
    const look = { height: "24px", border: `1px solid ${baseColour("--line")}`, radius: "6px",
      fill: baseColour("--fill"), text: baseColour("--ink-soft"), size: "12px" };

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

/** The luma of a variable of ui-base.css. */
const lumaOfColour = (variable: `--${string}`) => {
  const [red = 0, green = 0, blue = 0] = baseColour(variable).match(/\d+/g)!.map(Number);
  return 0.299 * red + 0.587 * green + 0.114 * blue;
};

it("shows the remove symbol of a label in the text colour of its control while the pointer is on the control",
  async () => {
    const composer = await renderComposer("no-run");
    const keys = addDraftReferences(scope, [{ reference, moved: false,
      label: { chapter: "第 1 章 渡口", part: { kind: "paragraphs", first: 1, last: 1 } } }]) ?? [];
    try {
      await expect.poll(() => composer.host.querySelector("[data-remove-selection-reference]") !== null).toBe(true);
      const remove = composer.host.querySelector<HTMLButtonElement>("[data-remove-selection-reference]")!;
      // The luma of the darkest point of the symbol, as the browser shows it. A thin stroke has no point darker than its
      // colour, and the layer of a scrolling list can draw it lighter, so the hover is compared with the rest state.
      const darkest = async () => {
        const luma = await lumaOf(remove);
        let value = 255;
        for (let y = 3; y <= 13; y += 0.5) for (let x = 3; x <= 13; x += 0.5) value = Math.min(value, luma(x, y));
        return value;
      };
      await userEvent.hover(composer.field);
      const rest = await darkest();
      await userEvent.hover(remove);

      // The symbol becomes darker by at least a third of the step from `--muted` to `--ink`, in the colour `--ink`.
      await expect.poll(darkest).toBeLessThan(rest - (lumaOfColour("--muted") - lumaOfColour("--ink")) / 3);
      expect(getComputedStyle(remove).color).toBe(baseColour("--ink"));
      expect(composer.unexpected).toEqual([]);
    } finally {
      clearDraftReferences(scope, keys);
      await composer.close();
    }
  });

it("shows the hover fill of the remove button of a label on the ground of the label", async () => {
  const composer = await renderComposer("no-run");
  const keys = addDraftReferences(scope, [{ reference, moved: false,
    label: { chapter: "第 1 章 渡口", part: { kind: "paragraphs", first: 1, last: 1 } } }]) ?? [];
  try {
    await expect.poll(() => composer.host.querySelector("[data-remove-selection-reference]") !== null).toBe(true);
    const remove = composer.host.querySelector<HTMLButtonElement>("[data-remove-selection-reference]")!;
    const ground = getComputedStyle(remove.closest("li")!).backgroundColor;
    await userEvent.hover(remove);
    await expect.poll(() => getComputedStyle(remove).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    expect({ differs: getComputedStyle(remove).backgroundColor !== ground, unexpected: composer.unexpected })
      .toEqual({ differs: true, unexpected: [] });
  } finally {
    clearDraftReferences(scope, keys);
    await composer.close();
  }
});

// A page load and the switch to a Conversation give a Run that the panel did not read yet. The place opens only when the
// read shows that the Run works, so the model button does not move for a Run that ended (#2319).
it.each([
  { name: "an ended Run", status: "completed", changes: [] },
  { name: "a Run that works", status: run.status, changes: ["true"] },
])("keeps the place closed until the read of the Run of a page load shows that it works: $name", async ({ status,
  changes }) => {
  const panel = openPanelHost();
  const draw = (read: GetAgentRunResponse | undefined) => act(async () => {
    panel.root.render(createElement(AssistantComposer, {
      context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, cryptoImpl: crypto,
        fetchImpl: async () => { throw new Error("unexpected request"); } },
      available: true, sending: false, skills: [SKILL], model: assistanceFixture.model,
      current: { runId: run.run_id, conversationId: run.conversation_id }, run: read,
      onSend: () => false, onHold: () => () => {},
      onRunControl: () => ({ refresh: async () => {}, shown: () => true, selected: () => true }), onStatus: () => {},
      onStopRun: () => {}, onStopsGoOn: () => {},
    }));
  });
  try {
    await draw(undefined);
    const actions = panel.host.querySelector<HTMLElement>(".composer-actions")!;
    const first = actions.dataset.open;
    const seen: string[] = [];
    const watch = new MutationObserver(() => seen.push(actions.dataset.open!));
    watch.observe(actions, { attributes: true, attributeFilter: ["data-open"] });
    await draw({ ...run, status } as GetAgentRunResponse);
    watch.disconnect();

    expect({ first, changes: seen }).toEqual({ first: "false", changes });
  } finally {
    await panel.close();
  }
});
