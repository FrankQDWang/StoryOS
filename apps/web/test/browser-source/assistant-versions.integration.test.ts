import { act, createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import challengeFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-project-command-challenge.json";
import conversationFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-conversation.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import type { ReplacedAnswer } from "../../src/assistant-request-record.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// The versions of a turn in the assistant panel (#2407, ADR 0137 to ADR 0139): the row of each turn, 重新生成, and
// the change of the version. The panel shows one path and follows only its last Run.
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const P = `/api/v1/projects/${PROJECT}`;
const CONVERSATION = agentRunFixture.conversation_id;
const id = (suffix: string) => `018f0000-0000-7001-8000-0000000240${suffix}`;
const [EARLIER, FIRST, SECOND, NEW] = [id("01"), id("02"), id("03"), createFixture.effect.run_id];
const KEPT = `reasoning_effort:${OWNER}:${PROJECT}`;
const OTHER_CHAPTER = "这一轮是在另一章提问的，请回到那一章后再重新生成。";

const answered = (runId: string, text: string, status = "completed") => ({ ...agentRunFixture, project_scope: scope,
  run_id: runId, conversation_id: CONVERSATION, status, results: [], steering_inputs: [],
  decision: status === "completed" ? { kind: "advisory", decision_id: id("90"), selected: true, text,
    continuation: { kind: "absent" } } : { kind: "absent" } });
const row = (runId: string, message: string, text: string, versions?: string[]) => ({
  ...conversationFixture.runs[0], run_id: runId, conversation_id: CONVERSATION, chapter_id: CHAPTER,
  author_message: message, status: "completed", steering_inputs: [], results: [],
  decision: answered(runId, text).decision, ...(versions === undefined ? {} : { versions }) });

type Answer = (init: RequestInit | undefined) => Response | Promise<Response>;
let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.reverse()) await step();
  cleanup = [];
  localStorage.removeItem(KEPT);
});

/**
 * Opens the panel on the stored path `EARLIER` → `SECOND` (the second of two versions), with a fake Server that answers
 * only the exact requests of the test: each request takes the next answer of its queue, and each other request fails.
 */
async function openPanel(current: object = answered(SECOND, "Second answer."), { saving = false } = {}) {
  const queues = new Map<string, Answer[]>();
  const unexpected: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  const serve = (name: string, ...answers: (Answer | object)[]) => queues.set(name, [...queues.get(name) ?? [],
    ...answers.map((answer) => typeof answer === "function" ? answer as Answer : () => jsonResponse(answer))]);
  /** Holds the next answer of `name` until the test gives it. */
  const hold = (name: string) => {
    let give: (answer: Response) => void = () => {};
    const given = new Promise<Response>((resolve) => { give = resolve; });
    const state = { asked: false };
    serve(name, () => {
      state.asked = true;
      return given;
    });
    return { state, give };
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const name = `${init?.method ?? "GET"} ${url.pathname}${url.search}`;
    // A settled Run reads its research sources at each read; these Runs have none.
    if (url.pathname.endsWith("/research-sources") && [EARLIER, FIRST, SECOND, NEW].some((runId) =>
      url.pathname === `${P}/agent-runs/${runId}/research-sources`) && url.search === "") {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "No." }, 404);
    }
    const answer = queues.get(name)?.shift();
    if (answer === undefined) {
      unexpected.push(name);
      throw new TypeError(`unexpected request ${name}`);
    }
    if (init?.body !== undefined) bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return await answer(init);
  };
  serve(`GET ${P}/assistance`, { ...assistanceFixture, project_scope: scope });
  serve(`GET ${P}/skills`, { ...skillsFixture, project_scope: scope, skills: [] });
  serve(`GET ${P}/agent-runs/${SECOND}`, current);
  seedProseRequest({ scope, chapterId: CHAPTER, conversationId: CONVERSATION, message: "Second question.",
    correlationId: id("11"), idempotencyKey: id("12"), snapshotId: id("13"), runId: SECOND, versions: [FIRST, SECOND],
    history: [{ requestId: id("14"), chapterId: CHAPTER, conversationId: CONVERSATION, runId: EARLIER,
      run: answered(EARLIER, "Earlier answer."), message: "Earlier question.", status: "completed",
      result: "Earlier answer." }] });
  const replaced: ReplacedAnswer[] = [];
  const panelHost = openPanelHost();
  const { host } = panelHost;
  cleanup.push(async () => {
    await panelHost.close();
    expect(unexpected).toEqual([]);
  });
  // The context of the panel: during the automatic save, a send waits for its end.
  const render = (save: boolean) => act(async () => {
    panelHost.root.render(createElement(WritingAssistantPanel, { collapsed: false,
      context: { scope, chapterId: CHAPTER, canSubmit: !save, waitsForSave: save, baseUrl: location.origin, fetchImpl,
        cryptoImpl: crypto },
      onReplacedAnswer: (change) => { replaced.push(change); } }));
  });
  await render(saving);
  const current_ = () => host.querySelector("[data-assistant-current-run]");
  const history = () => host.querySelector(`[data-assistant-history-run="${EARLIER}"]`);
  /** The controls of the row of a turn by their names, with `off` for a control that is off, and its counter. */
  const row_ = (turn: Element | null) => {
    const actions = turn?.querySelector("[data-answer-actions]");
    return actions == null ? null : {
      controls: [...actions.querySelectorAll("button")].map((button) =>
        `${button.getAttribute("aria-label")}${button.disabled ? " off" : ""}`),
      counter: actions.querySelector("[data-answer-versions]")?.getAttribute("data-answer-versions") ?? null };
  };
  const answers = (turn: Element | null) => [...turn?.querySelectorAll(".assistant-result, [data-assistant-result-loading], [data-assistant-run-status]") ?? []]
    .map((line) => line.textContent);
  await expect.poll(() => answers(current_())).toEqual([(current as { status: string }).status === "completed"
    ? "Second answer." : "正在处理…"]);
  return { host, serve, hold, bodies, replaced, unexpected, current: current_, history, row: row_, answers, render,
    status: () => host.querySelector("[role=status]")?.textContent ?? null,
    click: async (turn: Element | null, name: string) => {
      await userEvent.click(turn!.querySelector<HTMLButtonElement>(`[data-answer-actions] [aria-label="${name}"]`)!);
    } };
}
type Panel = Awaited<ReturnType<typeof openPanel>>;

