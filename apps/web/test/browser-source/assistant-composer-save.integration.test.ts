import { act, createElement } from "react";
import { afterEach, expect, it } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import cancelFixture from "../../../../generated/golden-wire/storyos-public-release-1/cancel-agent-run.json";
import pauseFixture from "../../../../generated/golden-wire/storyos-public-release-1/pause-agent-run.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import steerFixture from "../../../../generated/golden-wire/storyos-public-release-1/steer-agent-run.json";
import { RELEASE_1_OPERATIONS, type GetAgentRunResponse }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE } from "../../src/historical-acknowledgement.ts";
import { freezeRunControl, readRunControl, saveRunControl } from "../../src/run-control-intent.ts";
import type { ChapterTextReference } from "../../src/selection-reference.ts";
import { addDraftReferences, clearDraftReferences, draftEntries } from "../../src/selection-reference-draft.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { historicalProblem } from "./historical-acknowledgement-fixture.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse, noConversations } from "./scenario.ts";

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
const UNSENT = "上次的消息未发送，已放回输入框。请检查后重新发送。";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length > 0) await closers.pop()!();
  // The page keeps the draft in memory after the session storage is cleared.
  clearDraftReferences(scope, draftEntries(scope).map((entry) => entry.key));
});

/** What the Server replies to a steering input: `conflicted` tells that the Run ended. */
type Steer = "retained" | "conflicted" | "historical";

/**
 * The panel on the claimed Run `RUN`, with the automatic save in `save`. A steering input gets `steer`, and with `held`
 * the reply waits for `reply()`. `run` replaces fields of the Run. The fake serves only the routes of these steps and records each other request.
 */
