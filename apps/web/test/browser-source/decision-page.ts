// The page and the fake Server of the decision tests of issue 2562: one open Proposal of Chapter A, which has three
// paragraphs.
import { afterEach, beforeAll, expect } from "vitest";
import { userEvent } from "vitest/browser";

import type { AcceptProposalRequest, RejectProposalOperationsRequest, WithdrawProposalRequest }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { AUTHOR_EDITS, CHAPTER_C, P, PROPOSAL, RETURN_C, openWorkspace, seedRun, suggestBlockEdit, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { acceptanceAnswer, rejectionAnswer, withdrawalAnswer } from "./decision-answer-fixture.ts";
import { receiptOf } from "./decision-page-fake.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// A decision that a failed test held ends before the next test.
let releaseAll = () => {};
/** The hooks of a test file of these decisions. The file calls it one time at its top. */
export function useDecisionPage() {
  useArrivalWorkspace();
  beforeAll(async () => {
    const styles = Object.assign(document.createElement("link"),
      { rel: "stylesheet", href: "/src/writing-workspace.css" });
    const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
    document.head.append(styles);
    await loaded;
  });
  afterEach(() => { releaseAll(); });
}

export type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
export type Server = Workspace["server"];
export type Control = "accept" | "reject" | "withdraw";
export type Answer = (init?: RequestInit) => Response | Promise<Response>;
export type Inspect = typeof proposalFixture.proposal;
export const SCOPE = { owner_user_id: OWNER, project_id: PROJECT };
export const SESSION = { partition: { project_scope: SCOPE }, session: { base_snapshot: { chapter_id: CHAPTER } } };
export const SECOND = "018f0000-0000-7001-8000-0000000000b2";
export const THIRD = "018f0000-0000-7001-8000-0000000000b3";
export const PROPOSAL_READ = `GET ${P}/proposals/${PROPOSAL}`;
export const R2 = "018f0000-0000-7001-8000-000000256201";
export const decisionOf = (path: string) => `POST ${P}/proposals/${PROPOSAL}/${path}`;
export const ROUTES = { accept: decisionOf("acceptances"), reject: decisionOf("rejections"), withdraw: decisionOf("withdrawals") };
export const CONDITION = "018f0000-0000-7001-8000-000000256202";
export const RECOVERY = { condition_refs: [CONDITION], source_condition: { kind: "proposal_recovery_conflict",
  proposal_recovery_conflict_ref: CONDITION } };
export const FIRST_PART = { ...proposalFixture.proposal.operations[0]!, manuscript_block_id: BLOCK, candidate_text: "First new." };
export const OTHER_PART = { ...FIRST_PART, operation_id: "018f0000-0000-7001-8000-000000256203", manuscript_block_id: SECOND,
  candidate_text: "Second new." };
/** The part of the other Proposal of `suggestOther`. */
export const THIRD_PART = { ...OTHER_PART, operation_id: "018f0000-0000-7001-8000-000000259702", manuscript_block_id: THIRD,
  candidate_text: "Third new." };
export const ONE = { candidate_text: FIRST_PART.candidate_text, operations: [FIRST_PART] };
export const TWO = { ...ONE, operations: [FIRST_PART, OTHER_PART] };
export const element = <Item extends HTMLElement>(selector: string) => document.querySelector<Item>(selector);
export const click = async (selector: string) => {
  await expect.poll(() => element(`${selector}:not(:disabled)`)).not.toBeNull();
  await userEvent.click(element(selector)!);
};
export const keyOf = (init?: RequestInit) => new Headers(init?.headers).get("idempotency-key") ?? "";
export const lostAnswer = () => { throw new TypeError("Failed to fetch"); };

/**
 * The open Proposal of Chapter A, and its decisions as on the Server (crates/storyos-adapter-postgres/src:
 * accept_proposal.rs, reject_proposal_operations.rs, withdraw_proposal.rs): a decision settles only its Operations and
 * keeps the Proposal Revision, and the list has the Proposal while an Operation is pending. A repeat with the same
 * idempotency key gets the stored answer. On a later Chapter Head, a Rejection or a Withdrawal has a stored conflict
 * (`reject_proposal_operations.rs` and `withdraw_proposal.rs` of crates/storyos-core/src). An Acceptance has HTTP 409 there
 * at each send, and nothing is stored (`an_acceptance_that_expects_an_earlier_head_applies_nothing_at_each_use` of
 * crates/storyos-adapter-postgres/src/command_sequence_tests/acceptance_tests.rs), after its refusals of the Core.
 */
export function suggest(server: Server, fields: object) {
  suggestBlockEdit(server, fields);
  const read = server.routes.get(PROPOSAL_READ)!;
  const ended = new Map<string, "applied" | "rejected">();
  let closure = "open";
  // An edit of the text of a candidate gives the Proposal its next Revision.
  let edited: { revision: string; texts: Readonly<Record<string, string>> } | undefined;
  let revisions = 0;
  // The Undo of an Acceptance puts the Proposal on the Revision that it makes: `none` until the first read after it.
  let base: string | undefined | "none";
  // The text of each target in the base Revision, or null when that Revision does not have it.
  const baseText = (blocks = server.texts[CHAPTER]!.blocks) => (item: Omit<Inspect["operations"][number], "base_text">) => ({ ...item,
    base_text: blocks?.find((block) => block.manuscript_block_id === item.manuscript_block_id)?.text ?? null });
  let withBase = baseText();
  server.candidateEdit = async (id, primitives) => {
    const { revision_id: head, operations } = (await proposal()).proposal;
    const before = operations.find((item) => item.operation_id === id)!.candidate_text;
    const after = primitives.reduce((now, { from, to, text: put }) => now.slice(0, from) + put + now.slice(to), before);
    return { before, after, head, revise: () => {
      const prior = edited;
      edited = { revision: `018f0000-0000-7001-8000-0000002577${String(revisions += 1).padStart(2, "0")}`,
        texts: { ...edited?.texts, [id]: after } };
      list = server.lists[CHAPTER] = edited.revision;
      return { revision: edited.revision, back: () => {
        // A candidate that stays rejected has no card (`author_edit_proposal/compensation.rs`).
        if (ended.get(id) === "rejected") return "no_card";
        const { revision } = edited!;
        edited = { revision: `${revision.slice(0, -4)}8${revision.slice(-3)}`, texts: prior?.texts ?? {} };
        list = server.lists[CHAPTER] = edited.revision;
        return undefined;
      } };
    } };
  };
  let list = server.lists[CHAPTER]!;
  const proposal = async () => {
    const answer = await (await read(undefined) as Response).json() as { proposal: Inspect };
    const operations = answer.proposal.operations.map((read) => {
      const operation = { ...read, candidate_text: edited?.texts[read.operation_id] ?? read.candidate_text };
      const resolution = ended.get(operation.operation_id);
      return resolution === undefined ? operation : { ...operation, resolution, reservation_state: "resolved" };
    });
    if (base === "none") {
      base = server.texts[CHAPTER]!.revision;
      withBase = baseText();
    }
    const now = edited === undefined ? {} : { ...base === undefined ? {} : { base_authoritative_revision_id: base }, revision_id: edited.revision, candidate_text: operations[0]!.candidate_text,
      validation_receipt: { ...answer.proposal.validation_receipt, validation_receipt_id: receiptOf(edited.revision) } };
    return { ...answer, proposal: { ...answer.proposal, ...now, closure, operations: operations.map(withBase),
      operation_resolution: operations[0]!.resolution, reservation_state: operations[0]!.reservation_state } };
  };
  const derivedBlocks: string[] = [];
  server.candidateBlocks = async () => [...derivedBlocks, ...closure !== "open" ? [] : (await proposal()).proposal.operations
    .flatMap((item) => item.resolution === "pending" ? [item.manuscript_block_id] : [])];
  /** A new Proposal with the accepted Operations: the Proposal cannot open again (`undo_acceptance_link.rs`). */
  const derive = (operations: readonly Omit<Inspect["operations"][number], "base_text">[]) => {
    const suffix = String(server.derived.length + 1).padStart(2, "0");
    const [id, revision] = [`018f0000-0000-7001-8000-0000002578${suffix}`, `018f0000-0000-7001-8000-0000002579${suffix}`];
    server.derived.push([id, revision]);
    derivedBlocks.push(...operations.map((item) => item.manuscript_block_id));
    let on: string | undefined;
    let withOwnBase = withBase;
    server.routes.set(`GET ${P}/proposals/${id}`, async () => {
      const answer = await proposal();
      if (on === undefined) {
        on = server.texts[CHAPTER]!.revision;
        withOwnBase = baseText();
      }
      return jsonResponse({ ...answer, proposal: { ...answer.proposal, proposal_id: id, closure: "open", operations: operations.map(withOwnBase),
        revision_id: revision, base_authoritative_revision_id: on, candidate_text: operations[0]!.candidate_text,
        operation_resolution: "pending", reservation_state: "unresolved",
        validation_receipt: { ...answer.proposal.validation_receipt, validation_receipt_id: receiptOf(revision) } } });
    });
    return id;
  };
  const replies = new Map<string, object>();
  const command = (name: string, decided: (body: string, key: string) => Promise<object | Response>) => {
    server.routes.set(name, async (init) => {
      const key = keyOf(init);
      const stored = replies.get(key);
      // A stored answer has no state of the Editor Session (`command_sequence/authoritative_revision.rs`).
      if (stored !== undefined) return jsonResponse(stored);
      const reply = await decided(String(init?.body), key);
      if (reply instanceof Response) return reply;
      // The Project of the answer is on the Chapter that is current after the command, or on none.
      const open = Object.keys(server.texts).length === 0 ? { kind: "empty" }
        : { kind: "current_chapter", current_chapter_id: server.currentChapter() };
      const { editor_session_state: state, ...rest } = reply as { editor_session_state?: object; project: object };
      const first = { ...rest, project: { ...rest.project, open } };
      replies.set(key, first);
      return jsonResponse(state === undefined ? first : { ...first, editor_session_state: state });
    });
  };
  const onHead = (input: { expected_target_revisions: string[] }) =>
    input.expected_target_revisions[0] === server.texts[CHAPTER]?.revision;
  const settle = async (ids: readonly string[], resolution: "applied" | "rejected") => {
    for (const id of ids) ended.set(id, resolution);
    if ((await proposal()).proposal.operations.every((item) => item.resolution !== "pending")) {
      Reflect.deleteProperty(server.lists, CHAPTER);
    }
  };
  /** The head that each Undo of a Rejection copied, by the Revision of the copy. */
  const copies = new Map<string, string>();
  const reviseHead = () => {
    edited = { revision: `018f0000-0000-7001-8000-0000002577${String(revisions += 1).padStart(2, "0")}`,
      texts: edited?.texts ?? {} };
    list = server.lists[CHAPTER] = edited.revision;
  };
  server.routes.set(PROPOSAL_READ, async () => {
    if (server.refuse.has(PROPOSAL_READ)) throw new TypeError("Failed to fetch");
    return jsonResponse(await proposal());
  });
  command(ROUTES.reject, async (body, key) => {
    const input = (JSON.parse(body) as RejectProposalOperationsRequest).reject_proposal_operations_input;
    if (!onHead(input)) {
      return rejectionAnswer(body, key, SESSION, PROPOSAL, { kind: "conflicted", reason: "changed_head" });
    }
    await settle(input.selected_pending_operation_ids, "rejected");
    const answer = await rejectionAnswer(body, key, SESSION, PROPOSAL);
    if (!server.undoEdits) return answer;
    // The Undo opens the Operations again in a new Revision, or none (`reject_proposal_operations/compensation.rs`).
    const author_action_sequence = server.act("plain", () => {
      if (closure !== "open" || server.reserved) return "no_card";
      for (const id of input.selected_pending_operation_ids) ended.delete(id);
      const copied = list;
      reviseHead();
      copies.set(list, copied);
      return list;
    });
    return { ...answer, effect: { ...answer.effect, author_action_sequence } };
  });
  command(ROUTES.withdraw, async (body, key) => {
    const answer = await withdrawalAnswer(body, key, SESSION, { ...proposalFixture.proposal, proposal_id: PROPOSAL },
      "valid");
    if (!onHead((JSON.parse(body) as WithdrawProposalRequest).withdraw_proposal_input)) {
      return { ...answer, effect: { kind: "conflicted", reason: "changed_head" },
        receipt: { ...answer.receipt, result: "conflicted" } };
    }
    closure = "withdrawn";
    Reflect.deleteProperty(server.lists, CHAPTER);
    if (!server.undoEdits) return answer;
    const author_action_sequence = server.act("plain", () => { closure = "open"; server.lists[CHAPTER] = list; });
    return { ...answer, effect: { ...answer.effect, author_action_sequence } };
  });
  command(ROUTES.accept, async (body, key) => {
    const { selected_operation_ids: ids, editor_session_id: own, expected_authoritative_revision_id: expected }
      = (JSON.parse(body) as AcceptProposalRequest).accept_proposal_input;
    const selected = (await proposal()).proposal.operations.filter((item) => ids.includes(item.operation_id));
    if (selected.some((item) => item.resolution !== "pending")) {
      return acceptanceAnswer(body, key, SESSION, PROPOSAL, { kind: "refused", reason: "operation_not_pending" });
    }
    // The Server does not accept a candidate of a deleted Chapter (`accept_proposal_facts.rs`).
    if (server.texts[CHAPTER] === undefined) {
      return acceptanceAnswer(body, key, SESSION, PROPOSAL, { kind: "refused", reason: "missing_target" });
    }
    if (expected !== server.texts[CHAPTER]!.revision) {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "idempotency_binding_conflict",
        message: "The Acceptance binding conflicts." }, 409);
    }
    const [prior, head] = [server.texts[CHAPTER]!, list];
    await settle(ids, "applied");
    server.editElsewhere(CHAPTER);
    const { revision } = server.texts[CHAPTER]!;
    // Each line of a candidate with text is a paragraph (`split_accepted_candidate`), and a removal has none.
    const next = prior.blocks!.flatMap((block) => {
      const operation = selected.find((item) => item.manuscript_block_id === block.manuscript_block_id);
      return operation === undefined ? [block] : operation.operation_kind === "removal" ? []
        : (operation.candidate_text.match(/[^\n]+/g) ?? [""]).map((text, at) => at === 0 ? { ...block, text }
          : { manuscript_block_id: `018f0000-0000-7001-8000-00000025${7700 + at}`, text });
    });
    const text = next.map((block) => block.text).join("\n");
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks: next, body: text };
    const sequence = !server.undoEdits ? {} : { author_action_sequence: server.act("acceptance", () => {
      // It opens the Proposal again when only Undos of a Rejection came after the accepted Revision.
      let now: string | undefined = list;
      while (now !== undefined && now !== head) now = copies.get(now);
      if (now === undefined) return derive(selected);
      for (const id of ids) ended.delete(id);
      // The Undo opens the Proposal again in a new Revision (`proposal_placement.rs`).
      base = "none";
      reviseHead();
      return undefined;
    }, prior) };
    server.moveBase(own);
    // The answer has the state of the Editor Session on the new Revision (`accept_proposal.rs` of crates/storyos-server/src).
    const state = await server.stateOf(own);
    const { materialized_revision: applied, project_activity_position: position } = state.base_snapshot;
    return { ...await acceptanceAnswer(body, key, SESSION, PROPOSAL, { kind: "applied", ...sequence, project_activity_position: position,
      authoritative_commit_id: "018f0000-0000-7001-8000-000000256204", authoritative_revision: applied }),
    ...server.noSessionState ? {} : { editor_session_state: state } };
  });
}
/**
 * Another open Proposal of the Chapter for the third paragraph, whose candidate the author can edit: each edit gives that
 * Proposal its next Revision, as `suggest` does (`crates/storyos-adapter-postgres/src/author_edit_proposal/revision.rs`).
 * A Rejection and a Withdrawal of an earlier Revision are refused. `chapter` is its Chapter.
 */
