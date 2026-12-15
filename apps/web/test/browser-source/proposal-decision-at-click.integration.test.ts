import { act } from "react";
import { expect, it } from "vitest";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { digestApplyAuthorEdit } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { WAIT_MESSAGE } from "../../src/proposal-decision-status.tsx";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { rejectionAnswer, withdrawalAnswer } from "./decision-answer-fixture.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { SECOND_BLOCK, candidateFor, openTwoBlockWorkspace, page, renderTab, withActEnvironment, type Proposal }
  from "./proposal-display-harness.ts";
import { BLOCK, createAppliedAuthorEditResponse, createBrowserScenario, jsonResponse, withOpenProposalList }
  from "./scenario.ts";

// A reject and a withdrawal of a Proposal show at the click (ADR 0123, #2295): the candidate goes before the answer.

type Route = "rejections" | "withdrawals";
/** The end of one command: an effect of the Server, a fetch with no answer, or the 503 of the Server. */
type End = { kind: string; reason?: string } | "lost" | "503";
const REVISED = "018f0000-0000-7001-8000-000000229501";
const CONDITION = "018f0000-0000-7001-8000-000000229502";
const SECOND_OPERATION = "018f0000-0000-7001-8000-000000229503";

/** A Proposal that the author can withdraw: its condition is a recovery conflict. */
const REF: string = "proposal_recovery_conflict_ref";
const withdrawable = (proposal: Proposal) => ({ ...proposal, base_authoritative_revision_id: CONDITION,
  condition_refs: [CONDITION], source_condition: { kind: "proposal_recovery_conflict", [REF]: CONDITION } }) as Proposal;

/**
 * As the Server, for one Proposal. Each Command Challenge of a decision waits until `release`, and each Author Edit waits until
 * `releaseEdit` after `holdEdits`. A command of another Proposal Revision is refused as stale
 * (crates/storyos-core/src/reject_proposal_operations.rs:67, withdraw_proposal.rs). An Author Edit in the candidate
 * makes the next Proposal Revision with its text (`proposal_revised`).
 */