async function openPanel(save: Save, { steer = "retained", held = false, run = {} }:
  { steer?: Steer; held?: boolean; run?: Partial<GetAgentRunResponse> } = {}) {
  seedProseRequest({ scope, message: "帮我看看这一段。", chapterId: CHAPTER,
    correlationId: "018f0000-0000-7001-8000-000000023402", idempotencyKey: "018f0000-0000-7001-8000-000000023403",
    runId: RUN, conversationId: CONVERSATION });
  let status = "claimed";
  const commands: Array<{ route: string; body: Record<string, unknown> }> = [];
  const watch = runWatchFake();
  const unexpected: string[] = [];
  let reply = () => {};
  const replied = new Promise<void>((resolve) => { reply = resolve; });
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const request = `${init?.method ?? "GET"} ${path}`;
    if (request === `GET ${PREFIX}/assistance`) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (request === `GET ${PREFIX}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
    if (request === `GET ${PREFIX}/conversations`) return jsonResponse(noConversations(scope));
    for (const runId of [RUN, NEXT_RUN]) {
      if (request === `GET ${PREFIX}/agent-runs/${runId}/watch`) return watch.answer(init);
    }
    if (request === `GET ${PREFIX}/agent-runs/${RUN}`) return jsonResponse({ ...agentRunFixture, project_scope: scope,
      run_id: RUN, status, decision: { kind: "absent" }, ...run });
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
      `POST ${PREFIX}/agent-runs/${RUN}/pause`, `POST ${PREFIX}/agent-runs`].includes(request)
      ? path.split("/").at(-1)! : undefined;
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
    if (route === "pause") {
      // As on the Server (`pause_agent_run.rs`), the Run is paused after the command.
      status = "paused";
      return jsonResponse({ ...pauseFixture, project_scope: scope, receipt: { ...pauseFixture.receipt,
        project_scope: scope }, effect: { ...pauseFixture.effect, run_id: RUN } });
    }
    if (route === "steering-inputs") {
      if (held) await replied;
      if (steer === "historical") return historicalProblem("The reply of this command is not kept.");
      if (steer === "conflicted") status = "completed";
      // The Server gives the receipt result of the effect.
      return jsonResponse({ ...steerFixture, project_scope: scope, receipt: { ...steerFixture.receipt,
        project_scope: scope, result: steer === "conflicted" ? "conflicted" : steerFixture.receipt.result },
      effect: steer === "conflicted" ? { kind: "conflicted", reason: "terminal_run" }
        : { ...steerFixture.effect, run_id: RUN } });
    }
    return jsonResponse({ ...createFixture, project_scope: scope, conversation_id: CONVERSATION,
      effect: { ...createFixture.effect, conversation_id: CONVERSATION } }, 202);
  };
  const panel = openPanelHost();
  const { host } = panel;
  closers.push(async () => {
    reply();
    await panel.close();
    expect({ unexpected, open: watch.open }).toEqual({ unexpected: [], open: 0 });
  });
  /** Shows the panel with the save in `state`, as the workspace does at each change of its save. */
  const render = async (state: Save) => {
    await act(async () => {
      panel.root.render(createElement(WritingAssistantPanel, { collapsed: false, context: { scope, chapterId: CHAPTER,
        ...SAVE_STATES[state], baseUrl: location.origin, fetchImpl, cryptoImpl: crypto } }));
    });
    for (let turn = 0; turn < 40; turn += 1) await act(async () => { await Promise.resolve(); });
  };
  await render(save);
  const control = () => host.querySelector<HTMLButtonElement>(".composer-controls :is(.send-button, .stop-button):not(:disabled)");
  const routes = () => commands.map((command) => command.route);
  return {
    host, render, control, routes, reply,
    sent: () => commands.filter((command) => command.route === "agent-runs").map((command) =>
      (command.body.create_agent_run_input as { author_message: { text: string } }).author_message.text),
    field: () => host.querySelector("textarea")!.value,
    status: () => host.querySelector("[role=status]")?.textContent ?? null,
    /** The name of the control in the place of the send button that takes a press, or null. */
    shown: () => control()?.getAttribute("aria-label") ?? null,
    type: async (text: string) => {
      const textarea = host.querySelector("textarea")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, text);
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
    },
    /**
     * Presses the control that shows, and waits until its request is the last one of the record. A request of an
     * earlier step goes before it, so the record then shows each request of the test.
     */
    press: async (route: string) => {
      const before = routes().length;
      await act(async () => control()!.click());
      await expect.poll(() => routes().slice(before)).toEqual([route]);
      return routes();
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
    let changed: string | null = null;
    if (device === "Space") panel.control()!.focus();
    await applyTrustedInput(device === "Space" ? { operation: "space_down" }
      : { operation: "pointer_down", selector: ".composer-controls :is(.send-button, .stop-button):not(:disabled)" });
    try {
      await panel.render(after);
      changed = panel.shown();
    } finally {
      await applyTrustedInput({ operation: device === "Space" ? "space_up" : "pointer_up" });
    }
    const field = panel.field();
    // A press of the control that shows now is the first request of the test.
    const routes = await panel.press(first === "停止" ? "steering-inputs" : "cancel");
    expect({ changed, field, routes }).toEqual({ changed: first === "停止" ? "发送" : "停止", field: MESSAGE,
      routes: [first === "停止" ? "steering-inputs" : "cancel"] });
  });

it("sends a steering input whose Run ended during the save as the next Run after the save", async () => {
  const panel = await openPanel("saving", { steer: "conflicted" });
  await expect.poll(panel.shown).toBe("停止");
  await panel.type(MESSAGE);
  // A steering input with no Selection Reference goes during the save.
  await expect.poll(panel.shown).toBe("发送");
  await act(async () => panel.control()!.click());
  // The Run ended, so the message waits for the save to start the next Run.
  await expect.poll(() => [panel.routes(), panel.field(), panel.shown()]).toEqual([["steering-inputs"], "", "停止"]);
  await panel.render("saved");
  await expect.poll(panel.sent).toEqual([MESSAGE]);
  expect(panel.routes()).toEqual(["steering-inputs", "agent-runs"]);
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
  // The author sends it after the next save.
  await panel.render("saved");
  expect(await panel.press("agent-runs")).toEqual(["steering-inputs", "agent-runs"]);
});

it("keeps a steering input whose Run ended in the input with a sentence when it can neither go nor wait", async () => {
  const panel = await openPanel("saving", { steer: "conflicted", held: true });
  await expect.poll(panel.shown).toBe("停止");
  await panel.type(MESSAGE);
  await expect.poll(panel.shown).toBe("发送");
  await act(async () => panel.control()!.click());
  await expect.poll(panel.routes).toEqual(["steering-inputs"]);
  // The save fails before the reply.
  await panel.render("not ready");
  panel.reply();
  await expect.poll(() => [panel.field(), panel.status()]).toEqual([MESSAGE, UNSENT]);
  await panel.render("saved");
  expect(await panel.press("agent-runs")).toEqual(["steering-inputs", "agent-runs"]);
});

/**
 * Stores a stop, a pause, or a steering input of `RUN` whose answer did not arrive before the page load. The page
 * builds no pause now, but a pause of an earlier version of the page can still wait in the tab.
 */
function retain(kind: "cancel" | "pause" | "guidance", references: readonly ChapterTextReference[] = []) {
  const context = { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl: fetch,
    cryptoImpl: crypto };
  const run: GetAgentRunResponse = JSON.parse(JSON.stringify({ ...agentRunFixture, project_scope: scope, run_id: RUN,
    conversation_id: CONVERSATION }));
  const intent = freezeRunControl(context, run, kind !== "guidance" ? { kind: "cancel" } : { kind, text: MESSAGE,
    references: [...references], labels: references.map(() => "第 1 章 渡口（第 1 段）"), keys: [] });
  saveRunControl(intent.kind !== "cancel" || kind === "cancel" ? intent : { ...intent, kind: "pause", request: {
    command_schema: RELEASE_1_OPERATIONS.pauseAgentRun.requestSchema,
    pause_agent_run_input: intent.request.cancel_agent_run_input } });
}

// The request of a retained control is frozen with its references and its key, so it needs no save. After its reply,
// the panel has sent the one request, shows the run control again or not, and shows the status line. A steering input
// has no status line (#2501), and the control of its Run comes back.
const STOPPED = { routes: ["cancel"], control: false, status: "任务已取消。" };
const STEERED = { routes: ["steering-inputs"], control: true, status: null };
it.each([
  ["a stop", "not ready", "cancel", [], STOPPED],
  ["a steering input with no Selection Reference", "not ready", "guidance", [], STEERED],
  ["a steering input with a Selection Reference", "not ready", "guidance", [reference], STEERED],
  ["a steering input with a Selection Reference", "saving", "guidance", [reference], STEERED],
] as const)("tries %s of an earlier page at once after the load, one time, while the page is %s",
  async (_, save, kind, references, replied) => {
    retain(kind, references);
    const panel = await openPanel(save);
    await expect.poll(() => ({ routes: panel.routes(), control: panel.shown() !== null, status: panel.status(),
      waits: readRunControl(scope) !== undefined })).toEqual({ ...replied, waits: false });
    await panel.render("saving");
    await panel.render("saved");
    if (kind === "cancel") {
      // The Run is cancelled, so the next message is a new Run.
      await panel.type("下一条。");
      expect(await panel.press("agent-runs")).toEqual(["cancel", "agent-runs"]);
    } else {
      // The controls come back after the answer.
      expect(await panel.press("cancel")).toEqual(["steering-inputs", "cancel"]);
    }
  });

// #2343: the page builds no pause, and a retained one still comes to its end.
it("sends a retained pause of an earlier page at once after the load, one time", async () => {
  retain("pause");
  const panel = await openPanel("not ready");
  await expect.poll(panel.status).toBe("任务已暂停，候选文字保持原样。");
  await panel.render("saved");
  expect({ routes: panel.routes(), stored: sessionStorage.getItem(`run_control:${OWNER}:${PROJECT}`) })
    .toEqual({ routes: ["pause"], stored: null });
});

it("keeps an edit of the author while a retained steering input waits for its reply", async () => {
  retain("guidance", [reference]);
  const panel = await openPanel("not ready", { steer: "conflicted", held: true });
  await expect.poll(panel.routes).toEqual(["steering-inputs"]);
  await panel.type(`${MESSAGE}保留人名。`);
  panel.reply();
  await expect.poll(panel.status).toBe("任务已结束，这次操作未执行。");
  await panel.render("saved");
  expect({ field: panel.field(), routes: await panel.press("agent-runs") })
    .toEqual({ field: `${MESSAGE}保留人名。`, routes: ["steering-inputs", "agent-runs"] });
});

it("sends a retained steering input whose Run ended only at a press of the author", async () => {
  retain("guidance", [reference]);
  const panel = await openPanel("saved", { steer: "conflicted" });
  await expect.poll(() => [panel.field(), panel.status()]).toEqual([MESSAGE, UNSENT]);
  expect(panel.routes()).toEqual(["steering-inputs"]);
  expect(await panel.press("agent-runs")).toEqual(["steering-inputs", "agent-runs"]);
});

it("forgets a retained steering input whose reply the Server cannot give again, and gives back the controls",
  async () => {
    retain("guidance");
    const panel = await openPanel("saved", { steer: "historical" });
    await expect.poll(panel.status).toBe(HISTORICAL_ACKNOWLEDGEMENT_MESSAGE);
    const stored = sessionStorage.getItem(`run_control:${OWNER}:${PROJECT}`);
    await panel.type("");
    expect({ stored, routes: await panel.press("cancel") }).toEqual({ stored: null,
      routes: ["steering-inputs", "cancel"] });
  });

const DECISION = "018f0000-0000-7001-8000-000000023411";
const PROPOSAL = "018f0000-0000-7001-8000-000000023412";
const LOCATION = { chapter_id: CHAPTER, manuscript_block_id: BLOCK, base_authoritative_revision_id: REVISION,
  candidate_text: "潮水在十点上涨。", explanation: "保持叙述的声音。", current: null,
  outcome: { kind: "opened" as const, proposal_id: PROPOSAL, operation_id: "018f0000-0000-7001-8000-000000023413",
    revision_id: "018f0000-0000-7001-8000-000000023414", validation_receipt_id: "018f0000-0000-7001-8000-000000023415" } };
const SUGGESTION: Partial<GetAgentRunResponse> = {
  results: [{ kind: "proposal", tool_call_id: "call", decision_id: DECISION, proposal_id: PROPOSAL, locations: [LOCATION] }],
  decision: { kind: "prose_change", decision_id: DECISION, selected: true, text: "", producer_input: "[]",
    locations: [LOCATION], continuation: { kind: "absent" }, authoritative: false,
    opened_proposal: { kind: "present", proposal_id: PROPOSAL } } };
const PAUSED_RECOVERY: Partial<GetAgentRunResponse> = { status: "paused", unknown_create_successor: { kind: "present",
  recovery_id: "018f0000-0000-7001-8000-000000023416", disposition: "paused", pause_reason: "budget_insufficient",
  predecessor_model_attempt_id: "018f0000-0000-7001-8000-000000023417",
  model_invocation_id: "018f0000-0000-7001-8000-000000023418", predecessor_fenced: false, allowance_consumed: false,
  predecessor_usage_kind: "unknown", predecessor_reservation_released: false, successor_settles_predecessor: false,
  supplies_tool_call: false, advances_predecessor_continuation: false, reuses_changed_context: false } };
const SUGGESTION_LINE = "这次修改涉及 1 个章节、1 处文字，具体建议在下方。";

// The Server admits the next message after such a Run (#2656), so the page also takes it as an ended one.
it.each([
  ["waits with an unknown outcome after it opened a suggestion", { ...SUGGESTION, status: "waiting" }, SUGGESTION_LINE],
  ["has a paused recovery after it opened a suggestion", { ...SUGGESTION, ...PAUSED_RECOVERY }, SUGGESTION_LINE],
  ["waits with an unknown outcome after an answer", { status: "waiting", decision: { kind: "advisory",
    decision_id: DECISION, selected: true, text: "潮水在十点上涨。", continuation: { kind: "absent" } },
    timeline: [{ kind: "kept_text", model_attempt_id: "018f0000-0000-7001-8000-000000023419", text: "潮水在十点上涨。" }] },
  "潮水在十点上涨。"],
  ["waits with an unknown outcome after its Tool calls", { status: "waiting", decision: { kind: "tool_request",
    decision_id: DECISION, calls: [] } }, "没有收到这次的结果，正文没有改动。请重新发送。"],
] satisfies [string, Partial<GetAgentRunResponse>, string][])(
  "shows a Run that %s as ended, and sends the next message as a new one", async (_, run, line) => {
    const panel = await openPanel("saved", { run });
    const turn = () => panel.host.querySelector("[data-assistant-current-run]")!;
    const lines = () => [...turn().querySelectorAll(".assistant-result")].map((part) => part.textContent);
    await expect.poll(lines).toEqual([line]);
    const ended = { control: panel.shown(), again: turn().querySelector("[data-regenerate-answer]") !== null,
      works: turn().textContent!.includes("正在思考…") };
    await panel.type(MESSAGE);
    await expect.poll(panel.shown).toBe("发送");

    const routes = await panel.press("agent-runs");

    expect({ ended, routes, sent: panel.sent() }).toEqual({ ended: { control: null, again: true, works: false },
      routes: ["agent-runs"], sent: [MESSAGE] });
  });

it("keeps a Run that a command paused in work, so the next message goes to it", async () => {
  const panel = await openPanel("saved", { run: { ...SUGGESTION, status: "paused" } });
  await expect.poll(panel.shown).toBe("停止");
  await panel.type(MESSAGE);
  await expect.poll(panel.shown).toBe("发送");

  expect(await panel.press("steering-inputs")).toEqual(["steering-inputs"]);
});