export const P2 = "018f0000-0000-7001-8000-000000259701";
export const ROUTES_2 = { reject: `POST ${P}/proposals/${P2}/rejections`, withdraw: `POST ${P}/proposals/${P2}/withdrawals` };
export function suggestOther(server: Server, block = THIRD, chapter = CHAPTER) {
  const { operation_id: operation } = THIRD_PART;
  let [text, count] = [THIRD_PART.candidate_text, 0];
  const revision = () => `018f0000-0000-7001-8000-00000025978${count}`;
  const read = server.routes.get(PROPOSAL_READ)!;
  const listed: [string, string, string] = [P2, revision(), chapter];
  let closure = "open";
  const session = { ...SESSION, session: { base_snapshot: { chapter_id: chapter } } };
  const decided = (init: RequestInit | undefined, end: string, answered: (body: string, key: string, effect?: { kind: string; reason: string }) => Promise<object>) => {
    const body = String(init?.body);
    const [input] = Object.values(JSON.parse(body) as Record<string, { proposal_revision_id?: string }>)
      .filter((value) => value.proposal_revision_id !== undefined);
    const stale = input?.proposal_revision_id !== revision();
    if (!stale) {
      closure = end;
      server.derived.splice(server.derived.indexOf(listed), 1);
    }
    return answered(body, keyOf(init), stale ? { kind: "refused", reason: "stale_proposal_revision" } : undefined);
  };
  server.routes.set(ROUTES_2.reject, async (init) => jsonResponse(await decided(init, "resolved", (body, key, effect) =>
    rejectionAnswer(body, key, session, P2, effect))));
  server.routes.set(ROUTES_2.withdraw, async (init) => jsonResponse(await decided(init, "withdrawn", async (body, key, effect) => {
    const answer = await withdrawalAnswer(body, key, session, { ...proposalFixture.proposal, proposal_id: P2 }, "valid");
    return effect === undefined ? answer : { ...answer, effect, receipt: { ...answer.receipt, result: effect.kind } };
  })));
  server.derived.push(listed);
  server.routes.set(`GET ${P}/proposals/${P2}`, async () => {
    const answer = await (await read(undefined) as Response).json() as { proposal: Inspect };
    return jsonResponse({ ...answer, proposal: { ...answer.proposal, proposal_id: P2, chapter_id: chapter, closure, revision_id: revision(), candidate_text: text,
      operation_id: operation, manuscript_block_id: block,
      validation_receipt: { ...answer.proposal.validation_receipt, validation_receipt_id: receiptOf(revision()) },
      operations: [{ ...THIRD_PART, manuscript_block_id: block, base_text: block === THIRD ? "Third" : "Base", candidate_text: text }] } });
  });
  const own = server.candidateEdit!;
  server.candidateEdit = async (id, primitives) => {
    if (id !== operation) return own(id, primitives);
    const before = text;
    const after = primitives.reduce((now, { from, to, text: put }) => now.slice(0, from) + put + now.slice(to), before);
    return { before, after, head: revision(), revise: () => {
      [text, count] = [after, count + 1];
      listed[1] = revision();
      return { revision: revision(), back: () => {} };
    } };
  };
}
/** Puts `answer` in the place of the answer of a route. It gets the answer from before. */
export const reroute = (server: Server, name: string, answer: (before: Answer, init?: RequestInit) => Response | Promise<Response>) => {
  const before = server.routes.get(name) as Answer;
  server.routes.set(name, (init) => answer(before, init));
};
export async function open(fields: object, prepare: (server: Server) => void = () => {}) {
  const blocks = [[BLOCK, "Base"], [SECOND, "Second"], [THIRD, "Third"]].map(([id, text]) =>
    ({ manuscript_block_id: id!, text: text! }));
  const workspace = await openWorkspace((server) => {
    server.acceptEdits = true;
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: "Base\nSecond\nThird" };
    suggest(server, fields);
    prepare(server);
    releaseAll = () => { for (const name of Object.values(ROUTES)) if (server.isHeld(name)) server.release(name); };
  });
  await expect.poll(() => element("[data-proposal-reject], [data-proposal-withdraw]")).not.toBeNull();
  return workspace;
}
export const count = (names: readonly string[], name: string) => names.filter((item) => item === name).length;
export const sends = (workspace: Workspace, name: string) => count(workspace.server.requests, name);
/**
 * Sends a message with no reference, and gives the function of its answer: the Server has `text` as the new version of the
 * first candidate, and the page gets the event of the Run (issue 2641).
 */