/** Serves the steps of a command before its answer. */
const commandSteps = (panel: Panel) => {
  panel.serve(`GET ${P}/manuscript/tree`, { ...treeFixture, project_scope: scope,
    snapshot: { ...treeFixture.snapshot, project_scope: scope } });
  panel.serve(`POST ${P}/anti-forgery-challenges`, challengeFixture);
};

it("shows 重新生成 after 复制 only on the last turn, and the counter of a turn with two versions", async () => {
  const panel = await openPanel();

  expect({ history: panel.row(panel.history()), current: panel.row(panel.current()) }).toEqual({
    history: { controls: ["复制"], counter: null },
    current: { controls: ["复制", "重新生成", "上一版", "下一版 off"], counter: "2/2" } });
});

it("shows the counter with the arrows off and no 重新生成 while the Run of the last turn works", async () => {
  const panel = await openPanel(answered(SECOND, "", "claimed"));
  panel.serve(`GET ${P}/agent-runs/${SECOND}/watch`, () => new Promise<Response>(() => {}));

  await expect.poll(() => panel.row(panel.current())).toEqual({ controls: ["上一版 off", "下一版 off"],
    counter: "2/2" });
});

it("sends 重新生成 with the shown effort, and shows the new version as a Run that works with the new count",
  async () => {
    localStorage.setItem(KEPT, "low");
    const panel = await openPanel();
    commandSteps(panel);
    const command = panel.hold(`POST ${P}/agent-runs`);

    await panel.click(panel.current(), "重新生成");
    await expect.poll(() => command.state.asked).toBe(true);
    const atClick = { answers: panel.answers(panel.current()), row: panel.row(panel.current()),
      replaced: [...panel.replaced] };
    panel.serve(`GET ${P}/agent-runs/${NEW}`, answered(NEW, "Third answer."));
    command.give(jsonResponse({ ...createFixture, project_scope: scope, conversation_id: CONVERSATION,
      effect: { ...createFixture.effect, conversation_id: CONVERSATION, closed_proposal_ids: [id("50")] } }, 202));
    await expect.poll(() => panel.answers(panel.current())).toEqual(["Third answer."]);
    const input = panel.bodies.at(-1)?.create_agent_run_input as Record<string, unknown>;

    expect({ atClick, conversation: input.conversation, effort: input.reasoning_effort,
      message: input.author_message, row: panel.row(panel.current()), replaced: panel.replaced }).toEqual({
      atClick: { answers: ["正在处理…"], row: { controls: ["上一版 off", "下一版 off"], counter: "3/3" },
        replaced: [{ kind: "start", turnRunId: SECOND, sourceRunIds: [FIRST, SECOND] }] },
      conversation: { kind: "version", conversation_id: CONVERSATION, run_id: SECOND },
      effort: "low", message: undefined,
      row: { controls: ["复制", "重新生成", "上一版", "下一版 off"], counter: "3/3" },
      replaced: [{ kind: "start", turnRunId: SECOND, sourceRunIds: [FIRST, SECOND] },
        { kind: "settled", turnRunId: SECOND, closedProposalIds: [id("50")] }] });
  });