function fake(workspace: EditorReadyState, proposal: Proposal, ends: End[]) {
  const scenario = createBrowserScenario();
  const project = `/api/v1/projects/${workspace.partition.project_scope.project_id}`;
  const state: { proposal: Proposal; resolution?: "rejected" | "withdrawn" } = { proposal };
  const list = { proposals: [proposal] as Proposal[], completeness: "complete" as const };
  const requests: string[] = [];
  const challenges: (() => void)[] = [];
  const edits: (() => void)[] = [];
  const gates = { edits: false, challenge: [] as ("429" | "ok")[] };
  const read = () => state.resolution === "withdrawn" ? { ...state.proposal, closure: "withdrawn" }
    : state.resolution === "rejected" ? { ...state.proposal, operation_resolution: "rejected",
      reservation_state: "resolved", operations: state.proposal.operations.map((operation) =>
        ({ ...operation, resolution: "rejected", reservation_state: "resolved" })) } : state.proposal;
  const serve = withOpenProposalList(async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path === `${project}/proposals/${proposal.proposal_id}`) {
      return jsonResponse({ ...proposalFixture, project_scope: workspace.partition.project_scope, proposal: read() });
    }
    if (path.includes("/editor-sessions/")) {
      return jsonResponse({ ...scenario.session, schema_id: "storyos.query.editor-session.response.v2" });
    }
    if (path === `${project}/anti-forgery-challenges`) {
      const decision = String((JSON.parse(String(init?.body)) as { route_template?: string }).route_template)
        .includes("/proposals/");
      if (decision && gates.challenge.shift() === "429") {
        return new Response(JSON.stringify({ schema_id: "storyos.problem.v1", code: "challenge_rate_limited",
          message: "The command challenge rate limit is exceeded." }),
        { status: 429, headers: { "content-type": "application/json", "retry-after": "1" } });
      }
      if (decision) await new Promise<void>((resolve) => { challenges.push(resolve); });
      return jsonResponse({ nonce: "c".repeat(64), expires_at: new Date(Date.now() + 60_000).toISOString(),
        limit_profile_revision: "storyos.foundation.absolute.v1" });
    }
    if (path.endsWith("/manuscript/author-edits")) {
      if (gates.edits) await new Promise<void>((resolve) => { edits.push(resolve); });
      const request = JSON.parse(String(init?.body));
      const text = request.primitives?.find?.((item: { text?: string }) => item.text !== undefined)?.text as string
        | undefined;
      const revised = { ...state.proposal, revision_id: REVISED, candidate_text: text ?? state.proposal.candidate_text,
        operations: state.proposal.operations.map((operation) => ({ ...operation,
          candidate_text: text ?? operation.candidate_text })) };
      state.proposal = revised;
      list.proposals = [revised];
      const applied = createAppliedAuthorEditResponse({ request, receiptId: REVISED,
        commandDigest: await digestApplyAuthorEdit(request), idempotencyKey: new Headers(init?.headers).get("idempotency-key")! });
      const head = request.expected_authoritative_revision_id as string;
      return jsonResponse({ ...applied, effect: { kind: "proposal_revised", proposal_revision_id: REVISED,
        author_action_sequence: "1" }, receipt: { ...applied.receipt, result: "proposal_revised", prior_heads: [head],
        resulting_heads: [head], proposal_revision_ids: [REVISED], authoritative_revision_ids: [],
        authoritative_commit_ids: [], author_action_sequence: "1" } });
    }
    const route = (["rejections", "withdrawals"] as Route[]).find((name) =>
      path === `${project}/proposals/${proposal.proposal_id}/${name}`);
    if (route === undefined) throw new Error(`No request handler: ${path}`);
    const end = ends.shift();
    if (end === undefined) throw new Error(`No planned end: ${path}`);
    if (end === "lost") throw new TypeError("Failed to fetch");
    if (end === "503") {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "project_store_unavailable",
        message: "The Project store is unavailable." }, 503);
    }
    const body = String(init?.body);
    const key = new Headers(init?.headers).get("idempotency-key") ?? "";
    const given = JSON.parse(body) as { reject_proposal_operations_input?: { proposal_revision_id: string };
      withdraw_proposal_input?: { proposal_revision_id: string } };
    const revision = (given.reject_proposal_operations_input ?? given.withdraw_proposal_input)!.proposal_revision_id;
    const effect = revision === state.proposal.revision_id ? end
      : { kind: "refused", reason: "stale_proposal_revision" };
    if (effect.kind === "resolved") {
      state.resolution = route === "rejections" ? "rejected" : "withdrawn";
      list.proposals = [];
    }
    if (route === "rejections") {
      return jsonResponse(await rejectionAnswer(body, key, workspace, proposal.proposal_id,
        effect.kind === "resolved" ? undefined : effect));
    }
    const answer = await withdrawalAnswer(body, key, workspace, state.proposal, "valid");
    return jsonResponse(effect.kind === "resolved" ? answer : { ...answer, effect: { ...answer.effect, ...effect },
      receipt: { ...answer.receipt, result: effect.kind } });
  }, workspace, list);
  const fetchImpl: typeof fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    requests.push(`${init?.method ?? "GET"} ${path.replace(project, "")}`);
    return serve(input, init);
  };
  return { fetchImpl, requests, gates, held: () => challenges.length, heldEdits: () => edits.length,
    release: () => { challenges.splice(0).forEach((resolve) => resolve()); },
    releaseEdit: () => { edits.splice(0).forEach((resolve) => resolve()); } };
}

/** The display of `proposal`, with each page that it showed, and a click on a control of its card. */
async function shown(workspace: EditorReadyState, proposal: Proposal, server: ReturnType<typeof fake>,
  props: Parameters<typeof renderTab>[4] = {}) {
  const tab = await renderTab(workspace, [{ proposalId: proposal.proposal_id, runId: proposal.source.run_id,
    decisionId: proposal.source.decision_id }], server.fetchImpl, async () => {}, props);
  const pages: string[] = [];
  const observer = new MutationObserver(() => {
    const now = JSON.stringify(page(tab.host));
    if (pages.at(-1) !== now) pages.push(now);
  });
  observer.observe(tab.host, { subtree: true, childList: true, attributes: true, characterData: true });
  const card = () => tab.host.querySelector<HTMLElement>(`.block-proposal[data-proposal-id="${proposal.proposal_id}"]`);
  const click = async (control: "reject" | "withdraw" | "accept", operation = proposal.operations[0]!.operation_id) => {
    const button = tab.host.querySelector<HTMLButtonElement>(`.block-proposal[data-proposal-id="${
      proposal.proposal_id}"][data-proposal-operation-id="${operation}"] button[data-proposal-${control}]`);
    if (button === null) throw new Error(`No ${control} control: ${JSON.stringify(page(tab.host))}`);
    await act(async () => { button.click(); });
  };
  await expect.poll(() => card()?.querySelectorAll("button[data-proposal-reject], button[data-proposal-withdraw]")
    .length ?? 0).toBeGreaterThan(0);
  await expect.poll(() => card()?.querySelector("button:disabled")).toBeNull();
  return { tab, card, click, pages: () => pages.map((item) => JSON.parse(item) as ReturnType<typeof page>),
    async unmount() { observer.disconnect(); await tab.unmount(); } };
}

