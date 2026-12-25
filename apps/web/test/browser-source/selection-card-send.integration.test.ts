import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import challengeFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-project-command-challenge.json";
import conversationFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-conversation.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import listFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-project-conversations.json";
import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import steerFixture from "../../../../generated/golden-wire/storyos-public-release-1/steer-agent-run.json";
import type { AssistantRequestRecord } from "../../src/assistant-request-record.ts";
import { composerPortOf, keepCardText, useKeptCardTexts } from "../../src/composer-port.ts";
import { readRunControl, runControlKey } from "../../src/run-control-intent.ts";
import type { ChapterTextReference } from "../../src/selection-reference.ts";
import {
  addDraftReferences, clearDraftReferences, draftEntries, rebaseDraftReferences, removeDraftReference,
  type DraftReference,
} from "../../src/selection-reference-draft.ts";
import { WritingAssistantPanel, type AssistantContext } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse } from "./scenario.ts";

// The send of the card of selected text goes by the composer (docs/design/ui-standards.md, "Manuscript"). These tests
// call the port of the composer as the card does, and read the requests and the composer.

const RUN = "018f0000-0000-7001-8000-000000000c51";
const NEXT_RUN = createFixture.effect.run_id;
const CONVERSATION = agentRunFixture.conversation_id;
/** Another Conversation of the Project, with one settled Run, that the author can open from 历史对话. */
const OTHER = "018f0000-0000-7001-8000-000000000c61";
const OTHER_RUN = "018f0000-0000-7001-8000-000000000c62";
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const PREFIX = `/api/v1/projects/${PROJECT}`;
const CARD = "这段写短一点";
/** The Revision of the automatic save. */
const SAVED = "018f0000-0000-7001-8000-000000000c5f";
const DRAFT = "草稿还在";

function entry(start: number, end: number, moved = false): Omit<DraftReference, "key"> {
  const reference: ChapterTextReference = { kind: "chapter_text", chapter_id: CHAPTER,
    base_authoritative_revision_id: REVISION, coordinate_profile: "storyos.editor.utf16-code-unit.v1",
    start: { manuscript_block_id: BLOCK, offset: start }, end: { manuscript_block_id: BLOCK, offset: end } };
  return { reference, label: { chapter: "第 1 章 渡口", part: { kind: "paragraphs", first: 1, last: 1 } }, moved };
}

type Options = {
  /** An AgentRun works in the Conversation of the panel. */
  active?: boolean;
  /** The steering reply waits for this promise. */
  steerHeld?: Promise<void>;
  /** `historical`: the Server cannot confirm an earlier answer. `lost`: the answer does not come (a network error). */
  steer?: "retained" | "refused" | "conflicted" | "historical" | "lost";
  /** The answers of the same steering input after the first one. */
  later?: ("retained" | "conflicted")[];
  create?: "admitted" | "refused";
  /** The read of the Run fails after it settled. */
  runReadFails?: boolean;
  /** The first read of the Run after it settled waits for this promise, and fails when it gives false. */
  runReadHeld?: Promise<boolean>;
  /** The draft of an earlier page stays, as at a reload. */
  keepDraft?: boolean;
  context?: Partial<AssistantContext>;
};

