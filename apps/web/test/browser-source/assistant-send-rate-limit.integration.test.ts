import { act, createElement } from "react";
import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import challengeFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-project-command-challenge.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { composerPortOf } from "../../src/composer-port.ts";
import { openPanelHost } from "./assistant-panel-harness.ts";
import { CHAPTER_B, CHAPTER_C, P, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { frames } from "./frames.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

useArrivalWorkspace();

const RUN = createFixture.effect.run_id;
const MESSAGE = "Help with this passage.";
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const PREFIX = `/api/v1/projects/${PROJECT}`;

/**
 * Sends `MESSAGE` from the panel. The Server refuses the first Command Challenge with a rate limit (#1679). With
 * `saving`, the message waits for the automatic save. With `holdCreate`, the command of the message gets no answer.
 */
async function sendFromPanel({ saving = false, holdCreate = false } = {}) {
  const challengeKeys: string[] = [];
  const routes: string[] = [];
  const unexpected: string[] = [];
  const watch = runWatchFake();
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const request = `${init?.method ?? "GET"} ${path}`;
    if (request === `GET ${PREFIX}/assistance`) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (request === `GET ${PREFIX}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
    if (request === `GET ${PREFIX}/manuscript/tree`) return jsonResponse({ ...treeFixture, project_scope: scope,
      snapshot: { ...treeFixture.snapshot, project_scope: scope } });
    if (request === `POST ${PREFIX}/anti-forgery-challenges`) {
      challengeKeys.push(String((JSON.parse(String(init?.body)) as { idempotency_key: string }).idempotency_key));
      if (challengeKeys.length === 1) {
        return new Response(JSON.stringify({ schema_id: "storyos.problem.v1", code: "challenge_rate_limited",
          message: "The command challenge rate limit is exceeded." }),
        { status: 429, headers: { "content-type": "application/json", "retry-after": "38" } });
      }
      return jsonResponse(challengeFixture);
    }
    if (request === `POST ${PREFIX}/agent-runs`) {
      routes.push("agent-runs");
      if (holdCreate) return new Promise<Response>(() => {});
      return jsonResponse({ ...createFixture, project_scope: scope }, 202);
    }
    if (request === `GET ${PREFIX}/agent-runs/${RUN}`) {
      return jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: RUN, status: "queued",
        decision: { kind: "absent" } });
    }
    if (request === `GET ${PREFIX}/agent-runs/${RUN}/watch`) return watch.answer(init);
    if (request === `GET ${PREFIX}/activity`) {
      return new Response("", { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    unexpected.push(request);
    throw new Error(`Unexpected request ${request}`);
  };
  const timers: Array<{ callback: () => void; timeout: number; cleared: boolean }> = [];
  const panel = openPanelHost();
  const { host, root } = panel;
  const settle = async () => {
    for (let turn = 0; turn < 40; turn += 1) await act(async () => { await Promise.resolve(); });
  };
  const show = (view: string) => act(async () => {
    root.render(createElement(WritingAssistantPanel, {
      key: view,
      collapsed: false,
      context: { scope, chapterId: CHAPTER, canSubmit: !saving, waitsForSave: saving, baseUrl: location.origin,
        fetchImpl, cryptoImpl: crypto },
      challengeTimers: {
        setTimeoutImpl: (callback, timeout) => timers.push({ callback, timeout, cleared: false }) - 1,
        clearTimeoutImpl: (timer) => { if (typeof timer === "number" && timers[timer]) timers[timer].cleared = true; },
      },
    }));
  });
  await show("first");
  await settle();
  const textarea = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, MESSAGE);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { host.querySelector<HTMLButtonElement>("button.send-button")!.click(); });
  await settle();
  return {
    host, root, timers, challengeKeys, routes, settle,
    /** As the workspace does: it tells the composer, and then shows the panel of the next view in the same render. */
    nextView: async () => {
      composerPortOf(scope)!.leaves();
      await show("next");
      await settle();
    },
    view: () => ({
      dispatch: host.querySelector("[data-writing-assistant]")?.getAttribute("data-assistant-dispatch"),
      status: host.querySelector("[role=status]")?.textContent ?? null,
      composer: host.querySelector("textarea")?.value ?? null,
      runId: host.querySelector("[data-writing-assistant]")?.getAttribute("data-assistant-run-id"),
      message: host.querySelector("[data-assistant-current-run] .assistant-author-message")?.textContent ?? null,
    }),
    async close() {
      await panel.close();
      expect({ unexpected, open: watch.open }).toEqual({ unexpected: [], open: 0 });
    },
  };
}

it("keeps a send in progress through a Challenge rate limit and sends the message one time", async () => {
  const send = await sendFromPanel();
  try {
    const waiting = { view: send.view(), timeouts: send.timers.map((timer) => timer.timeout), routes: [...send.routes] };

    await act(async () => { send.timers[0]!.callback(); });
    await send.settle();

    expect({ waiting, keys: new Set(send.challengeKeys).size, challenges: send.challengeKeys.length,
      routes: send.routes, view: send.view() }).toEqual({
      // The exchange shows from the click (ADR 0123).
      waiting: { view: { dispatch: "sending", status: null, composer: "", runId: "", message: MESSAGE },
        timeouts: [38_000], routes: [] },
      keys: 1,
      challenges: 2,
      routes: ["agent-runs"],
      view: { dispatch: "queued", status: null, composer: "", runId: RUN, message: MESSAGE },
    });
  } finally {
    await send.close();
  }
});

it("ends the wait of a send when the author leaves the Project and sends no request later", async () => {
  const send = await sendFromPanel();
  try {
    const waiting = send.view();
    await act(async () => send.root.unmount());
    // The timer callback of a cleared wait does nothing.
    send.timers[0]!.callback();
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();

    expect({ waiting, cleared: send.timers.map((timer) => timer.cleared), challenges: send.challengeKeys.length,
      routes: send.routes, recorded: sessionStorage.getItem(`prose_request:${OWNER}:${PROJECT}`) }).toEqual({
      waiting: { dispatch: "sending", status: null, composer: "", runId: "", message: MESSAGE },
      cleared: [true], challenges: 1, routes: [], recorded: null });
  } finally {
    await send.close();
  }
});

// Issue 2623: the view of a Project with a Chapter and the view of one with none have two composers.
it("puts a sent message with no command into the field of the next view when the only Chapter goes", async () => {
  const CHALLENGE = `POST ${P}/anti-forgery-challenges`;
  const DELETE = `DELETE ${P}/chapters/${CHAPTER_C}`;
  const workspace = await openWorkspace((server) => {
    Reflect.deleteProperty(server.texts, CHAPTER);
    Reflect.deleteProperty(server.texts, CHAPTER_B);
    server.moveTo(CHAPTER_C);
    Object.assign(server, { deleteChapter: true });
    server.assistance = true;
    server.routes.set(`GET ${P}/skills`, async () => jsonResponse({ ...skillsFixture, project_scope: scope }));
  });
  const click = async (selector: string) => {
    await expect.poll(() => document.querySelector(selector)).not.toBeNull();
    await userEvent.click(document.querySelector(selector)!);
  };
  const composer = () => [document.querySelector("textarea")!.value,
    document.querySelectorAll("[data-remove-skill]").length];
  workspace.server.hold(DELETE);
  await click(`[data-chapter-menu="${CHAPTER_C}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
  await expect.poll(() => workspace.server.isHeld(DELETE)).toBe(true);
  workspace.server.hold(CHALLENGE);
  await click("textarea");
  await userEvent.keyboard("$");
  await expect.poll(() => document.querySelector("[data-skill-picker]")).not.toBeNull();
  await userEvent.keyboard("{Enter}ask{Enter}");
  await expect.poll(() => workspace.server.isHeld(CHALLENGE)).toBe(true);
  await userEvent.keyboard("later");
  expect(composer()).toEqual(["later", 0]);

  workspace.server.release(DELETE);
  await expect.poll(() => document.querySelector(".no-chapter-line")).not.toBeNull();
  await expect.poll(composer).toEqual(["ask\nlater", 1]);
  const challenges = () => workspace.server.answered.filter((name) => name === CHALLENGE).length;
  const before = challenges();
  workspace.server.release(CHALLENGE);
  await expect.poll(challenges).toBe(before + 1);
  // The harness records that it gave the answer, and not that the page read it.
  await frames(5);
  expect([composer(), workspace.server.requests.filter((request) => request === `POST ${P}/agent-runs`)])
    .toEqual([["ask\nlater", 1], []]);
});

it("puts a message that waits for the save into the field of the next view", async () => {
  const send = await sendFromPanel({ saving: true });
  try {
    const waiting = send.view();
    await send.nextView();
    expect({ waiting: [waiting.message, waiting.composer], next: send.view(), routes: send.routes }).toEqual({
      waiting: [MESSAGE, ""], next: { dispatch: "idle", status: null, composer: MESSAGE, runId: "", message: null },
      routes: [] });
  } finally {
    await send.close();
  }
});

it("does not give a message back at a change of the view when its command went", async () => {
  const send = await sendFromPanel({ holdCreate: true });
  try {
    await act(async () => { send.timers[0]!.callback(); });
    await send.settle();
    await send.nextView();
    const { composer, message } = send.view();
    expect({ composer, message, routes: send.routes }).toEqual({ composer: "", message: MESSAGE, routes: ["agent-runs"] });
  } finally {
    await send.close();
  }
});