/** Waits until the page has read the Proposal after the last command of `route`. */
async function ended(server: ReturnType<typeof fake>, route: Route) {
  await expect.poll(() => {
    const sent = server.requests.flatMap((request, index) => request.endsWith(`/${route}`) ? [index] : []);
    return sent.length > 0 && server.requests.slice(sent.at(-1)! + 1).some((request) =>
      request.startsWith("GET /proposals/"));
  }).toBe(true);
}

const STALE = { kind: "refused", reason: "stale_proposal_revision" };

it("takes the candidate of a reject away at the click, also over the reads during the wait, and keeps it away after "
  + "the resolved answer", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const server = fake(test.workspace, proposal, [{ kind: "resolved" }]);
  let refreshKey = 0;
  await withActEnvironment(async () => {
    const view = await shown(test.workspace, proposal, server, { get refreshKey() { return refreshKey; } });
    try {
      await view.click("reject");
      await expect.poll(server.held).toBe(1);
      expect(page(view.tab.host)).toMatchObject({ cards: [], statuses: [] });
      // A list read answers during the wait with the Proposal that the click rejects. A new refresh key reads only the
      // Proposals that a report names (#2105), so no Proposal read starts.
      const from = server.requests.length;
      refreshKey = 1;
      await view.tab.rerender();
      await expect.poll(() => server.requests.slice(from).filter((request) => request.startsWith("GET")))
        .toEqual([`GET /chapters/${test.workspace.session.base_snapshot.chapter_id}/open-proposals`]);
      await expect.poll(() => page(view.tab.host)).toMatchObject({ cards: [], statuses: [] });
      server.release();
      await ended(server, "rejections");
      expect({ page: page(view.tab.host), failures: view.tab.failures })
        .toMatchObject({ page: { cards: [], statuses: [] }, failures: [] });
    } finally {
      // A held Challenge keeps the decision lock of the Proposal, which a later test of this file needs.
      await view.unmount(); server.release(); await test.close();
    }
  });
});

it("takes the candidates of a withdrawal away at the click, and keeps them away after the resolved answer", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = withdrawable(candidateFor(test.workspace));
  const server = fake(test.workspace, proposal, [{ kind: "resolved" }]);
  await withActEnvironment(async () => {
    const view = await shown(test.workspace, proposal, server);
    try {
      await view.click("withdraw");
      await expect.poll(server.held).toBe(1);
      expect(page(view.tab.host)).toMatchObject({ cards: [], statuses: [] });
      server.release();
      await ended(server, "withdrawals");
      expect({ page: page(view.tab.host), failures: view.tab.failures })
        .toMatchObject({ page: { cards: [], statuses: [] }, failures: [] });
    } finally {
      // A held Challenge keeps the decision lock of the Proposal, which a later test of this file needs.
      await view.unmount(); server.release(); await test.close();
    }
  });
});

const ID = proposalFixture.proposal.proposal_id;
/** The page of `main` at an end with no confirmed result: the card has only the retry control, and the status says it. */
const unconfirmed = (route: Route) => route === "rejections"
  ? { controls: [[ID, "重试拒绝"]], editable: "false",
    statuses: [[ID, "拒绝结果尚未确认。请重试同一操作。重试拒绝", ["重试拒绝"]]] }
  : { controls: [[ID, "× 拒绝"], [ID, "复制"]], statuses: [[ID, "撤回结果尚未确认。请重试同一操作。重试撤回", ["重试撤回"]]] };
const RECOVERY_CONFLICT = [[ID, "候选文字的恢复材料冲突，正文保持不变。", []]];