it("shows the earlier version again with its sentence after a refused 重新生成", async () => {
  const panel = await openPanel();
  commandSteps(panel);
  panel.serve(`POST ${P}/agent-runs`, () => jsonResponse({ schema_id: "storyos.problem.v1",
    code: "invalid_chapter_join", message: "No." }, 422));
  // A refusal of the command reads the assistance again, as a refused send does.
  panel.serve(`GET ${P}/assistance`, { ...assistanceFixture, project_scope: scope });

  await panel.click(panel.current(), "重新生成");
  await expect.poll(panel.status).toBe(OTHER_CHAPTER);

  expect({ answers: panel.answers(panel.current()), row: panel.row(panel.current()), replaced: panel.replaced })
    .toEqual({ answers: ["Second answer."], row: { controls: ["复制", "重新生成", "上一版", "下一版 off"], counter: "2/2" },
      replaced: [{ kind: "start", turnRunId: SECOND, sourceRunIds: [FIRST, SECOND] },
        { kind: "ended", turnRunId: SECOND }] });
});

it("shows 正在读取结果… from the click of 上一版 until the read, then the path through that version", async () => {
  const panel = await openPanel();
  const read = panel.hold(`GET ${P}/conversations/${CONVERSATION}?through_run_id=${FIRST}`);

  await panel.click(panel.current(), "上一版");
  await expect.poll(() => read.state.asked).toBe(true);
  const atClick = { answers: panel.answers(panel.current()), row: panel.row(panel.current()),
    history: panel.answers(panel.history()) };
  panel.serve(`GET ${P}/agent-runs/${FIRST}`, answered(FIRST, "First answer."));
  read.give(jsonResponse({ ...conversationFixture, project_scope: scope, conversation_id: CONVERSATION,
    completeness: "complete", runs: [row(EARLIER, "Earlier question.", "Earlier answer."),
      row(FIRST, "Second question.", "First answer.", [FIRST, SECOND])] }));
  await expect.poll(() => panel.answers(panel.current())).toEqual(["First answer."]);

  expect({ atClick, row: panel.row(panel.current()), history: panel.answers(panel.history()),
    followed: panel.host.querySelector("[data-writing-assistant]")?.getAttribute("data-assistant-run-id") }).toEqual({
    atClick: { answers: ["正在读取结果…"], row: { controls: ["上一版 off", "下一版"], counter: "1/2" },
      history: ["Earlier answer."] },
    row: { controls: ["复制", "重新生成", "上一版 off", "下一版"], counter: "1/2" },
    history: ["Earlier answer."], followed: FIRST });
});

it("keeps the shown version with its sentence when the read of another version fails", async () => {
  const panel = await openPanel();
  panel.serve(`GET ${P}/conversations/${CONVERSATION}?through_run_id=${FIRST}`, () => jsonResponse({
    schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "No." }, 404));

  await panel.click(panel.current(), "上一版");
  await expect.poll(panel.status).toBe("无法切换到这个版本，请稍后再试。");

  expect({ answers: panel.answers(panel.current()), row: panel.row(panel.current()) }).toEqual({
    answers: ["Second answer."], row: { controls: ["复制", "重新生成", "上一版", "下一版 off"], counter: "2/2" } });
});

it("waits for the automatic save before it sends 重新生成, as a message does", async () => {
  const panel = await openPanel(undefined, { saving: true });

  await panel.click(panel.current(), "重新生成");
  await expect.poll(() => panel.row(panel.current())?.counter).toBe("3/3");
  const waiting = { answers: panel.answers(panel.current()), bodies: panel.bodies.length };
  commandSteps(panel);
  panel.serve(`POST ${P}/agent-runs`, () => jsonResponse({ ...createFixture, project_scope: scope,
    conversation_id: CONVERSATION, effect: { ...createFixture.effect, conversation_id: CONVERSATION } }, 202));
  panel.serve(`GET ${P}/agent-runs/${NEW}`, answered(NEW, "Third answer."));
  await panel.render(false);
  await expect.poll(() => panel.answers(panel.current())).toEqual(["Third answer."]);

  expect({ waiting, conversation: (panel.bodies.at(-1)?.create_agent_run_input as Record<string, unknown>).conversation })
    .toEqual({ waiting: { answers: ["正在处理…"], bodies: 0 },
      conversation: { kind: "version", conversation_id: CONVERSATION, run_id: SECOND } });
});
