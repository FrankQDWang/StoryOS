import { act, createElement } from "react";
import { afterEach, expect, it } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import cancelFixture from "../../../../generated/golden-wire/storyos-public-release-1/cancel-agent-run.json";
import challengeFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-project-command-challenge.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import steerFixture from "../../../../generated/golden-wire/storyos-public-release-1/steer-agent-run.json";
import type { GetAgentRunResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { freezeRunControl, saveRunControl } from "../../src/run-control-intent.ts";
import type { ChapterTextReference } from "../../src/selection-reference.ts";
import { addDraftReferences, clearDraftReferences, draftEntries } from "../../src/selection-reference-draft.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse } from "./scenario.ts";

// Each press and each message of the composer while the automatic save and the AgentRun change (#2341).
const RUN = "018f0000-0000-7001-8000-000000023401";
const NEXT_RUN = createFixture.effect.run_id;
const CONVERSATION = agentRunFixture.conversation_id;
const MESSAGE = "再短一些。";
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const PREFIX = `/api/v1/projects/${PROJECT}`;
const reference: ChapterTextReference = { kind: "chapter_text", chapter_id: CHAPTER,
  base_authoritative_revision_id: REVISION, coordinate_profile: "storyos.editor.utf16-code-unit.v1",
  start: { manuscript_block_id: BLOCK, offset: 0 }, end: { manuscript_block_id: BLOCK, offset: 4 } };
const addReference = () => addDraftReferences(scope, [{ reference, moved: false,
  label: { chapter: "第 1 章 渡口", part: { kind: "paragraphs", first: 1, last: 1 } } }]);

/** The state of the automatic save as the workspace gives it to the panel. */
type Save = "saved" | "saving" | "not ready";
const SAVE_STATES: Record<Save, { canSubmit: boolean; waitsForSave: boolean }> = {
  saved: { canSubmit: true, waitsForSave: false },
  saving: { canSubmit: false, waitsForSave: true },
  // Before the first status of the editor, and after a failed save.
  "not ready": { canSubmit: false, waitsForSave: false },
};

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length > 0) await closers.pop()!();
  // The page keeps the draft in memory after the session storage is cleared.
  clearDraftReferences(scope, draftEntries(scope).map((entry) => entry.key));
});

/**
 * The panel on the claimed Run `RUN`, with the automatic save in `save`. A steering input gets `steer` from the Server:
 * `conflicted` tells that the Run ended. The fake serves only the routes of these steps and records each other request.
 */
