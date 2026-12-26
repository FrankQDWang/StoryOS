import { act, createElement } from "react";
import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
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
 * Sends `MESSAGE` from the panel. With `saving`, the message waits for the automatic save. With `holdCreate`, the command of the message gets no answer.
 */
async function sendFromPanel({ saving = false, holdCreate = false } = {}) {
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
    routes,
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

// Issue 2623: the view of a Project with a Chapter and the view of one with none have two composers.
it("puts a sent message with no command into the field of the next view when the only Chapter goes", async () => {
  const TREE = `GET ${P}/manuscript/tree`;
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
  workspace.server.hold(TREE);
  await click("textarea");
  await userEvent.keyboard("$");
  await expect.poll(() => document.querySelector("[data-skill-picker]")).not.toBeNull();
  await userEvent.keyboard("{Enter}ask{Enter}");
  // The command of the message goes only after its tree read.
  await expect.poll(() => workspace.server.isHeld(TREE)).toBe(true);
  await userEvent.keyboard("later");
  expect(composer()).toEqual(["later", 0]);

  workspace.server.release(DELETE);
  await expect.poll(() => document.querySelector(".no-chapter-line")).not.toBeNull();
  await expect.poll(composer).toEqual(["ask\nlater", 1]);
  const reads = () => workspace.server.answered.filter((name) => name === TREE).length;
  const before = reads();
  workspace.server.release(TREE);
  await expect.poll(reads).toBeGreaterThan(before);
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
    await send.nextView();
    const { composer, message } = send.view();
    expect({ composer, message, routes: send.routes }).toEqual({ composer: "", message: MESSAGE, routes: ["agent-runs"] });
  } finally {
    await send.close();
  }
});