// Each end that is not resolved: the candidate shows again, and the page is the page of `main` at that end. The
// sentence of a Withdrawal end does not show for a Proposal with a pending Operation: the status of its condition shows.
it.each([
  { route: "rejections" as const, name: "conflicted", ends: [{ kind: "conflicted" }] as End[],
    after: { statuses: [[ID, "正文已变化，拒绝结果请检查。", []]] } },
  { route: "rejections" as const, name: "refused", ends: [{ kind: "refused", reason: "not_eligible" }] as End[],
    after: { statuses: [[ID, "此次拒绝未生效，请检查当前候选文字。", []]] } },
  { route: "rejections" as const, name: "a 503", ends: ["503"] as End[], after: unconfirmed("rejections") },
  { route: "rejections" as const, name: "no answer", ends: ["lost", "lost"] as End[], after: unconfirmed("rejections") },
  { route: "withdrawals" as const, name: "conflicted", ends: [{ kind: "conflicted" }] as End[],
    after: { statuses: RECOVERY_CONFLICT } },
  { route: "withdrawals" as const, name: "no effect", ends: [{ kind: "no_effect" }] as End[],
    after: { statuses: RECOVERY_CONFLICT } },
  { route: "withdrawals" as const, name: "refused", ends: [{ kind: "refused", reason: "not_eligible" }] as End[],
    after: { statuses: RECOVERY_CONFLICT } },
  { route: "withdrawals" as const, name: "a 503", ends: ["503"] as End[], after: unconfirmed("withdrawals") },
  { route: "withdrawals" as const, name: "no answer", ends: ["lost"] as End[], after: unconfirmed("withdrawals") },
])("shows the candidate of a $route again at the end $name, with the sentence of main", async ({ route, ends,
  after }) => {
  const test = await openJournalAppendTestWorkspace();
  const base = candidateFor(test.workspace);
  const proposal = route === "withdrawals" ? withdrawable(base) : base;
  const server = fake(test.workspace, proposal, [...ends]);
  await withActEnvironment(async () => {
    const view = await shown(test.workspace, proposal, server);
    try {
      const before = page(view.tab.host);
      await view.click(route === "rejections" ? "reject" : "withdraw");
      await expect.poll(server.held).toBe(1);
      expect(page(view.tab.host)).toMatchObject({ cards: [], statuses: [] });
      server.release();
      await expect.poll(() => ({ ends: ends.length - server.requests.filter((request) => request.endsWith(`/${route}`))
        .length, page: page(view.tab.host) })).toEqual({ ends: 0, page: { ...before, ...after } });
      expect(view.tab.failures).toEqual([]);
    } finally {
      // A held Challenge keeps the decision lock of the Proposal, which a later test of this file needs.
      await view.unmount(); server.release(); await test.close();
    }
  });
});

it("keeps the candidate away while the save before a reject makes a new Proposal Revision, and shows it with the "
  + "refusal of the stale Revision", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const server = fake(test.workspace, proposal, [{ kind: "resolved" }]);
  server.gates.edits = true;
  await withActEnvironment(async () => {
    const view = await shown(test.workspace, proposal, server);
    try {
      const text = () => view.card()!.querySelector(".block-proposal-text")!;
      view.tab.host.querySelector<HTMLElement>("[data-manuscript-editor]")!.focus();
      window.getSelection()!.setBaseAndExtent(text().firstChild!, proposal.candidate_text.length,
        text().firstChild!, proposal.candidate_text.length);
      document.dispatchEvent(new Event("selectionchange"));
      await applyTrustedInput({ operation: "insert_text", text: "!" });
      // The controller has the text, and the Server does not have it yet.
      await expect.poll(server.heldEdits).toBe(1);
      await view.click("reject");
      const atClick = view.pages().length;
      server.releaseEdit();
      await expect.poll(server.held).toBe(1);
      await expect.poll(() => server.requests.filter((request) => request === `GET /proposals/${proposal.proposal_id}`)
        .length).toBeGreaterThan(1);
      // Each page from the click to now: the candidate of each Revision is away, and the status tells nothing.
      const during = [...view.pages().slice(atClick), page(view.tab.host)].map(({ cards, statuses }) =>
        ({ cards, statuses }));
      expect(during).toEqual(during.map(() => ({ cards: [], statuses: [] })));
      server.release();
      await ended(server, "rejections");
      await expect.poll(() => page(view.tab.host).statuses.length).toBe(1);
      expect({ page: page(view.tab.host), text: text().textContent,
        revision: view.card()?.getAttribute("data-proposal-revision-id"), failures: view.tab.failures })
        .toEqual({ page: { cards: [ID], controls: [[ID, "✓ 接受"], [ID, "× 拒绝"]], editable: "true",
          statuses: [[ID, "此次拒绝未生效，请检查当前候选文字。", []]] }, text: `${proposal.candidate_text}!`, revision: REVISED,
        failures: [] });
    } finally { await view.unmount(); server.releaseEdit(); server.release(); await test.close(); }
  });
});