export async function askNewVersion({ server }: Workspace) {
  Object.assign(server, { acceptRuns: true, admitRuns: true, runIds: ["018f0000-0000-7001-8000-000000264101"] });
  await userEvent.fill(element('[name="assistant-message"]')!, "Another version of the first one.");
  await click(".composer button.send-button");
  await expect.poll(() => server.watch.open).toBe(1);
  return async (text: string) => {
    const { operation_id, manuscript_block_id } = FIRST_PART;
    const { before, head } = await server.candidateEdit!(operation_id, []);
    const { revise } = await server.candidateEdit!(operation_id,
      [{ kind: "replace_selection", from: 0, to: before.length, text }] as unknown as Parameters<NonNullable<Server["candidateEdit"]>>[1]);
    server.leavesHead(head);
    const { revision } = revise();
    const decision = "018f0000-0000-7001-8000-000000264103";
    const locations = [{ ...RETURN_C, chapter_id: CHAPTER, manuscript_block_id, candidate_text: text,
      outcome: { ...RETURN_C.outcome, kind: "revised", operation_id, revision_id: revision, prior_revision_id: head },
      current: { revision_id: revision, generation: "1", validation: "valid", closure: "open", resolution: "pending",
        reservation_state: "unresolved" } }];
    server.run = { ...server.run!, status: "completed",
      results: [{ kind: "proposal", decision_id: decision, proposal_id: PROPOSAL, locations }],
      decision: { kind: "prose_change", decision_id: decision, selected: true, text: "A new version.", producer_input: "[]", locations,
        continuation: { kind: "absent" }, authoritative: false, opened_proposal: { kind: "present", proposal_id: PROPOSAL } } };
    server.watch.last.send(server.run);
  };
}
/** Clicks the control of a decision, and holds the answer of the Server. */
export async function decide(workspace: Workspace, control: Control) {
  workspace.server.holdAnswer(ROUTES[control]);
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => workspace.server.isHeld(ROUTES[control])).toBe(true);
}
/** Gives the held answer, and waits until the page has it. */
export async function answer(workspace: Workspace, control: Control) {
  const before = count(workspace.server.answered, ROUTES[control]);
  workspace.server.release(ROUTES[control]);
  await expect.poll(() => count(workspace.server.answered, ROUTES[control])).toBe(before + 1);
}
/** The sentences of the decisions below the editor. */
export const sentences = () => [...document.querySelectorAll("[data-proposal-decision]")].map((status) => status.textContent);
/** The Operations of the cards on the page. */
export const cards = () => [...document.querySelectorAll("[data-proposal-operation-id].block-proposal")]
  .map((card) => card.getAttribute("data-proposal-operation-id"));
