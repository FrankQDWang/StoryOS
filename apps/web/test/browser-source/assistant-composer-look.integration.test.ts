import { act, createElement } from "react";
import { beforeAll, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import type { GetAgentRunResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import { AssistantComposer } from "../../src/assistant-composer.tsx";
import { openPanelHost } from "./assistant-panel-harness.ts";
import { CHAPTER, OWNER, PROJECT } from "./scenario.ts";

const scope = { owner_user_id: OWNER, project_id: PROJECT };
// The golden Run is `queued`, so it is a Run that works.
const run = { ...agentRunFixture, project_scope: scope } as GetAgentRunResponse;

beforeAll(async () => {
  // The panel colours are the variables of the workspace style sheet.
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

/** Renders the composer in a panel of 390 px, so that the composer is 350 px wide. `working` selects a Run that works. */
async function renderComposer(working: boolean) {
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
      available: true, sending: false,
      ...(working ? { current: { runId: run.run_id, conversationId: run.conversation_id }, run } : {}),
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
        symbol: send.querySelector("[data-composer-symbol]")?.getAttribute("data-composer-symbol"),
        bars: send.querySelectorAll("[data-composer-symbol=pause] rect").length,
        fill: style.backgroundColor, border: style.borderTopColor, arrow: style.color, opacity: style.opacity },
      stop: stop === null ? null : { text: stop.textContent,
        gap: send.getBoundingClientRect().left - stop.getBoundingClientRect().right },
      width: Math.round(form.getBoundingClientRect().width),
      overflow: form.scrollWidth > form.clientWidth,
      // The left end of the bottom row stays free for the choice of the model.
      freeStart: actions.left - row.left >= 200,
    };
  };
  return { field, view, unexpected, close: () => panel.close() };
}

it("shows a dark filled send button when the composer can send and an outlined one when it cannot", async () => {
  const composer = await renderComposer(false);
  try {
    const empty = composer.view();
    await userEvent.type(composer.field, "Help.");
    await expect.poll(() => composer.view().send.disabled).toBe(false);

    const outlined = { label: "发送", disabled: true, text: "", symbol: "send", bars: 0, fill: "rgba(0, 0, 0, 0)",
      border: "rgb(223, 220, 215)", arrow: "rgb(170, 167, 160)", opacity: "1" };
    const filled = { label: "发送", disabled: false, text: "", symbol: "send", bars: 0, fill: "rgb(35, 34, 30)",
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
  const composer = await renderComposer(true);
  try {
    const { stop, ...working } = composer.view();

    expect({ working, stopText: stop?.text, clearGap: stop !== null && stop.gap >= 8,
      unexpected: composer.unexpected }).toEqual({
      working: { placeholder: "给写作助手发消息…", send: { label: "暂停", disabled: false, text: "", symbol: "pause",
        bars: 2, fill: "rgb(35, 34, 30)", border: "rgb(35, 34, 30)", arrow: "rgb(251, 251, 250)", opacity: "1" },
      width: 350, overflow: false, freeStart: true },
      stopText: "停止",
      clearGap: true,
      unexpected: [],
    });
  } finally {
    await composer.close();
  }
});
