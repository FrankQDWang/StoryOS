import { act, createElement } from "react";
import { beforeAll, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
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

/**
 * The symbol in `element` as the browser draws it: each painted shape with a size is a `bar` when its height is more
 * than two times its width, else a `shape`. `apart` is true when no shape starts left of the end of the shape before.
 */
function drawing(element: Element) {
  const shapes = [...element.querySelectorAll("svg *")]
    .map((shape) => ({ box: shape.getBoundingClientRect(), style: getComputedStyle(shape) }))
    .filter(({ box, style }) => box.width > 0 && box.height > 0 && (style.fill !== "none" || style.stroke !== "none"));
  return { parts: shapes.map(({ box }) => box.height > 2 * box.width ? "bar" : "shape"),
    apart: shapes.every(({ box }, index) => index === 0 || box.left >= shapes[index - 1]!.box.right) };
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
      onSend: () => {}, onRunControl: () => ({ refresh: async () => {}, selected: () => true }), onStatus: () => {},
    }));
  });
  const { host } = panel;
  const field = host.querySelector<HTMLTextAreaElement>("textarea[name=assistant-message]")!;
  const view = () => {
    const send = host.querySelector<HTMLButtonElement>("button.send-button")!;
    const stop = host.querySelector<HTMLButtonElement>("button[data-cancel-agent-run]");
    const form = host.querySelector<HTMLFormElement>("form.composer")!;
    const row = host.querySelector(".composer-controls")!.getBoundingClientRect();
    const actions = host.querySelector(".composer-actions")!.getBoundingClientRect();
    const style = getComputedStyle(send);
    return {
      placeholder: field.placeholder,
      send: { label: send.getAttribute("aria-label"), disabled: send.disabled, text: send.textContent,
        symbol: drawing(send), fill: style.backgroundColor, border: style.borderTopColor, arrow: style.color,
        opacity: style.opacity },
      stop: stop === null ? null : { text: stop.textContent,
        gap: send.getBoundingClientRect().left - stop.getBoundingClientRect().right },
      width: Math.round(form.getBoundingClientRect().width),
      overflow: form.scrollWidth > form.clientWidth,
      // The left end of the bottom row stays free for the choice of the model.
      freeStart: actions.left - row.left >= 200,
    };
  };
  return { host, field, view, unexpected, close: () => panel.close() };
}

const ONE_SHAPE = { parts: ["shape"], apart: true };

it("shows a dark filled send button when the composer can send and an outlined one when it cannot", async () => {
  const composer = await renderComposer("no-run");
  try {
    const empty = composer.view();
    await userEvent.type(composer.field, "Help.");
    await expect.poll(() => composer.view().send.disabled).toBe(false);

    const outlined = { label: "发送", disabled: true, text: "", symbol: ONE_SHAPE, fill: "rgba(0, 0, 0, 0)",
      border: "rgb(223, 220, 215)", arrow: "rgb(170, 167, 160)", opacity: "1" };
    const filled = { label: "发送", disabled: false, text: "", symbol: ONE_SHAPE, fill: "rgb(35, 34, 30)",
      border: "rgb(35, 34, 30)", arrow: "rgb(251, 251, 250)", opacity: "1" };
    expect({ empty, message: composer.view(), unexpected: composer.unexpected }).toEqual({
      // The placeholder of ADR 0110 section 4.
      empty: { placeholder: "给写作助手发消息…", send: outlined, stop: null, width: 350, overflow: false, freeStart: true },
      message: { placeholder: "给写作助手发消息…", send: filled, stop: null, width: 350, overflow: false, freeStart: true },
      unexpected: [],
    });
  } finally {
    await composer.close();
  }
});

it("shows a pause symbol of two bars and the text button 停止 at its left while a Run works with an empty field", async () => {
  const composer = await renderComposer("run-works");
  try {
    const { stop, ...working } = composer.view();

    expect({ working, stopText: stop?.text, clearGap: stop !== null && stop.gap >= 8,
      unexpected: composer.unexpected }).toEqual({
      working: { placeholder: "给写作助手发消息…", send: { label: "暂停", disabled: false, text: "",
        symbol: { parts: ["bar", "bar"], apart: true }, fill: "rgb(35, 34, 30)", border: "rgb(35, 34, 30)",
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
    const label = (selector: string) => {
      const item = composer.host.querySelector(selector)!;
      const parts = [...item.children];
      return { look: labelLook(item), text: item.querySelector(".reference-label")?.textContent,
        symbol: parts[0]?.tagName === "svg" ? drawing(parts[0]).parts : null,
        remove: [item.querySelector("button")?.getAttribute("aria-label"), drawing(item.querySelector("button")!)] };
    };
    const look = { height: "24px", border: "1px solid rgb(236, 233, 229)", radius: "6px",
      fill: "rgb(245, 244, 241)", text: "rgb(63, 61, 56)", size: "12px" };

    expect({ reference: label("[data-selection-reference-label]"), skill: label("[data-skill-chip]"),
      overflow: composer.view().overflow, unexpected: composer.unexpected }).toEqual({
      reference: { look, text: "第 1 章 渡口（第 1 段）", symbol: null, remove: ["移除引用", ONE_SHAPE] },
      skill: { look, text: "dialogue-style-guide", symbol: ["shape"], remove: ["移除技能", ONE_SHAPE] },
      overflow: false,
      unexpected: [],
    });
  } finally {
    clearDraftReferences(scope, keys);
    await composer.close();
  }
});