/** The page after a decision: the editor takes input, with no 需要处理. */
export const READY = { editable: true, save: "saved" };
export const page = (workspace: Workspace) => ({ editable: workspace.shown().editable, save: workspace.saveState() });
/** Types at the end of a paragraph. The text shows it, and one Author Edit saves it. */
export async function takesInput(workspace: Workspace, block = 2) {
  await expect.poll(() => page(workspace)).toEqual(READY);
  const before = count(workspace.server.answered, AUTHOR_EDITS);
  await applyTrustedInput({ operation: "click_block_end", block });
  await userEvent.keyboard("w");
  await expect.poll(() => count(workspace.server.answered, AUTHOR_EDITS)).toBe(before + 1);
  await expect.poll(workspace.saveState).toBe("saved");
  expect(workspace.shown().body.split("\n")[block]).toMatch(/w$/);
}

/** The candidate comes from a Run whose result has a return to Chapter C. */
export const withReturn = (server: Server, chapterId = CHAPTER_C, locations: object[] = [RETURN_C]) => {
  seedRun(server, chapterId, locations);
  const run = "018f0000-0000-7001-8000-000000000472";
  for (const [key, value] of Object.entries({ ...sessionStorage })) {
    sessionStorage.setItem(key, String(value).replaceAll(server.run!.run_id, run));
  }
  server.run = { ...server.run!, run_id: run };
};