async function openPanel({ active = false, steer: firstSteer = "retained", later = [], create = "admitted", context = {},
  steerHeld, runReadFails = false, runReadHeld, keepDraft = false }: Options = {}) {
  // The draft of an earlier test stays in the memory of the module.
  if (!keepDraft) clearDraftReferences(scope, draftEntries(scope).map((item) => item.key));
  if (active) {
    seedProseRequest({ scope, message: "Help with this passage.", chapterId: CHAPTER,
      correlationId: "018f0000-0000-7001-8000-000000000c52", idempotencyKey: "018f0000-0000-7001-8000-000000000c53",
      snapshotId: "018f0000-0000-7001-8000-000000000c54", runId: RUN, conversationId: CONVERSATION });
  }
  let settled = false;
  let held = steerHeld;
  let heldRead = runReadHeld;
  let assistance: Promise<void> | undefined;
  const commands: { route: string; body: Record<string, unknown> }[] = [];
  const watch = runWatchFake();
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const request = `${init?.method ?? "GET"} ${path}`;
    if (request === `GET ${PREFIX}/assistance`) {
      await assistance;
      return jsonResponse({ ...assistanceFixture, project_scope: scope });
    }
    if (request === `GET ${PREFIX}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope });
    if (request === `POST ${PREFIX}/anti-forgery-challenges`) return jsonResponse(challengeFixture);
    if (request === `GET ${PREFIX}/manuscript/tree`) return jsonResponse({ ...treeFixture, project_scope: scope,
      snapshot: { ...treeFixture.snapshot, project_scope: scope } });
    if (request === `GET ${PREFIX}/conversations`) return jsonResponse({ ...listFixture, project_scope: scope,
      completeness: "complete", conversations: [{ conversation_id: OTHER, label: "另一个对话",
        first_run_created_at: "2026-11-27T09:00:00.000Z", newest_run_created_at: "2026-11-27T09:00:00.000Z",
        newest_run_status: "completed" }] });
    if (request === `GET ${PREFIX}/conversations/${OTHER}`) return jsonResponse({ ...conversationFixture,
      project_scope: scope, conversation_id: OTHER, completeness: "complete", runs: [{ run_id: OTHER_RUN,
        author_message: "另一个问题", chapter_id: CHAPTER, status: "completed", created_at: "2026-11-27T09:30:00.000Z",
        decision: { kind: "absent" }, results: [], unknown_create_successor: { kind: "absent" } }] });
    if (request === `GET ${PREFIX}/agent-runs/${OTHER_RUN}`) return jsonResponse({ ...agentRunFixture,
      project_scope: scope, run_id: OTHER_RUN, conversation_id: OTHER, status: "completed", decision: { kind: "absent" } });
    const run = [RUN, NEXT_RUN, OTHER_RUN].find((id) => request === `GET ${PREFIX}/agent-runs/${id}/research-sources`);
    if (run !== undefined) return jsonResponse({ ...sourcesFixture, project_scope: scope, run_id: run, snapshots: [],
      gaps: [], unknown_calls: [] });
    if (request === `GET ${PREFIX}/agent-runs/${RUN}` && heldRead !== undefined && settled) {
      const first = heldRead;
      heldRead = undefined;
      if (!await first) return jsonResponse({ code: "internal_error" }, 500);
    }
    if (request === `GET ${PREFIX}/agent-runs/${RUN}` && runReadFails && settled) {
      return jsonResponse({ code: "internal_error" }, 500);
    }
    if (request === `GET ${PREFIX}/agent-runs/${RUN}`) return jsonResponse({ ...agentRunFixture, project_scope: scope,
      run_id: RUN, status: settled ? "completed" : "claimed", decision: { kind: "absent" } });
    if ([RUN, NEXT_RUN].some((id) => request === `GET ${PREFIX}/agent-runs/${id}/watch`)) return watch.answer(init);
    if (request === `GET ${PREFIX}/agent-runs/${NEXT_RUN}`) return jsonResponse({ ...agentRunFixture,
      project_scope: scope, run_id: NEXT_RUN, status: "queued", decision: { kind: "absent" } });
    if (request === `GET ${PREFIX}/activity`) {
      const created = commands.find((command) => command.route === "agent-runs")!.body
        .create_agent_run_input as { correlation_id: string };
      return new Response(`data: ${JSON.stringify({ event_kind: "agent_run_created", project_scope: scope,
        correlation_id: created.correlation_id, payload: { run_id: NEXT_RUN } })}\n\n`,
      { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    if (request !== `POST ${PREFIX}/agent-runs/${RUN}/steering-inputs` && request !== `POST ${PREFIX}/agent-runs`) {
      unexpected.push(request);
      throw new Error(`Unexpected request ${request}`);
    }
    commands.push({ route: path.split("/").at(-1)!, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    if (path.endsWith("/steering-inputs")) {
      const steer = commands.length === 1 ? firstSteer : later.shift() ?? firstSteer;
      await held;
      // The answers of the Server (steer_agent_run.rs): a refusal before the admission, or a receipt of the outcome.
      if (steer === "refused") return jsonResponse({ code: "steering_reference_limit" }, 413);
      if (steer === "historical") return jsonResponse({ code: "historical_acknowledgement_unavailable" }, 409);
      if (steer === "lost") throw new TypeError("Failed to fetch");
      if (steer === "conflicted") settled = true;
      return jsonResponse({ ...steerFixture, project_scope: scope,
        receipt: { ...steerFixture.receipt, project_scope: scope,
          result: steer === "conflicted" ? "conflicted" : steerFixture.receipt.result },
        effect: steer === "conflicted" ? { kind: "conflicted", reason: "terminal_run" }
          : { ...steerFixture.effect, run_id: RUN } });
    }
    if (create === "refused") return jsonResponse({ code: "conversation_busy" }, 422);
    return jsonResponse({ ...createFixture, project_scope: scope, conversation_id: CONVERSATION,
      effect: { ...createFixture.effect, conversation_id: CONVERSATION } }, 202);
  };
  const panel = openPanelHost();
  const { host } = panel;
  let reveals = 0;
  const settle = async () => {
    for (let turn = 0; turn < 40; turn += 1) await act(async () => { await Promise.resolve(); });
  };
  let view = 0;
  let record: AssistantRequestRecord | undefined;
  const render = async (change: Partial<AssistantContext> = {}, first = () => {}) => {
    await act(async () => {
      first();
      panel.root.render(createElement(WritingAssistantPanel, { key: view, collapsed: false,
        onRequestRecord: (opened) => { record = opened; }, onReveal: () => { reveals += 1; },
        context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto,
          ...context, ...change } }));
    });
    await settle();
  };
  await render();
  const field = () => host.querySelector("textarea")!;
  const type = async (text: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), text);
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  /** Sends as the card does, and gives true when the send started. */
  const send = async (text: string, entries = [entry(0, 2)], tracked = new Set<string>()) => {
    let started = false;
    await act(async () => { started = composerPortOf(scope)!.send(text, entries, tracked); });
    await settle();
    return started;
  };
  const screen = () => ({
    composer: field().value,
    chips: [...host.querySelectorAll("[data-selection-reference-label]")].length,
    messages: [...host.querySelectorAll(".assistant-author-message")].map((message) => message.textContent)
      .filter((text) => text !== "Help with this passage."),
  });
  const sent = () => commands.map((command) => {
    const input = (command.body.create_agent_run_input ?? command.body.steer_agent_run_input) as {
      author_message: { text: string }; selection_references?: unknown[]; skill_selections?: unknown;
      working_target?: { references?: unknown[] } };
    return { route: command.route, text: input.author_message.text,
      references: (input.selection_references ?? input.working_target?.references ?? []).length,
      skills: input.skill_selections !== undefined };
  });
  /** The references of each request: their offsets, and `saved` when they have the Revision of the save. */
  const sentPlaces = () => commands.map((command) => {
    const input = (command.body.create_agent_run_input ?? command.body.steer_agent_run_input) as {
      selection_references?: ChapterTextReference[]; working_target?: { references?: ChapterTextReference[] } };
    return (input.selection_references ?? input.working_target?.references ?? []).map((reference) =>
      `${reference.start.offset}-${reference.end.offset}${reference.base_authoritative_revision_id === SAVED ? " saved" : ""}`);
  });
  /** A new page load: the stored records stay, and the answers of the Server do not wait. */
  const reload = async () => {
    held = undefined;
    await panel.reload();
    await render();
  };
  /** Holds each later assistance read, as its tries do, and gives the step that answers it. */
  const holdAssistance = () => {
    let answer = () => {};
    assistance = new Promise<void>((resolve) => { answer = resolve; });
    return async () => { answer(); await settle(); };
  };
  /** As the workspace does: `first` and the call to the composer are in one batch with the panel of the next view. */
  const nextView = (first = () => {}) => {
    view += 1;
    return render({}, () => { first(); composerPortOf(scope)!.leaves(); });
  };
  const status = () => host.querySelector("[role=status]")?.textContent ?? null;
  return { host, panel, record: () => record, render, reload, holdAssistance, nextView, status, type, send, screen, sent, sentPlaces, settle, field, reveals: () => reveals, watch,
    close: async () => {
      await panel.close();
      expect(unexpected).toEqual([]);
    } };
}

it("sends the text of the card with its references as one message, and the draft of the composer stays", async () => {
  const panel = await openPanel();
  try {
    addDraftReferences(scope, [entry(5, 7)]);
    await panel.type(DRAFT);
    const port = composerPortOf(scope)!;
    await act(async () => { port.addSkill(port.skills[0]!.reference); });
    const started = await panel.send(CARD);
    expect({ started, sent: panel.sent(), ...panel.screen(), reveals: panel.reveals(),
      skills: panel.host.querySelectorAll("[data-skill-chip]").length }).toEqual({
      started: true, sent: [{ route: "agent-runs", text: CARD, references: 1, skills: false }],
      composer: DRAFT, chips: 1, messages: [CARD], reveals: 2, skills: 1 });
  } finally {
    await panel.close();
  }
});

it("sends a steering input while the assistant works, and the draft of the composer stays", async () => {
  const panel = await openPanel({ active: true });
  try {
    await panel.type(DRAFT);
    const started = await panel.send(CARD);
    await expect.poll(() => draftEntries(scope).length).toBe(0);
    expect({ started, sent: panel.sent(), composer: panel.field().value,
      draft: draftEntries(scope).length }).toEqual({ started: true,
      sent: [{ route: "steering-inputs", text: CARD, references: 1, skills: false }], composer: DRAFT, draft: 0 });
  } finally {
    await panel.close();
  }
});

it("puts the text of a refused steering input before the draft of the composer, with its references", async () => {
  const panel = await openPanel({ active: true, steer: "refused" });
  try {
    await panel.type(DRAFT);
    await panel.send(CARD);
    expect(panel.screen()).toEqual({ composer: `${CARD}\n${DRAFT}`, chips: 1, messages: [] });
  } finally {
    await panel.close();
  }
});

it("sends a conflicted steering input of the card as the next Run, also after an edit of the composer", async () => {
  let reply = () => {};
  const panel = await openPanel({ active: true, steer: "conflicted",
    steerHeld: new Promise<void>((resolve) => { reply = resolve; }) });
  try {
    await panel.type(DRAFT);
    await panel.send(CARD);
    // The author edits the draft of the composer before the reply.
    await panel.type(`${DRAFT}!`);
    // The stored steering input records that it came from the card, and a stored value of another shape is not read.
    const stored = sessionStorage.getItem(runControlKey(scope))!;
    const recorded = readRunControl(scope);
    sessionStorage.setItem(runControlKey(scope), JSON.stringify({ ...JSON.parse(stored), card: "yes" }));
    const other = readRunControl(scope);
    sessionStorage.setItem(runControlKey(scope), stored);
    reply();
    await panel.settle();
    expect({ card: recorded?.kind === "guidance" ? recorded.card : undefined, other,
      sent: panel.sent().map((item) => [item.route, item.text]), composer: panel.field().value }).toEqual({
      card: true, other: undefined, sent: [["steering-inputs", CARD], ["agent-runs", CARD]], composer: `${DRAFT}!` });
  } finally {
    await panel.close();
  }
});

it("holds the text of the card for the automatic save, then sends it; the draft of the composer stays", async () => {
  const panel = await openPanel({ context: { canSubmit: false, waitsForSave: true } });
  try {
    await panel.type(DRAFT);
    const started = await panel.send(CARD);
    const holding = { started, sent: panel.sent().length, ...panel.screen(),
      second: composerPortOf(scope)!.canSend };
    await panel.render({ canSubmit: true, waitsForSave: false });
    expect({ holding, sent: panel.sent(), composer: panel.field().value }).toEqual({
      holding: { started: true, sent: 0, composer: DRAFT, chips: 0, messages: [CARD], second: false },
      sent: [{ route: "agent-runs", text: CARD, references: 1, skills: false }], composer: DRAFT });
  } finally {
    await panel.close();
  }
});

it("puts the text of a refused send before the draft of the composer, and its references come back", async () => {
  const panel = await openPanel({ create: "refused" });
  try {
    await panel.type(DRAFT);
    const started = await panel.send(CARD);
    expect({ started, ...panel.screen() }).toEqual({ started: true, composer: `${CARD}\n${DRAFT}`, chips: 1,
      messages: [] });
  } finally {
    await panel.close();
  }
});

it("starts no send when the draft cannot hold the references, or when the assistant cannot take a message", async () => {
  const panel = await openPanel({ context: { canSubmit: false } });
  try {
    const blocked = { canSend: composerPortOf(scope)!.canSend, started: await panel.send(CARD) };
    await panel.render({ canSubmit: true });
    addDraftReferences(scope, Array.from({ length: 8 }, (_, index) => entry(10 + index, 11 + index)));
    const full = await panel.send(CARD, [entry(0, 2)]);
    expect({ blocked, full, sent: panel.sent(), draft: draftEntries(scope).length, composer: panel.field().value })
      .toEqual({ blocked: { canSend: false, started: false }, full: false, sent: [], draft: 8, composer: "" });
  } finally {
    await panel.close();
  }
});

it("puts the text of a card that closed after the draft, and opens the panel", async () => {
  const panel = await openPanel();
  try {
    await panel.type(DRAFT);
    await act(async () => { keepCardText(scope, CARD); });
    await panel.settle();
    expect({ composer: panel.field().value, reveals: panel.reveals() }).toEqual({ composer: `${DRAFT}\n${CARD}`,
      reveals: 1 });
  } finally {
    await panel.close();
  }
});

it("adds a Skill of the card to the next message, with the focus in the field, and offers no Skill during a Run",
  async () => {
    const panel = await openPanel();
    try {
      await panel.type(DRAFT);
      const port = composerPortOf(scope)!;
      const offered = port.skills.map((skill) => skill.reference.name);
      await act(async () => { port.addSkill(port.skills[0]!.reference); });
      await panel.settle();
      const added = { chips: [...panel.host.querySelectorAll("[data-skill-chip]")].map((chip) =>
        chip.getAttribute("data-skill-chip")), focused: document.activeElement === panel.field(),
      composer: panel.field().value, offered: composerPortOf(scope)!.skills.length, reveals: panel.reveals() };
      expect({ offered, added }).toEqual({ offered: ["dialogue-style-guide"], added: { chips: ["dialogue-style-guide"],
        focused: true, composer: DRAFT, offered: 0, reveals: 1 } });
    } finally {
      await panel.close();
    }
    const working = await openPanel({ active: true });
    try {
      expect(composerPortOf(scope)!.skills).toEqual([]);
    } finally {
      await working.close();
    }
  });

/**
 * The place of the text and the references of a card message (PR 2347, table of finding 1): `C` the Conversation,
 * `K` the composer, `R` the stored request that waits for its answer.
 */
function placeOf(panel: Awaited<ReturnType<typeof openPanel>>) {
  const stored = readRunControl(scope);
  const inComposer = panel.field().value.includes(CARD);
  const own = draftEntries(scope).some((item) => item.reference.kind === "chapter_text" && item.reference.start.offset === 0);
  const shown = panel.screen().chips > 0;
  const runs = panel.sent().filter((item) => item.route === "agent-runs").length;
  const card = stored?.kind === "guidance" && stored.card === true;
  if (inComposer && own && shown && !card) return "K";
  if (!inComposer && own && !shown && stored !== undefined) return "R";
  if (!inComposer && !own && (runs > 0 || panel.sent().some((item) => item.route === "steering-inputs"))) return "C";
  return JSON.stringify({ inComposer, own, shown, stored: stored !== undefined, card, runs });
}

/** Each end of a card steering input, with the Server answer and the place of its text in the same Conversation. */
const ENDS = [
  { end: "retained", options: {}, same: "C" },
  { end: "conflicted, the resend starts", options: { steer: "conflicted" }, same: "C" },
  { end: "conflicted, the resend does not start", options: { steer: "conflicted", create: "refused" }, same: "K" },
  { end: "conflicted, the Run read fails", options: { steer: "conflicted", runReadFails: true }, same: "K" },
  { end: "refused", options: { steer: "refused" }, same: "K" },
  { end: "historical answer", options: { steer: "historical" }, same: "K" },
  { end: "no known result", options: { steer: "lost" }, same: "R" },
] as const;

it.each(ENDS)("keeps the card message in one place in its Conversation: $end", async ({ options, same }) => {
  const panel = await openPanel({ active: true, ...options as Options });
  try {
    await panel.send(CARD);
    await panel.settle();
    expect(placeOf(panel)).toBe(same);
  } finally {
    await panel.close();
  }
});

it.each(ENDS)("keeps the card message in one place when the author opens another Conversation: $end",
  async ({ options, same }) => {
    let reply = () => {};
    const panel = await openPanel({ active: true, ...options as Options,
      steerHeld: new Promise<void>((resolve) => { reply = resolve; }) });
    try {
      await panel.send(CARD);
      // The Run settles before the answer, so the author can open another Conversation.
      await act(async () => { panel.watch.last.send({ ...agentRunFixture, project_scope: scope, run_id: RUN,
        status: "completed", decision: { kind: "absent" } }); });
      await panel.settle();
      for (const selector of ["[data-assistant-conversation-history]", `[data-assistant-conversation-entry="${OTHER}"]`]) {
        await act(async () => { panel.host.querySelector<HTMLElement>(selector)!.click(); });
        await panel.settle();
      }
      expect(panel.host.querySelector("[data-assistant-run-id]")?.getAttribute("data-assistant-run-id"))
        .toBe(OTHER_RUN);
      reply();
      await panel.settle();
      // A conflicted message is not sent in another Conversation: it goes back into the composer.
      expect(placeOf(panel)).toBe(same === "C" && options !== ENDS[0].options ? "K" : same);
    } finally {
      await panel.close();
    }
  });

it.each(ENDS)("makes the card message a message of the composer after a reload: $end", async ({ options }) => {
  // The answer of the first page does not come before the reload.
  const panel = await openPanel({ active: true, ...options as Options, steerHeld: new Promise<void>(() => {}) });
  try {
    await panel.send(CARD);
    await panel.reload();
    const stored = readRunControl(scope);
    expect({ card: stored?.kind === "guidance" ? stored.card : undefined, place: placeOf(panel) })
      .toEqual({ card: undefined, place: options === ENDS[0].options ? "C" : "K" });
  } finally {
    await panel.close();
  }
});

it("keeps the card text in the card when the store refuses the record of the steering input", async () => {
  const panel = await openPanel({ active: true });
  try {
    const store = sessionStorage.setItem.bind(sessionStorage);
    const refuse = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key === runControlKey(scope)) throw new DOMException("full", "QuotaExceededError");
      store(key, value);
    });
    const started = await panel.send(CARD);
    refuse.mockRestore();
    expect({ started, sent: panel.sent(), draft: draftEntries(scope).length, ...panel.screen() })
      .toEqual({ started: false, sent: [], draft: 0, composer: "", chips: 0, messages: [] });
  } finally {
    await panel.close();
  }
});

it("puts the card message in the composer at its next start when the composer ended before the answer", async () => {
  let reply = () => {};
  const first = await openPanel({ active: true, steer: "refused",
    steerHeld: new Promise<void>((resolve) => { reply = resolve; }) });
  await first.send(CARD);
  await first.close();
  // The number of kept texts of the card, as a composer reads it. Only the refusal keeps the text.
  let kept = 0;
  const probe = createRoot(document.createElement("div"));
  await act(async () => { probe.render(createElement(() => { kept = useKeptCardTexts(scope); return null; })); });
  const before = kept;
  reply();
  await expect.poll(() => kept).toBe(1);
  await act(async () => { probe.unmount(); });
  expect(before).toBe(0);
  const panel = await openPanel({ active: true, keepDraft: true });
  try {
    await panel.settle();
    expect(placeOf(panel)).toBe("K");
  } finally {
    await panel.close();
  }
});

it("makes the text of a closed card an edit of the author, so a conflicted message of the composer is not sent again",
  async () => {
    let reply = () => {};
    const panel = await openPanel({ active: true, steer: "conflicted",
      steerHeld: new Promise<void>((resolve) => { reply = resolve; }) });
    try {
      await panel.type(DRAFT);
      await act(async () => { panel.host.querySelector("form")!.requestSubmit(); });
      await act(async () => { keepCardText(scope, CARD); });
      reply();
      await panel.settle();
      expect({ sent: panel.sent().map((item) => item.route), composer: panel.field().value })
        .toEqual({ sent: ["steering-inputs"], composer: `${DRAFT}\n${CARD}` });
    } finally {
      await panel.close();
    }
  });

it("reads the references of a message of the composer that waited for the save from the draft at the send", async () => {
  const tracked = new Set<string>();
  const panel = await openPanel({ context: { canSubmit: false, waitsForSave: true } });
  try {
    addDraftReferences(scope, [entry(5, 7, true), entry(8, 9, true)], tracked);
    await panel.type(DRAFT);
    await act(async () => { panel.host.querySelector("form")!.requestSubmit(); });
    // The save gives the first reference its Revision, and the text of the second is gone.
    const gone = draftEntries(scope)[1]!;
    await act(async () => {
      removeDraftReference(scope, gone.key);
      rebaseDraftReferences(scope, CHAPTER, tracked, SAVED);
    });
    await panel.render({ canSubmit: true, waitsForSave: false });
    expect(panel.sentPlaces()).toEqual([["5-7 saved"]]);
  } finally {
    await panel.close();
  }
});

it("reads the references of a card message that waited for the save from the draft at the send", async () => {
  const tracked = new Set<string>();
  const panel = await openPanel({ context: { canSubmit: false, waitsForSave: true } });
  try {
    // A reference of the composer is also one of the card.
    addDraftReferences(scope, [entry(5, 7, true)], tracked);
    await panel.send(CARD, [entry(0, 2, true), entry(5, 7, true)], tracked);
    await act(async () => { rebaseDraftReferences(scope, CHAPTER, tracked, SAVED); });
    await panel.render({ canSubmit: true, waitsForSave: false });
    expect({ sent: panel.sentPlaces(), draft: draftEntries(scope).length }).toEqual({ sent: [["0-2 saved", "5-7 saved"]],
      draft: 1 });
  } finally {
    await panel.close();
  }
});

// Issue 2623: a message and a draft have one place at each moment, also between a state change and its commit.
const UNSENT = "上次的消息未发送，已放回输入框。请检查后重新发送。";
const STEERING = "再短一些";

it("keeps a message with its Skill that a step gave back in the same batch as the change of the view", async () => {
  const panel = await openPanel({ context: { canSubmit: false, waitsForSave: true } });
  try {
    const port = composerPortOf(scope)!;
    await act(async () => { port.addSkill(port.skills[0]!.reference); });
    await panel.type(DRAFT);
    await act(async () => { panel.host.querySelector("form")!.requestSubmit(); });
    const waiting = panel.screen();
    // The open of another Conversation ends the wait, and the message goes back.
    await panel.nextView(() => { panel.record()!.select(OTHER); });
    expect({ waiting, next: panel.field().value, skills: panel.host.querySelectorAll("[data-skill-chip]").length })
      .toEqual({ waiting: { composer: "", chips: 0, messages: [DRAFT] }, next: DRAFT, skills: 1 });
  } finally {
    await panel.close();
  }
});

it.each([
  ["waits for its resend", "conflicted", [], { composer: `${STEERING}！`, status: null, sent: 1 }],
  ["has no known answer, and the Run took it", "lost", ["retained"], { composer: `${STEERING}！`, status: null, sent: 2 }],
  ["has no known answer, and the Run ended", "lost", ["conflicted"],
    { composer: `${STEERING}！`, status: "任务已结束，这次操作未执行。", sent: 2 }],
] as const)("keeps what the author types after a page load before the assistance answer, when a stored steering text %s",
  async (_, steer, later, after) => {
    // During the save, the resend waits, so its text is in the browser storage at the page load.
    const panel = await openPanel({ active: true, steer, later: [...later] });
    try {
      await panel.type(STEERING);
      if (steer === "conflicted") await panel.render({ canSubmit: false, waitsForSave: true });
      await act(async () => { panel.host.querySelector("form")!.requestSubmit(); });
      await panel.settle();
      const answer = panel.holdAssistance();
      await panel.reload();
      const loaded = { composer: panel.field().value, status: panel.status() };
      await panel.type(`${panel.field().value}！`);
      await answer();
      expect({ loaded, composer: panel.field().value, status: panel.status(), sent: panel.sent().length })
        .toEqual({ loaded: { composer: STEERING, status: null }, ...after });
    } finally {
      await panel.close();
    }
  });

it("tells that a resent message of an earlier view is not sent only after the assistance answer", async () => {
  const saving = { canSubmit: false, waitsForSave: true };
  const panel = await openPanel({ active: true, steer: "conflicted", context: saving });
  try {
    await panel.type(STEERING);
    await act(async () => { panel.host.querySelector("form")!.requestSubmit(); });
    await panel.settle();
    const waiting = panel.screen();
    const answer = panel.holdAssistance();
    await panel.nextView();
    const tries = { composer: panel.field().value, status: panel.status(),
      control: panel.host.querySelector(".composer-actions button") };
    await answer();
    expect({ waiting, tries, composer: panel.field().value, status: panel.status() }).toEqual({
      waiting: { composer: "", chips: 0, messages: [STEERING] },
      tries: { composer: STEERING, status: null, control: null }, composer: STEERING, status: UNSENT });
  } finally {
    await panel.close();
  }
});

// The view changes while a steering input has no answer. Its answer comes before or after the next view sends it again.
const ENDED = `${CARD}\n${DRAFT}`;
it.each([
  ["the card", "retained", DRAFT, null], ["the card", "refused", ENDED, "这次操作未被接收。请检查当前任务和写作权限。"],
  ["the card", "conflicted", ENDED, UNSENT],
  ["the composer", "retained", "", null], ["the composer", "refused", STEERING, "这次操作未被接收。请检查当前任务和写作权限。"],
  ["the composer", "conflicted", STEERING, UNSENT],
].flatMap((row) => [[...row, "before"], [...row, "after"]]) as [string, "retained" | "refused" | "conflicted", string,
  string | null, string][])("has a steering input of %s one time in the next view when it is %s: %j, %j, with the answer "
  + "%s the send of the next view", async (source, steer, composer, status, order) => {
  let reply = () => {};
  const panel = await openPanel({ active: true, steer, steerHeld: new Promise<void>((resolve) => { reply = resolve; }) });
  try {
    await panel.type(source === "the card" ? DRAFT : STEERING);
    if (source === "the card") await panel.send(CARD);
    else await act(async () => { panel.host.querySelector("form")!.requestSubmit(); });
    await panel.settle();
    const answer = panel.holdAssistance();
    await panel.nextView();
    const next = panel.screen();
    if (order === "after") await answer();
    reply();
    await panel.settle();
    if (order === "before") await answer();
    expect({ next: [next.composer, next.chips], composer: panel.field().value, status: panel.status(),
      sent: panel.sent().map((item) => item.route) }).toEqual({ next: [source === "the card" ? DRAFT : STEERING, 0],
      composer, status, sent: ["steering-inputs", "steering-inputs"] });
  } finally {
    await panel.close();
  }
});

// The answer is stored, and the read of the Run after it is open. The first view keeps the message until its last step.
it.each([["the card", true], ["the card", false], ["the composer", true], ["the composer", false]] as const)(
  "has a conflicted steering input of %s one time in the next view when the view changes during the read of the Run, "
  + "and that read passes: %s", async (source, passes) => {
    let answerRead = (_passes: boolean) => {};
    const panel = await openPanel({ active: true, steer: "conflicted",
      runReadHeld: new Promise<boolean>((resolve) => { answerRead = resolve; }) });
    try {
      await panel.type(source === "the card" ? DRAFT : STEERING);
      if (source === "the card") await panel.send(CARD);
      else await act(async () => { panel.host.querySelector("form")!.requestSubmit(); });
      await panel.settle();
      await panel.nextView();
      // The change back gives the same field.
      await panel.nextView();
      const composer = source === "the card" ? ENDED : STEERING;
      const next = { composer: panel.field().value, status: panel.status() };
      answerRead(passes);
      await panel.settle();
      expect({ next, composer: panel.field().value, status: panel.status(), sent: panel.sent().map((item) => item.route) })
        .toEqual({ next: { composer, status: UNSENT }, composer, status: UNSENT, sent: ["steering-inputs"] });
    } finally {
      await panel.close();
    }
  });

// The text of a stored steering input is in a field at most one time, and a text that the author deleted stays away.
const REFUSED = "任务已结束，这次操作未执行。";
it.each([1, 2].flatMap((views) => [
  { source: "the composer", steer: "retained", left: "", later: "", composer: "", status: null, views },
  { source: "the composer", steer: "conflicted", left: "", later: "", composer: "", status: REFUSED, views },
  { source: "the composer", steer: "conflicted", left: "", later: DRAFT, composer: DRAFT, status: REFUSED, views },
  { source: "the composer", steer: "conflicted", left: STEERING, later: STEERING, composer: STEERING, status: UNSENT, views },
  { source: "the card", steer: "retained", left: "", later: DRAFT, composer: DRAFT, status: null, views },
  { source: "the card", steer: "conflicted", left: "", later: "", composer: CARD, status: UNSENT, views },
  { source: "the card", steer: "conflicted", left: "", later: DRAFT, composer: ENDED, status: UNSENT, views },
  { source: "the card", steer: "retained", left: DRAFT, later: DRAFT, composer: DRAFT, status: null, views },
] as const))("gives $composer after $views changes of the view with a $steer steering input of $source, with $left in the "
  + "field at the change and $later after it", async ({ source, steer, left, later, composer, status, views }) => {
  let reply = () => {};
  const panel = await openPanel({ active: true, steer, steerHeld: new Promise<void>((resolve) => { reply = resolve; }) });
  try {
    if (source === "the card") await panel.send(CARD);
    else {
      await panel.type(STEERING);
      await act(async () => { panel.host.querySelector("form")!.requestSubmit(); });
    }
    await panel.settle();
    if (panel.field().value !== left) await panel.type(left);
    const answer = panel.holdAssistance();
    const shown: string[] = [];
    for (let at = 0; at < views; at += 1) {
      await panel.nextView();
      shown.push(panel.field().value);
    }
    if (later !== left) await panel.type(later);
    await answer();
    reply();
    await panel.settle();
    expect({ shown, composer: panel.field().value, status: panel.status(), reveals: panel.reveals() })
      .toEqual({ shown: Array<string>(views).fill(left), composer, status,
        // The panel opens at a send of the card, and for a text that comes from the earlier view.
        reveals: (source === "the card" ? 1 : 0) + (left === "" ? 0 : views) });
  } finally {
    await panel.close();
  }
});

it.each([["the card", ENDED], ["the composer", `${STEERING}\n${DRAFT}`]])(
  "keeps a steering input of %s one time through two changes of the view after its new Run did not start",
  async (source, composer) => {
    const saving = { canSubmit: false, waitsForSave: true };
    const panel = await openPanel({ active: true, steer: "conflicted", context: saving });
    try {
      if (source === "the card") {
        await panel.type(DRAFT);
        await panel.send(CARD, []);
      } else {
        await panel.type(STEERING);
        await act(async () => { panel.host.querySelector("form")!.requestSubmit(); });
        await panel.settle();
        await panel.type(DRAFT);
      }
      const waiting = panel.screen();
      // The save fails, so the message that waited for it goes back into the field.
      await panel.render({ waitsForSave: false });
      const shown = [panel.field().value];
      for (let at = 0; at < 2; at += 1) {
        await panel.nextView();
        shown.push(panel.field().value);
      }
      const back = { status: panel.status(), sent: panel.sent().length };
      await panel.reload();
      expect({ waiting: [waiting.composer, waiting.messages], shown, back, loaded: panel.field().value }).toEqual({
        waiting: [DRAFT, [source === "the card" ? CARD : STEERING]], shown: [composer, composer, composer],
        back: { status: UNSENT, sent: 1 }, loaded: source === "the card" ? CARD : STEERING });
    } finally {
      await panel.close();
    }
  });