async function openPanel(save: Save, { steer = "retained" }: { steer?: "retained" | "conflicted" } = {}) {
  seedProseRequest({ scope, message: "帮我看看这一段。", chapterId: CHAPTER,
    correlationId: "018f0000-0000-7001-8000-000000023402", idempotencyKey: "018f0000-0000-7001-8000-000000023403",
    snapshotId: "018f0000-0000-7001-8000-000000023404", runId: RUN, conversationId: CONVERSATION });
  let status = "claimed";
  const commands: Array<{ route: string; body: Record<string, unknown> }> = [];
  const watch = runWatchFake();
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const request = `${init?.method ?? "GET"} ${path}`;
    if (request === `GET ${PREFIX}/assistance`) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (request === `GET ${PREFIX}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
    for (const runId of [RUN, NEXT_RUN]) {
      if (request === `GET ${PREFIX}/agent-runs/${runId}/research-sources`) return jsonResponse({ ...sourcesFixture,
        project_scope: scope, run_id: runId, snapshots: [], gaps: [], unknown_calls: [] });
      if (request === `GET ${PREFIX}/agent-runs/${runId}/watch`) return watch.answer(init);
    }
    if (request === `POST ${PREFIX}/anti-forgery-challenges`) return jsonResponse(challengeFixture);
    if (request === `GET ${PREFIX}/manuscript/tree`) return jsonResponse({ ...treeFixture, project_scope: scope,
      snapshot: { ...treeFixture.snapshot, project_scope: scope } });
    if (request === `GET ${PREFIX}/agent-runs/${RUN}`) return jsonResponse({ ...agentRunFixture, project_scope: scope,
      run_id: RUN, status, decision: { kind: "absent" } });
    if (request === `GET ${PREFIX}/agent-runs/${NEXT_RUN}`) return jsonResponse({ ...agentRunFixture,
      project_scope: scope, run_id: NEXT_RUN, status: "queued", decision: { kind: "absent" } });
    if (request === `GET ${PREFIX}/activity`) {
      const created = commands.find((command) => command.route === "agent-runs")!.body
        .create_agent_run_input as { correlation_id: string };
      return new Response(`data: ${JSON.stringify({ event_kind: "agent_run_created", project_scope: scope,
        correlation_id: created.correlation_id, payload: { run_id: NEXT_RUN } })}\n\n`,
      { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    const route = [`POST ${PREFIX}/agent-runs/${RUN}/steering-inputs`, `POST ${PREFIX}/agent-runs/${RUN}/cancel`,
      `POST ${PREFIX}/agent-runs`].includes(request) ? path.split("/").at(-1)! : undefined;
    if (route === undefined) {
      unexpected.push(request);
      throw new Error(`Unexpected request ${request}`);
    }
    commands.push({ route, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    if (route === "cancel") {
      status = "cancelled";
      return jsonResponse({ ...cancelFixture, project_scope: scope, receipt: { ...cancelFixture.receipt,
        project_scope: scope }, effect: { ...cancelFixture.effect, run_id: RUN } });
    }
    if (route === "steering-inputs") {
      if (steer === "conflicted") status = "completed";
      return jsonResponse({ ...steerFixture, project_scope: scope, receipt: { ...steerFixture.receipt, project_scope: scope },
        effect: steer === "conflicted" ? { kind: "conflicted", reason: "terminal_run" }
          : { ...steerFixture.effect, run_id: RUN } });
    }
    return jsonResponse({ ...createFixture, project_scope: scope, conversation_id: CONVERSATION,
      effect: { ...createFixture.effect, conversation_id: CONVERSATION } }, 202);
  };
  const panel = openPanelHost();
  const { host } = panel;
  closers.push(async () => {
    await panel.close();
    expect({ unexpected, open: watch.open }).toEqual({ unexpected: [], open: 0 });
  });
  const settle = async () => {
    for (let turn = 0; turn < 40; turn += 1) await act(async () => { await Promise.resolve(); });
  };
  /** Shows the panel with the save in `state`, as the workspace does at each change of its save. */
  const render = async (state: Save) => {
    await act(async () => {
      panel.root.render(createElement(WritingAssistantPanel, { collapsed: false, context: { scope, chapterId: CHAPTER,
        ...SAVE_STATES[state], baseUrl: location.origin, fetchImpl, cryptoImpl: crypto } }));
    });
    await settle();
  };
  await render(save);
  const control = () => host.querySelector<HTMLButtonElement>(".composer-actions button");
  return {
    host, render, settle, control,
    routes: () => commands.map((command) => command.route),
    sent: () => commands.filter((command) => command.route === "agent-runs").map((command) =>
      (command.body.create_agent_run_input as { author_message: { text: string } }).author_message.text),
    field: () => host.querySelector("textarea")!.value,
    status: () => host.querySelector("[role=status]")?.textContent ?? null,
    /** The name of the control in the place of the send button, or null. */
    shown: () => control()?.getAttribute("aria-label") ?? null,
    type: async (text: string) => {
      const textarea = host.querySelector("textarea")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, text);
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
    },
  };
}

it.each([
  ["the pointer", "停止", "saving", "saved"],
  ["the pointer", "发送", "saved", "saving"],
  ["Space", "停止", "saving", "saved"],
  ["Space", "发送", "saved", "saving"],
] as const)("sends nothing and stops nothing when a press with %s starts on %s and the control changes before the release",
  async (device, first, before, after) => {
    addReference();
    const panel = await openPanel(before);
    await expect.poll(panel.shown).toBe("停止");
    await panel.type(MESSAGE);
    // A steering input with a Selection Reference needs the saved text, so during the save the square shows.
    await expect.poll(panel.shown).toBe(first);
    if (device === "Space") {
      panel.control()!.focus();
      await applyTrustedInput({ operation: "space_down" });
    } else await applyTrustedInput({ operation: "pointer_down", selector: ".composer-actions button" });
    await panel.render(after);
    const changed = panel.shown();
    await applyTrustedInput({ operation: device === "Space" ? "space_up" : "pointer_up" });
    await panel.settle();
    expect({ changed, routes: panel.routes(), field: panel.field() })
      .toEqual({ changed: first === "停止" ? "发送" : "停止", routes: [], field: MESSAGE });
  });

it("sends a steering input whose Run ended during the save as the next Run after the save", async () => {
  const panel = await openPanel("saving", { steer: "conflicted" });
  await expect.poll(panel.shown).toBe("停止");
  await panel.type(MESSAGE);
  // A steering input with no Selection Reference goes during the save.
  await expect.poll(panel.shown).toBe("发送");
  await act(async () => panel.control()!.click());
  await expect.poll(panel.routes).toEqual(["steering-inputs"]);
  // The Run ended, so the message waits for the save to start the next Run.
  await expect.poll(() => [panel.field(), panel.shown()]).toEqual(["", null]);
  const waiting = panel.routes();
  await panel.render("saved");
  await expect.poll(panel.sent).toEqual([MESSAGE]);
  expect({ waiting, routes: panel.routes() }).toEqual({ waiting: ["steering-inputs"],
    routes: ["steering-inputs", "agent-runs"] });
});

it("puts a steering input whose Run ended during the save back into the input when the save fails", async () => {
  const panel = await openPanel("saving", { steer: "conflicted" });
  await expect.poll(panel.shown).toBe("停止");
  await panel.type(MESSAGE);
  await expect.poll(panel.shown).toBe("发送");
  await act(async () => panel.control()!.click());
  await expect.poll(() => [panel.routes(), panel.field()]).toEqual([["steering-inputs"], ""]);
  await panel.render("not ready");
  await expect.poll(panel.field).toBe(MESSAGE);
  expect(panel.routes()).toEqual(["steering-inputs"]);
});

/** Stores a stop or a steering input of `RUN` whose answer did not arrive before the page load. */
function retain(kind: "cancel" | "guidance", references: readonly ChapterTextReference[] = []) {
  const context = { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl: fetch,
    cryptoImpl: crypto };
  const run: GetAgentRunResponse = JSON.parse(JSON.stringify({ ...agentRunFixture, project_scope: scope, run_id: RUN,
    conversation_id: CONVERSATION }));
  saveRunControl(freezeRunControl(context, run, kind === "cancel" ? { kind } : { kind, text: MESSAGE,
    references: [...references], labels: references.map(() => "第 1 章 渡口（第 1 段）"), keys: [] }));
}

it.each([
  ["a stop", "cancel", "任务已取消。"],
  ["a steering input with no Selection Reference", "guidance", "要求已收到，将用于当前任务。"],
] as const)("tries %s of an earlier page at once after the load, one time, also before the workspace is ready",
  async (_, kind, answer) => {
    retain(kind);
    const panel = await openPanel("not ready");
    await expect.poll(panel.status).toBe(answer);
    await panel.render("saving");
    await panel.render("saved");
    expect(panel.routes()).toEqual([kind === "cancel" ? "cancel" : "steering-inputs"]);
  });

it("tries a steering input with a Selection Reference of an earlier page when the save ends, one time", async () => {
  retain("guidance", [reference]);
  const panel = await openPanel("saving");
  const during = panel.routes();
  await panel.render("saved");
  await expect.poll(panel.status).toBe("要求已收到，将用于当前任务。");
  await panel.render("saving");
  await panel.render("saved");
  // The controls come back after the answer.
  expect({ during, routes: panel.routes(), shown: panel.shown() })
    .toEqual({ during: [], routes: ["steering-inputs"], shown: "停止" });
});