it("shows the candidate again with the refusal of a reject before its unsaved candidate text is saved", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const server = fake(test.workspace, proposal, []);
  // After the click, the save gives a projection with input that is not settled.
  let unsaved = false;
  let saved!: () => void;
  const save = new Promise<void>((resolve) => { saved = resolve; });
  await withActEnvironment(async () => {
    const view = await shown(test.workspace, proposal, server, (writing) => {
      let base: ReturnType<typeof writing.snapshot> | undefined;
      let given: ReturnType<typeof writing.snapshot> | undefined;
      return { writing: { ...writing,
        flush: () => unsaved ? save : writing.flush(),
        snapshot: () => {
          const now = writing.snapshot();
          if (!unsaved) return now;
          if (now !== base) {
            base = now;
            given = { ...now, projection: { ...now.projection, unsettled_intent_count: 1 } };
          }
          return given!;
        } } };
    });
    try {
      const before = page(view.tab.host);
      unsaved = true;
      await view.click("reject");
      expect(page(view.tab.host)).toMatchObject({ cards: [], statuses: [] });
      await act(async () => { saved(); });
      await expect.poll(() => page(view.tab.host).statuses.length).toBe(1);
      // The text is saved after the refusal, so the controls are available again.
      unsaved = false;
      await view.tab.rerender();
      await expect.poll(() => page(view.tab.host).editable).toBe("true");
      expect({ page: page(view.tab.host), requests: server.requests.filter((request) => request.startsWith("POST")),
        failures: view.tab.failures }).toEqual({ page: { ...before, statuses: [[ID, "请先保存候选文字。", []]] },
        requests: [], failures: [] });
    } finally { await view.unmount(); await test.close(); }
  });
});

it("keeps the other Operation of the Proposal and its status while the reject of one Operation waits", async () => {
  const test = await openTwoBlockWorkspace();
  const base = withdrawable(candidateFor(test.workspace));
  const [first] = base.operations;
  const proposal = { ...base, operations: [{ ...first!, manuscript_block_id: BLOCK },
    { ...first!, operation_id: SECOND_OPERATION, manuscript_block_id: SECOND_BLOCK, candidate_text: "Second, revised." }],
  } as Proposal;
  const server = fake(test.workspace, proposal, [{ kind: "resolved" }]);
  await withActEnvironment(async () => {
    const view = await shown(test.workspace, proposal, server);
    try {
      const operations = () => [...view.tab.host.querySelectorAll(".block-proposal[data-proposal-operation-id]")]
        .map((card) => card.getAttribute("data-proposal-operation-id"));
      await expect.poll(operations).toEqual([first!.operation_id, SECOND_OPERATION]);
      const before = page(view.tab.host);
      await view.click("reject");
      await expect.poll(server.held).toBe(1);
      // During a decision, a card shows no decision control, as on `main`.
      expect({ operations: operations(), controls: page(view.tab.host).controls, statuses: page(view.tab.host).statuses })
        .toEqual({ operations: [SECOND_OPERATION], controls: [[ID, "复制"]], statuses: before.statuses });
    } finally {
      await view.unmount(); server.release(); await test.close();
    }
  });
});

it("shows only the sentence of the wait while the candidate of a reject is away and its Challenge waits after a 429",
  async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = withdrawable(candidateFor(test.workspace));
  const server = fake(test.workspace, proposal, [{ kind: "resolved" }]);
  server.gates.challenge.push("429");
  await withActEnvironment(async () => {
    const view = await shown(test.workspace, proposal, server);
    try {
      await view.click("reject");
      await expect.poll(() => page(view.tab.host)).toMatchObject({ cards: [], statuses: [[ID, WAIT_MESSAGE, []]] });
      await expect.poll(server.held, { timeout: 5_000 }).toBe(1);
      server.release();
      await ended(server, "rejections");
      expect(page(view.tab.host)).toMatchObject({ cards: [], statuses: [] });
    } finally {
      await view.unmount(); server.release(); await test.close();
    }
  });
});

// The requests of a click do not change (ADR 0123 rule 3). This test passes also with the product code of `main`.
it.each(["rejections", "withdrawals"] as const)("sends the requests of main for a resolved %s", async (route) => {
  const test = await openJournalAppendTestWorkspace();
  const base = candidateFor(test.workspace);
  const proposal = route === "withdrawals" ? withdrawable(base) : base;
  const server = fake(test.workspace, proposal, [{ kind: "resolved" }]);
  await withActEnvironment(async () => {
    const view = await shown(test.workspace, proposal, server);
    try {
      const from = server.requests.length;
      await view.click(route === "rejections" ? "reject" : "withdraw");
      await expect.poll(server.held).toBe(1);
      server.release();
      await ended(server, route);
      await expect.poll(() => server.requests.slice(from)).toEqual(["POST /anti-forgery-challenges",
        `POST /proposals/${proposal.proposal_id}/${route}`,
        `GET /chapters/${test.workspace.session.base_snapshot.chapter_id}/open-proposals`,
        `GET /proposals/${proposal.proposal_id}`]);
    } finally {
      await view.unmount(); server.release(); await test.close();
    }
  });
});
