import { act, createElement } from "react";
import { expect, it } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import challengeFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-project-command-challenge.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import steerFixture from "../../../../generated/golden-wire/storyos-public-release-1/steer-agent-run.json";
import { composerPortOf, keepCardText } from "../../src/composer-port.ts";
import { readRunControl, runControlKey } from "../../src/run-control-intent.ts";
import type { ChapterTextReference } from "../../src/selection-reference.ts";
import {
  addDraftReferences, clearDraftReferences, draftEntries, type DraftReference,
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
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const PREFIX = `/api/v1/projects/${PROJECT}`;
const CARD = "这段写短一点";
const DRAFT = "草稿还在";

function entry(start: number, end: number): Omit<DraftReference, "key"> {
  const reference: ChapterTextReference = { kind: "chapter_text", chapter_id: CHAPTER,
    base_authoritative_revision_id: REVISION, coordinate_profile: "storyos.editor.utf16-code-unit.v1",
    start: { manuscript_block_id: BLOCK, offset: start }, end: { manuscript_block_id: BLOCK, offset: end } };
  return { reference, label: { chapter: "第 1 章 渡口", part: { kind: "paragraphs", first: 1, last: 1 } }, moved: false };
}

type Options = {
  /** An AgentRun works in the Conversation of the panel. */
  active?: boolean;
  /** The steering reply waits for this promise. */
  steerHeld?: Promise<void>;
  steer?: "retained" | "refused" | "conflicted";
  create?: "admitted" | "refused";
  context?: Partial<AssistantContext>;
};

async function openPanel({ active = false, steer = "retained", create = "admitted", context = {},
  steerHeld }: Options = {}) {
  // The draft of an earlier test stays in the memory of the module.
  clearDraftReferences(scope, draftEntries(scope).map((item) => item.key));
  if (active) {
    seedProseRequest({ scope, message: "Help with this passage.", chapterId: CHAPTER,
      correlationId: "018f0000-0000-7001-8000-000000000c52", idempotencyKey: "018f0000-0000-7001-8000-000000000c53",
      snapshotId: "018f0000-0000-7001-8000-000000000c54", runId: RUN, conversationId: CONVERSATION });
  }
  let settled = false;
  const commands: { route: string; body: Record<string, unknown> }[] = [];
  const watch = runWatchFake();
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const request = `${init?.method ?? "GET"} ${path}`;
    if (request === `GET ${PREFIX}/assistance`) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (request === `GET ${PREFIX}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope });
    if (request === `POST ${PREFIX}/anti-forgery-challenges`) return jsonResponse(challengeFixture);
    if (request === `GET ${PREFIX}/manuscript/tree`) return jsonResponse({ ...treeFixture, project_scope: scope,
      snapshot: { ...treeFixture.snapshot, project_scope: scope } });
    const run = [RUN, NEXT_RUN].find((id) => request === `GET ${PREFIX}/agent-runs/${id}/research-sources`);
    if (run !== undefined) return jsonResponse({ ...sourcesFixture, project_scope: scope, run_id: run, snapshots: [],
      gaps: [], unknown_calls: [] });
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
      await steerHeld;
      // The answers of the Server (steer_agent_run.rs): a refusal before the admission, or a receipt of the outcome.
      if (steer === "refused") return jsonResponse({ code: "steering_reference_limit" }, 413);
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
  const render = async (change: Partial<AssistantContext> = {}) => {
    await act(async () => {
      panel.root.render(createElement(WritingAssistantPanel, { collapsed: false, onReveal: () => { reveals += 1; },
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
  const send = async (text: string, entries = [entry(0, 2)]) => {
    let started = false;
    await act(async () => { started = composerPortOf(scope)!.send(text, entries, new Set()); });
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
  return { host, panel, render, type, send, screen, sent, settle, field, reveals: () => reveals, watch,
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
