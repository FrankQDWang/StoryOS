import { act } from "react";
import { expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import type { SuggestionReadPart } from "../../src/block-proposal-display.tsx";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { applyImeComposition, applyTrustedInput, updateClipboardPermission }
  from "../support/browser-command-client.ts";
import { COMMANDS, accepted, rejected, server, withdrawn, type Planned, type Route } from "./decision-page-fake.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { SECOND_BLOCK, candidateFor, openBlocksWorkspace, page, renderTab, stored, withActEnvironment,
  unsaved, type Proposal } from "./proposal-display-harness.ts";
import { jsonResponse } from "./scenario.ts";

// #2190: the status line of a Proposal shows the sentence of a refused decision click and of a failed copy. The
// tests use the inputs that reach each place in the display. A real click on the page does not reach the three
// `候选文字已变化` places and the two `请先完成当前输入。` places: the pull request body gives the reasons.

const CHANGED = "候选文字已变化。请检查当前版本。";
const INPUT = "请先完成当前输入。";
const SAVE = "请先保存候选文字。";
const COPY_FAILED = "候选文字暂不能复制。请检查当前版本。";
const COPIED = "已复制候选文字。";
const RECOVERY = "候选文字的恢复材料冲突，正文保持不变。";
const CONDITION = "018f0000-0000-7001-8000-000000219001";
const REF: string = "proposal_recovery_conflict_ref";

/** A Proposal with the condition `proposal_recovery_conflict`: its card has Reject, Withdraw, and copy. */
const recoveryConflict = (workspace: EditorReadyState) => ({ ...candidateFor(workspace), validation: "conflicted",
  condition_refs: [CONDITION], source_condition: { kind: "proposal_recovery_conflict", [REF]: CONDITION } }) as Proposal;

/** A second Proposal with a recovery conflict, at the second Block of a Chapter with two Blocks. */
function secondRecoveryConflict(workspace: EditorReadyState): Proposal {
  const proposal = recoveryConflict(workspace);
  return { ...proposal, proposal_id: "018f0000-0000-7001-8000-000000219002",
    revision_id: "018f0000-0000-7001-8000-000000219003", manuscript_block_id: SECOND_BLOCK,
    source: { ...proposal.source, decision_id: "018f0000-0000-7001-8000-000000219004" },
    operations: proposal.operations.map((operation) => ({ ...operation,
      operation_id: "018f0000-0000-7001-8000-000000219005", manuscript_block_id: SECOND_BLOCK })) };
}

/** The problem of a Server whose Project store is unavailable (`project_reader` of `storyos-server`). */
const unavailable = () => jsonResponse({ schema_id: "storyos.problem.v1", code: "project_store_unavailable",
  message: "The Project store is unavailable." }, 503);

const AUTHOR_EDITS_TEMPLATE = "/api/v1/projects/{project_id}/manuscript/author-edits";

/**
 * The fake of `decision-page-fake.ts` for the decisions and the Proposal reads, with a few answers in its place. Each
 * answer matches the method and the full path. Each other request goes to the fake, which puts a request that it
 * does not serve in `unexpected`.
 * - The Author Edits of the editor and their Command Challenges go to `authorEdits`. As `control.edits` gives at each
 *   request, they wait with no answer, get the 503 of `unavailable`, or wait until `release` and then get that 503.
 * - `failList` gives that 503 to the next read of the open list.
 * - `read` gives that 503 to the next read of its Proposal, at once or (`hold`) after `release`.
 * - `hold` keeps each Command Challenge request and each command of a decision route until `release`.
 * Each read of the open list or of a Proposal that ends, and each report of the display of the end of its reads
 * (`onSuggestionReads`), gets the next number of `order`. `settled` uses them.
 */
/** The route template of a Command Challenge request, or `undefined` when its body is not a JSON object with one. */
async function routeTemplate(request: Request) {
  try {
    const body: unknown = JSON.parse(await request.clone().text());
    return typeof body === "object" && body !== null && "route_template" in body ? body.route_template : undefined;
  } catch {
    return undefined;
  }
}

function transportFor(workspace: EditorReadyState, proposal: Proposal, plans: Planned[], others: Proposal[] = [],
  edits: "wait" | "503" | "hold" = "wait") {
  const fake = server(workspace, proposal, plans, others);
  const serve = fake.fetchImpl;
  const project = `/api/v1/projects/${workspace.partition.project_scope.project_id}`;
  const listPath = `${project}/chapters/${workspace.session.base_snapshot.chapter_id}/open-proposals`;
  const authorEdits: string[] = [];
  const control = { edits, failList: false, read: undefined as { proposalId: string; hold: boolean } | undefined,
    hold: undefined as Route | undefined, held: [] as (() => void)[] };
  const order = { next: 0, inFlight: 0, ended: { list: 0, proposals: 0 }, reported: { list: 0, proposals: 0 } };
  const held = () => new Promise<void>((resolve) => { control.held.push(resolve); });
  const answer = async (request: Request, input: RequestInfo | URL, init: RequestInit | undefined) => {
    const { pathname } = new URL(request.url);
    const name = `${request.method} ${pathname}`;
    const challenge = request.method === "POST" && pathname === `${project}/anti-forgery-challenges`;
    const template = challenge ? await routeTemplate(request) : undefined;
    if ((request.method === "POST" && pathname === `${project}/manuscript/author-edits`)
      || template === AUTHOR_EDITS_TEMPLATE) {
      authorEdits.push(challenge ? "challenge" : "command");
      if (control.edits === "wait") return new Promise<Response>(() => {});
      if (control.edits === "hold") await held();
      return unavailable();
    }
    if (request.method === "GET" && pathname === listPath && control.failList) {
      control.failList = false;
      fake.requests.push(name);
      return unavailable();
    }
    const read = control.read;
    if (read !== undefined && request.method === "GET" && pathname === `${project}/proposals/${read.proposalId}`) {
      control.read = undefined;
      fake.requests.push(name);
      if (read.hold) await held();
      return unavailable();
    }
    if (control.hold !== undefined && (template === COMMANDS[control.hold].template
      || (request.method === "POST" && pathname === `${project}/proposals/${proposal.proposal_id}/${control.hold}`))) {
      await held();
    }
    return serve(input, init);
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    const part = request.method !== "GET" ? undefined : pathname === listPath ? "list"
      : pathname.startsWith(`${project}/proposals/`) ? "proposals" : undefined;
    if (part !== undefined) order.inFlight += 1;
    try {
      return await answer(request, input, init);
    } finally {
      if (part !== undefined) {
        order.inFlight -= 1;
        order.next += 1;
        order.ended[part] = order.next;
      }
    }
  };
  const report = (part: SuggestionReadPart) => {
    order.next += 1;
    order.reported[part] = order.next;
  };
  return { ...fake, fetchImpl, authorEdits, control, order, report,
    release: () => { for (const resolve of control.held.splice(0)) resolve(); } };
}

type Transport = ReturnType<typeof transportFor>;
type Tab = Awaited<ReturnType<typeof renderTab>>;

const REJECTION_REFUSED = "此次拒绝未生效，请检查当前候选文字。";
/** The text of the status line of `proposal`, or `null` with no status line. */
const statusText = (host: HTMLElement, proposal: Proposal) =>
  host.querySelector(`[data-proposal-decision="${proposal.proposal_id}"]`)?.textContent ?? null;
/** Waits until the card or the status line of `proposal` shows the control `label`, and gives it. */
const controlOf = (host: HTMLElement, proposal: Proposal, label: string, place: "card" | "status" = "card") =>
  vi.waitFor(() => {
    const selector = place === "card" ? `.block-proposal[data-proposal-id="${proposal.proposal_id}"] button`
      : `[data-proposal-decision="${proposal.proposal_id}"] button`;
    const button = [...host.querySelectorAll<HTMLButtonElement>(selector)].find((item) => item.textContent === label);
    if (button === undefined) throw new Error(`No control ${label}: ${JSON.stringify(page(host))}`);
    return button;
  });
/** A click of a script: it has no pointer events, so an open IME composition stays open. */
const scriptClick = (button: HTMLButtonElement) => act(async () => { button.click(); });

/**
 * Gives the editor when it accepts input. A card can show the copy control before the Journal check of the display
 * ends, and the editor accepts no input until then.
 */
async function inputEditor(host: HTMLElement) {
  const surface = host.querySelector<HTMLElement>("[data-manuscript-editor]")!;
  await expect.poll(() => surface.getAttribute("contenteditable")).toBe("true");
  return surface;
}

/**
 * Starts an IME composition at the end of the candidate text of `proposal`, or at the end of the last paragraph of
 * the Chapter, which has no candidate: a paragraph with an open candidate takes no input (ADR 0125).
 */
async function compose(host: HTMLElement, proposal?: Proposal) {
  const surface = await inputEditor(host);
  const text = proposal === undefined ? surface.querySelector(":scope > p:last-of-type")!
    : host.querySelector(`.block-proposal[data-proposal-id="${proposal.proposal_id}"] .block-proposal-text`)!;
  const node = text.firstChild!;
  const end = () => {
    window.getSelection()!.setBaseAndExtent(node, node.textContent!.length, node, node.textContent!.length);
    document.dispatchEvent(new Event("selectionchange"));
  };
  surface.focus();
  // The composition offsets count the rendered text of the editor, which the selection text gives.
  window.getSelection()!.setBaseAndExtent(surface, 0, node, node.textContent!.length);
  const offset = window.getSelection()!.toString().length;
  end();
  await applyImeComposition({ text: "zhong", replacementStart: offset, replacementEnd: offset,
    selectionStart: 5, selectionEnd: 5 });
  await expect.poll(() => surface.textContent?.includes("zhong")).toBe(true);
}

/** Types one character at the end of the last paragraph of the Chapter, which has no candidate. */
async function typeInParagraph(host: HTMLElement) {
  const surface = await inputEditor(host);
  const node = surface.querySelector(":scope > p:last-of-type")!.firstChild!;
  surface.focus();
  window.getSelection()!.setBaseAndExtent(node, node.textContent!.length, node, node.textContent!.length);
  document.dispatchEvent(new Event("selectionchange"));
  const before = surface.textContent?.length ?? 0;
  await applyTrustedInput({ operation: "insert_text", text: "x" });
  await expect.poll(() => surface.textContent?.length).toBe(before + 1);
}

/**
 * The mounted display of `proposals`. `calls` gets each call of `onAccepted` and `onDecisionEnd`. `props` are more
 * props of the display, or a function that gives them from the writing controller.
 */
async function display(workspace: EditorReadyState, proposals: Proposal[], transport: Transport,
  check: (tab: Tab, calls: string[]) => Promise<void>,
  props: Parameters<typeof renderTab>[4] = {}) {
  const calls: string[] = [];
  await withActEnvironment(async () => {
    const more = typeof props === "function" ? props : () => props;
    const tab = await renderTab(workspace, proposals.map((item) => ({ proposalId: item.proposal_id,
      runId: item.source.run_id, decisionId: item.source.decision_id })), transport.fetchImpl,
    async (settled) => { calls.push(`onAccepted ${settled}`); },
    (writing) => Object.defineProperties({ onDecisionEnd: () => { calls.push("onDecisionEnd"); },
      onSuggestionReads: (part: SuggestionReadPart) => { transport.report(part); } },
    Object.getOwnPropertyDescriptors(more(writing))));
    try {
      await expect.poll(() => page(tab.host).controls.length).toBeGreaterThan(0);
      await check(tab, calls);
    } finally {
      await tab.unmount();
    }
  });
}

/**
 * `safeToProject` as the page gives it (stage1-view.tsx:1278-1282): a Proposal shows only while the text of the
 * editor is saved. A getter, so each render of the display reads the save state of that render.
 */
const projectedWhenSaved = (writing: Parameters<Extract<Parameters<typeof renderTab>[4], Function>>[0]) => ({
  get safeToProject() { return writing.snapshot().projection.save_state === "saved"; } });

const LIST = (workspace: EditorReadyState) => `GET /api/v1/projects/${workspace.partition.project_scope.project_id}`
  + `/chapters/${workspace.session.base_snapshot.chapter_id}/open-proposals`;
const READ = (workspace: EditorReadyState, proposal: Proposal) =>
  `GET /api/v1/projects/${workspace.partition.project_scope.project_id}/proposals/${proposal.proposal_id}`;

/**
 * Waits until no read of the open list or of a Proposal is in flight, and the display reported the end of its reads
 * after the last read of each kind ended. A read of the copy has no report: a test of a copy waits for its status.
 */
async function settled(transport: Transport) {
  const { order } = transport;
  await expect.poll(() => order.inFlight === 0 && order.reported.list > order.ended.list
    && order.reported.proposals > order.ended.proposals).toBe(true);
  await act(async () => {});
}

/** What one refused click leaves: everything but the page is as on `2e916820`. */
async function after(workspace: EditorReadyState, transport: Transport, tab: Tab, calls: string[], from: number) {
  return { requests: transport.requests.slice(from), challenges: transport.challengeKeys.length,
    commands: transport.commands.length, calls, stored: await stored(workspace), unexpected: transport.unexpected,
    failures: tab.failures.length };
}

// Table 1, rows 1 and 2, and the read of table 3: a click during an IME composition in the candidate text does not
// agree with the displayed text (block-proposal-display.tsx:587, :785). The display then reads the open list and the
// Proposal again (:579, :774), and the sentence stays after that read.
it.each([
  { name: "Acceptance", label: "接受" },
  { name: "Rejection", label: "拒绝" },
])("$name: a click whose text does not agree with the candidate shows the changed sentence on the status line, "
  + "also after the read again, with the requests and calls of 2e916820", async ({ label }) => {
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  const proposal = candidateFor(workspace);
  const transport = transportFor(workspace, proposal, []);
  try {
    await display(workspace, [proposal], transport, async (tab, calls) => {
      const before = page(tab.host);
      await compose(tab.host, proposal);
      const from = transport.requests.length;
      await scriptClick(await controlOf(tab.host, proposal, label));
      await settled(transport);
      expect({ status: statusText(tab.host, proposal), controls: page(tab.host).controls,
        editable: page(tab.host).editable, ...await after(workspace, transport, tab, calls, from) })
        .toEqual({ status: CHANGED, controls: before.controls, editable: "true",
          requests: [LIST(workspace), READ(workspace, proposal)], challenges: 0, commands: 0, calls: [], stored: [],
          unexpected: [], failures: 0 });
      expect(transport.authorEdits).toEqual([]);
    });
  } finally {
    await test.close();
  }
});

// Table 1, row 3: the Withdrawal has no text check. During a composition the text of the editor is not saved, so the
// page projects no Proposal (stage1-view.tsx:1278-1282, block-proposal-display.tsx:486-488) while the card stays, and
// the click is not eligible (withdraw-block-proposal.ts:279-280).
it("Withdrawal: a click on a card that the page no longer projects shows the condition and then the changed sentence",
  async () => {
    const test = await openBlocksWorkspace();
    const { workspace } = test;
    const proposal = recoveryConflict(workspace);
    const transport = transportFor(workspace, proposal, []);
    try {
      await display(workspace, [proposal], transport, async (tab, calls) => {
        expect(statusText(tab.host, proposal)).toBe(RECOVERY);
        await compose(tab.host);
        const from = transport.requests.length;
        await scriptClick(await controlOf(tab.host, proposal, "撤回"));
        await settled(transport);
        expect({ status: statusText(tab.host, proposal), ...await after(workspace, transport, tab, calls, from) })
          .toEqual({ status: `${RECOVERY}${CHANGED}`, requests: [LIST(workspace), READ(workspace, proposal)],
            challenges: 0, commands: 0, calls: [], stored: [], unexpected: [], failures: 0 });
      }, projectedWhenSaved);
    } finally {
      await test.close();
    }
  });

// Table 1, rows 4 and 5: the display projects the Proposal during the composition (`safeToProject: true`), so the
// click passes the check of the card and stops at the input that is not complete (block-proposal-display.tsx:594-597,
// :792-795).
it.each([
  { name: "Acceptance", label: "接受" },
  { name: "Rejection", label: "拒绝" },
])("$name: a click during an IME composition shows the sentence of the input that is not complete, with the "
  + "requests and calls of 2e916820", async ({ label }) => {
  const test = await openBlocksWorkspace();
  const { workspace } = test;
  const proposal = candidateFor(workspace);
  const transport = transportFor(workspace, proposal, []);
  try {
    await display(workspace, [proposal], transport, async (tab, calls) => {
      await compose(tab.host);
      const from = transport.requests.length;
      await scriptClick(await controlOf(tab.host, proposal, label));
      await expect.poll(() => calls).toContain("onDecisionEnd");
      await settled(transport);
      expect({ status: statusText(tab.host, proposal), ...await after(workspace, transport, tab, calls, from) })
        .toEqual({ status: INPUT, requests: [LIST(workspace), READ(workspace, proposal), LIST(workspace)],
          challenges: 0, commands: 0,
          calls: ["onAccepted false", "onDecisionEnd"], stored: [], unexpected: [], failures: 0 });
    });
  } finally {
    await test.close();
  }
});

// Table 1, rows 6 and 7: the flush of the click sends the typed text, and its Author Edit gets a 503
// (block-proposal-display.tsx:598-604, :796-801).
it.each([
  { name: "Acceptance", label: "接受" },
  { name: "Rejection", label: "拒绝" },
])("$name: a click whose flush does not save the text shows the sentence of the unsaved text, with the requests and "
  + "calls of 2e916820", async ({ label }) => {
  const test = await openBlocksWorkspace();
  const { workspace } = test;
  const proposal = candidateFor(workspace);
  const transport = transportFor(workspace, proposal, [], [], "503");
  try {
    await display(workspace, [proposal], transport, async (tab, calls) => {
      await typeInParagraph(tab.host);
      const from = transport.requests.length;
      await userEvent.click(await controlOf(tab.host, proposal, label));
      await expect.poll(() => calls).toContain("onDecisionEnd");
      await settled(transport);
      expect({ status: statusText(tab.host, proposal), authorEdits: transport.authorEdits,
        ...await after(workspace, transport, tab, calls, from) })
        .toEqual({ status: SAVE, authorEdits: ["challenge"], requests: [LIST(workspace), READ(workspace, proposal)],
          challenges: 0, commands: 0, calls: ["onAccepted false", "onDecisionEnd"], stored: [], unexpected: [],
          failures: 1 });
    });
  } finally {
    await test.close();
  }
});

// Table 1, row 8: the read of the copy fails (block-proposal-display.tsx:914-931).
it("copy: a copy whose read fails shows the condition and then the sentence of the failed copy", async () => {
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  const proposal = recoveryConflict(workspace);
  const transport = transportFor(workspace, proposal, []);
  try {
    await display(workspace, [proposal], transport, async (tab, calls) => {
      transport.control.read = { proposalId: proposal.proposal_id, hold: false };
      const from = transport.requests.length;
      await userEvent.click(await controlOf(tab.host, proposal, "复制"));
      await expect.poll(() => statusText(tab.host, proposal)).not.toBe(RECOVERY);
      expect({ status: statusText(tab.host, proposal), ...await after(workspace, transport, tab, calls, from) })
        .toEqual({ status: `${RECOVERY}${COPY_FAILED}`, requests: [READ(workspace, proposal)], challenges: 0,
          commands: 0, calls: [],
          stored: [], unexpected: [], failures: 0 });
    });
  } finally {
    await test.close();
  }
});

// Rule 3: a value of `decisionMessages` that is not one of the four sentences does not show in the branch of the
// condition (proposal-decision-status.tsx:73-75). A conflicted Acceptance keeps its Operation pending. Since #2296
// (ADR 0123 rule 4), its sentence shows as the sentence of a refused click, after the candidate comes back.
it("a settled sentence of a Proposal whose Operation stays open shows only as the sentence of a refused click",
  async () => {
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  const proposal = candidateFor(workspace);
  const transport = transportFor(workspace, proposal, [accepted({ kind: "conflicted" })]);
  try {
    await display(workspace, [proposal], transport, async (tab, calls) => {
      await scriptClick(await controlOf(tab.host, proposal, "接受"));
      await expect.poll(() => calls).toContain("onDecisionEnd");
      await settled(transport);
      expect({ status: statusText(tab.host, proposal), commands: transport.commands.length,
        unexpected: transport.unexpected }).toEqual({ status: "正文已变化，候选文字尚未接受。", commands: 1,
        unexpected: [] });
    });
  } finally {
    await test.close();
  }
});

// Table 3: a click that the page does not refuse removes the sentence at the click, before its command goes out. The
// click also takes the candidate and its status away (ADR 0123). The refused Rejection shows the Proposal again, with
// the sentence of the refusal and no sentence of the copy.
it("a later Rejection click that the page does not refuse removes the sentence of the failed copy", async () => {
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  const proposal = recoveryConflict(workspace);
  const transport = transportFor(workspace, proposal, [rejected({ kind: "refused", reason: "not_eligible" })]);
  try {
    await display(workspace, [proposal], transport, async (tab, calls) => {
      transport.control.read = { proposalId: proposal.proposal_id, hold: false };
      await userEvent.click(await controlOf(tab.host, proposal, "复制"));
      await expect.poll(() => statusText(tab.host, proposal)).toBe(`${RECOVERY}${COPY_FAILED}`);
      transport.control.hold = "rejections";
      await scriptClick(await controlOf(tab.host, proposal, "拒绝"));
      await expect.poll(() => transport.control.held.length).toBe(1);
      const during = statusText(tab.host, proposal);
      transport.control.hold = undefined;
      transport.release();
      await expect.poll(() => calls).toContain("onDecisionEnd");
      await settled(transport);
      // The sentence of the refusal can show in a render after the last read (issue 2313).
      await expect.poll(() => ({ during, after: statusText(tab.host, proposal), commands: transport.commands.length,
        unexpected: transport.unexpected })).toEqual({ during: null, after: REJECTION_REFUSED, commands: 1,
        unexpected: [] });
    });
  } finally {
    await test.close();
  }
});

// Table 3: a copy that succeeds is a click that the page does not refuse. The sentence of the copy that succeeds
// shows as on 2e916820 (proposal-decision-status.tsx:90-91).
it("a copy that succeeds removes the sentence of the failed copy and shows the copy sentence after the condition",
  async () => {
    await updateClipboardPermission({ action: "grant" });
    const test = await openJournalAppendTestWorkspace();
    const { workspace } = test;
    const proposal = recoveryConflict(workspace);
    const transport = transportFor(workspace, proposal, []);
    try {
      await display(workspace, [proposal], transport, async (tab) => {
        transport.control.read = { proposalId: proposal.proposal_id, hold: false };
        await userEvent.click(await controlOf(tab.host, proposal, "复制"));
        await expect.poll(() => statusText(tab.host, proposal)).toBe(`${RECOVERY}${COPY_FAILED}`);
        await userEvent.click(await controlOf(tab.host, proposal, "复制"));
        await expect.poll(() => statusText(tab.host, proposal)).toBe(`${RECOVERY}${COPIED}`);
        expect(transport.unexpected).toEqual([]);
      });
    } finally {
      await test.close();
    }
  });

// Table 3: a click that the page refuses puts its own sentence in the place of the earlier one.
it("a refused Withdrawal click after a failed copy shows its own sentence in the place of the copy sentence",
  async () => {
    const test = await openBlocksWorkspace();
    const { workspace } = test;
    const proposal = recoveryConflict(workspace);
    const transport = transportFor(workspace, proposal, []);
    try {
      await display(workspace, [proposal], transport, async (tab) => {
        transport.control.read = { proposalId: proposal.proposal_id, hold: false };
        await userEvent.click(await controlOf(tab.host, proposal, "复制"));
        await expect.poll(() => statusText(tab.host, proposal)).toBe(`${RECOVERY}${COPY_FAILED}`);
        await compose(tab.host);
        await scriptClick(await controlOf(tab.host, proposal, "撤回"));
        await expect.poll(() => statusText(tab.host, proposal)).toBe(`${RECOVERY}${CHANGED}`);
        expect({ commands: transport.commands.length, unexpected: transport.unexpected })
          .toEqual({ commands: 0, unexpected: [] });
      }, projectedWhenSaved);
    } finally {
      await test.close();
    }
  });

/**
 * A Chapter with two Blocks: a Proposal to accept or reject at the first Block, and a second Proposal with a recovery
 * conflict at the second Block whose copy failed. `check` gets the display after the failed copy.
 */
async function twoProposals(plans: Planned[], check: (tab: Tab, transport: Transport, first: Proposal,
  second: Proposal, calls: string[]) => Promise<void>) {
  const test = await openBlocksWorkspace();
  const { workspace } = test;
  const first = candidateFor(workspace);
  const second = secondRecoveryConflict(workspace);
  const transport = transportFor(workspace, first, plans, [second]);
  try {
    await display(workspace, [first, second], transport, async (tab, calls) => {
      transport.control.read = { proposalId: second.proposal_id, hold: false };
      await userEvent.click(await controlOf(tab.host, second, "复制"));
      await expect.poll(() => statusText(tab.host, second)).toBe(`${RECOVERY}${COPY_FAILED}`);
      await check(tab, transport, first, second, calls);
    });
  } finally {
    await test.close();
  }
}

// Table 3 and rule 2: a click that returns because another decision of the display runs is not a refusal
// (block-proposal-display.tsx:900).
it("a Withdrawal click while a decision of another Proposal runs keeps the sentence of the failed copy", async () => {
  await twoProposals([rejected({ kind: "resolved" })], async (tab, transport, first, second, calls) => {
    transport.control.hold = "rejections";
    await scriptClick(await controlOf(tab.host, first, "拒绝"));
    await expect.poll(() => transport.control.held.length).toBe(1);
    await scriptClick(await controlOf(tab.host, second, "撤回"));
    const during = statusText(tab.host, second);
    transport.control.hold = undefined;
    transport.release();
    await expect.poll(() => calls).toContain("onDecisionEnd");
    await settled(transport);
    expect({ during, after: statusText(tab.host, second), commands: transport.commands.map(({ route }) => route),
      unexpected: transport.unexpected }).toEqual({ during: `${RECOVERY}${COPY_FAILED}`,
      after: `${RECOVERY}${COPY_FAILED}`, commands: ["rejections"], unexpected: [] });
  });
});

// Rule 2: an Accept or a Reject click that returns because another decision of the display runs is not a refusal
// (block-proposal-display.tsx:570, :768). The first Proposal gets `请先保存候选文字。`. Then a Withdrawal of the second
// Proposal waits at its Command Challenge, so that decision runs during the click.
it.each([
  { name: "Accept", label: "接受" },
  { name: "Reject", label: "拒绝" },
])("$name: a click while a decision of another Proposal runs keeps the sentence of the unsaved text", async ({ label }) => {
  const test = await openBlocksWorkspace(3);
  const { workspace } = test;
  const first = candidateFor(workspace);
  const second = secondRecoveryConflict(workspace);
  // The fake decides only for its first Proposal: here the second Proposal, which gets the Withdrawal.
  const transport = transportFor(workspace, second, [withdrawn({ kind: "resolved" })], [first]);
  // A Withdrawal also waits for the save (#2541), so the save ends before it.
  let saved = false;
  try {
    await display(workspace, [first, second], transport, async (tab, calls) => {
      await userEvent.click(await controlOf(tab.host, first, "接受"));
      await expect.poll(() => statusText(tab.host, first)).toBe(SAVE);
      saved = true;
      transport.control.hold = "withdrawals";
      await scriptClick(await controlOf(tab.host, second, "撤回"));
      await expect.poll(() => transport.control.held.length).toBe(1);
      await scriptClick(await controlOf(tab.host, first, label));
      const during = statusText(tab.host, first);
      transport.control.hold = undefined;
      transport.release();
      await expect.poll(() => calls.filter((call) => call === "onDecisionEnd").length).toBe(2);
      await settled(transport);
      expect({ during, after: statusText(tab.host, first), calls, commands: transport.commands.map(({ route }) => route),
        unexpected: transport.unexpected }).toEqual({ during: SAVE, after: SAVE,
        calls: ["onAccepted false", "onDecisionEnd", "onAccepted false", "onDecisionEnd"], commands: ["withdrawals"],
        unexpected: [] });
    }, (writing) => ({ writing: { ...writing,
      snapshot: () => saved ? writing.snapshot() : unsaved(writing.snapshot()) } }));
  } finally {
    await test.close();
  }
});

// Table 3: the sentence belongs to its Proposal.
it("a decision on another Proposal keeps the sentence of the failed copy", async () => {
  await twoProposals([rejected({ kind: "resolved" })], async (tab, transport, first, second, calls) => {
    await scriptClick(await controlOf(tab.host, first, "拒绝"));
    await expect.poll(() => calls).toContain("onDecisionEnd");
    await settled(transport);
    expect({ first: statusText(tab.host, first), second: statusText(tab.host, second),
      commands: transport.commands.map(({ route }) => route), unexpected: transport.unexpected })
      .toEqual({ first: null, second: `${RECOVERY}${COPY_FAILED}`, commands: ["rejections"], unexpected: [] });
  });
});

// Table 3: the end of the display removes the sentence. A Chapter switch makes a new display (stage1-view.tsx:1256).
it("a new display of the Proposal shows no sentence of a refused click of an earlier display", async () => {
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  const proposal = recoveryConflict(workspace);
  const transport = transportFor(workspace, proposal, []);
  try {
    let first: string | null = null;
    await display(workspace, [proposal], transport, async (tab) => {
      transport.control.read = { proposalId: proposal.proposal_id, hold: false };
      await userEvent.click(await controlOf(tab.host, proposal, "复制"));
      await expect.poll(() => statusText(tab.host, proposal)).not.toBe(RECOVERY);
      first = statusText(tab.host, proposal);
    });
    await display(workspace, [proposal], transport, async (tab) => {
      await expect.poll(() => statusText(tab.host, proposal)).toBe(RECOVERY);
      expect({ first, unexpected: transport.unexpected }).toEqual({ first: `${RECOVERY}${COPY_FAILED}`,
        unexpected: [] });
    });
  } finally {
    await test.close();
  }
});

// Rule 1, pin: with a pending Acceptance, the status line shows the value of `decisionMessages` with the retry control
// (proposal-decision-status.tsx:68), also one of the four sentences, before and during a click on the retry control,
// as on 2e916820. A second tab of the author sent the Acceptance and got no answer: the first tab finds its stored
// record at the read after its own refused click.
it("a Proposal whose Acceptance has no known result shows the sentence of a refused click with the retry control "
  + "before the retry, as on 2e916820, and the accepted form during the retry", async () => {
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  const proposal = candidateFor(workspace);
  // The flow sends the command again after a send with no answer: two sends with no answer leave the stored record.
  const transport = transportFor(workspace, proposal, [accepted("lost"), accepted("lost"), accepted({ kind: "applied" })]);
  try {
    await display(workspace, [proposal], transport, async (tab) => {
      await display(workspace, [proposal], transport, async (other, calls) => {
        await scriptClick(await controlOf(other.host, proposal, "接受"));
        await expect.poll(() => calls).toContain("onDecisionEnd");
      });
      await compose(tab.host, proposal);
      // The read after the refused click finds the pending Acceptance, and the editor becomes read-only. The retry
      // control does not check the input (block-proposal-display.tsx:694-697).
      await scriptClick(await controlOf(tab.host, proposal, "接受"));
      const retryPage = (disabled: boolean) => ({ text: `${CHANGED}重试接受`,
        buttons: [["重试接受", disabled]] });
      const shown = () => ({ text: statusText(tab.host, proposal), buttons: [...tab.host.querySelectorAll<
        HTMLButtonElement>(`[data-proposal-decision="${proposal.proposal_id}"] button`)]
        .map((button) => [button.textContent, button.disabled]) });
      await expect.poll(shown).toEqual(retryPage(false));
      transport.control.hold = "acceptances";
      await scriptClick(await controlOf(tab.host, proposal, "重试接受", "status"));
      await expect.poll(() => transport.control.held.length).toBe(1);
      const during = shown();
      transport.control.hold = undefined;
      transport.release();
      await expect.poll(() => statusText(tab.host, proposal)).toBe(null);
      // The retry of the status line shows the accepted form at the click (ADR 0123, #2296).
      expect({ during, commands: transport.commands.length, unexpected: transport.unexpected })
        .toEqual({ during: { text: "已接受，正文已更新。", buttons: [] }, commands: 3, unexpected: [] });
    });
  } finally {
    await test.close();
  }
});

// Rule 1 and table 3: a read with no click that moves the Proposal to another branch of the status line shows that
// branch as on 2e916820. A second tab of the author rejects the Proposal. A new `refreshKey` of the page that reports
// the Proposal then reads it again, and each Operation is resolved (proposal-decision-status.tsx:69-71). The read of
// the open list fails, so the display keeps the Proposal that the complete list would not have
// (block-proposal-display.tsx:196-204).
it("a read with no click that finds each Operation resolved shows no sentence of the failed copy, as on 2e916820",
  async () => {
    const test = await openJournalAppendTestWorkspace();
    const { workspace } = test;
    const proposal = recoveryConflict(workspace);
    const transport = transportFor(workspace, proposal, [rejected({ kind: "resolved" })]);
    let refreshKey = 0;
    try {
      await display(workspace, [proposal], transport, async (tab) => {
        transport.control.read = { proposalId: proposal.proposal_id, hold: false };
        await userEvent.click(await controlOf(tab.host, proposal, "复制"));
        await expect.poll(() => statusText(tab.host, proposal)).toBe(`${RECOVERY}${COPY_FAILED}`);
        await display(workspace, [proposal], transport, async (other, calls) => {
          await scriptClick(await controlOf(other.host, proposal, "拒绝"));
          await expect.poll(() => calls).toContain("onDecisionEnd");
        });
        const reads = transport.events.filter((event) => event === "read rejected").length;
        transport.control.failList = true;
        refreshKey = 1;
        await tab.rerender();
        await expect.poll(() => transport.events.filter((event) => event === "read rejected").length)
          .toBeGreaterThan(reads);
        await settled(transport);
        expect({ status: statusText(tab.host, proposal), cards: page(tab.host).cards, failList: transport.control.failList,
          commands: transport.commands.length, unexpected: transport.unexpected })
          .toEqual({ status: null, cards: [], failList: false, commands: 1, unexpected: [] });
      }, () => ({ get refreshKey() { return refreshKey; },
        get reportedAt() { return new Map([[proposal.proposal_id, refreshKey]]); } }));
    } finally {
      await test.close();
    }
  });

// Rule 3: a first Accept or Reject whose flow throws before it stores a record leaves the Proposal in the last branch
// of the status line. With no lock manager, the flow throws `Protected … transport lock is unavailable`
// (proposal-decision-flow.ts:189-191), and that text is not one of the four sentences.
it.each([
  { name: "Accept", label: "接受" },
  { name: "Reject", label: "拒绝" },
])("$name: an error of the flow with another text shows no sentence on the status line, as on 2e916820",
  async ({ label }) => {
    const test = await openJournalAppendTestWorkspace();
    const { workspace } = test;
    const proposal = candidateFor(workspace);
    const transport = transportFor(workspace, proposal, []);
    Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
    try {
      await display(workspace, [proposal], transport, async (tab, calls) => {
        const from = transport.requests.length;
        await scriptClick(await controlOf(tab.host, proposal, label));
        await expect.poll(() => calls).toContain("onDecisionEnd");
        expect({ status: statusText(tab.host, proposal), ...await after(workspace, transport, tab, calls, from) })
          .toEqual({ status: null, requests: [LIST(workspace), READ(workspace, proposal)], challenges: 0, commands: 0,
            calls: ["onAccepted false", "onDecisionEnd"], stored: [], unexpected: [], failures: 0 });
      });
    } finally {
      Reflect.deleteProperty(navigator, "locks");
      await test.close();
    }
  });

// Rule 4: the two catches read no thrown value of their own (#2190 round 1). A first Accept or Reject whose command
// rejects two times with a revoked `Proxy` refreshes and calls `onAccepted(false)` as on 2e916820. The value then
// reaches the message of `decisionMessages`, whose read throws while React renders, as on 2e916820 (not in #2190): the
// test takes that one error event.
it.each([
  { name: "Accept", label: "接受", plan: accepted, route: "acceptances" as const },
  { name: "Reject", label: "拒绝", plan: rejected, route: "rejections" as const },
])("$name: a first command that rejects with a revoked Proxy gives the calls of 2e916820 and no unhandled rejection",
  async ({ label, plan, route }) => {
    const test = await openJournalAppendTestWorkspace();
    const { workspace } = test;
    const proposal = candidateFor(workspace);
    const transport = transportFor(workspace, proposal, [plan("revoked"), plan("revoked")]);
    const rejections: unknown[] = [];
    const errors: string[] = [];
    const onRejection = (event: PromiseRejectionEvent) => { rejections.push(event.reason); };
    const onError = (event: ErrorEvent) => {
      errors.push(event.message);
      event.preventDefault();
    };
    window.addEventListener("unhandledrejection", onRejection);
    window.addEventListener("error", onError);
    try {
      await display(workspace, [proposal], transport, async (tab, calls) => {
        const from = transport.requests.length;
        // The Challenge waits until the `act` of the click ends: it would throw the error of a later render (issue 2313).
        transport.control.hold = route;
        try {
          await scriptClick(await controlOf(tab.host, proposal, label));
          await expect.poll(() => transport.control.held.length).toBe(1);
        } finally {
          transport.control.hold = undefined;
          transport.release();
        }
        await expect.poll(() => calls).toContain("onDecisionEnd");
        await expect.poll(() => errors.length).toBe(1);
        await settled(transport);
        const command = `POST /api/v1/projects/${workspace.partition.project_scope.project_id}/proposals/`
          + `${proposal.proposal_id}/${route}`;
        expect({ ...await after(workspace, transport, tab, calls, from), rejections, errors }).toEqual({
          requests: [`POST /api/v1/projects/${workspace.partition.project_scope.project_id}/anti-forgery-challenges`,
            command, command], challenges: 1, commands: 2, calls: ["onAccepted false", "onDecisionEnd"],
          stored: ["flight delivery_unknown nonce"], unexpected: [], failures: 0, rejections: [],
          errors: ["Uncaught TypeError: Cannot perform 'getPrototypeOf' on a proxy that has been revoked"] });
      });
    } finally {
      window.removeEventListener("unhandledrejection", onRejection);
      window.removeEventListener("error", onError);
      await test.close();
    }
  });

const OTHER_PROJECT = "/api/v1/projects/018f0000-0000-7001-8000-0000002190ff";
const OTHER_ID = "018f0000-0000-7001-8000-0000002190fe";
const JSON_TYPE = { "content-type": "application/json" };

type Paths = { project: string; list: string; proposal: string };

// The wrapper of the fake answers only the method and the full path of each of its routes. Each other request goes
// to the fake, which refuses it into `unexpected` with its reason, and the planned answer stays. Criterion 6: a
// refusal row proves that the fake refuses, so its `unexpected` has the one entry of its request.
it.each([
  { name: "a POST of the open list", plan: "list", method: "POST", path: ({ list }: Paths) => list },
  { name: "the open list of another Project", plan: "list", method: "GET",
    path: ({ project, list }: Paths) => list.replace(project, OTHER_PROJECT) },
  { name: "the open list of another Chapter", plan: "list", method: "GET",
    path: ({ project }: Paths) => `${project}/chapters/${OTHER_ID}/open-proposals` },
  { name: "a longer path of the open list", plan: "list", method: "GET", path: ({ list }: Paths) => `${list}/x` },
  { name: "a Proposal read with no plan", plan: "none", method: "GET",
    path: ({ project }: Paths) => `${project}/proposals/undefined` },
  { name: "a PUT of the planned Proposal", plan: "read", method: "PUT", path: ({ proposal }: Paths) => proposal },
  { name: "the Proposal in another Project", plan: "read", method: "GET",
    path: ({ project, proposal }: Paths) => proposal.replace(project, OTHER_PROJECT) },
  { name: "a read of another Proposal", plan: "read", method: "GET",
    path: ({ project }: Paths) => `${project}/proposals/${OTHER_ID}` },
  { name: "a longer path of the Proposal", plan: "read", method: "GET",
    path: ({ proposal }: Paths) => `${proposal}/x` },
  { name: "a POST of the held Proposal", plan: "held read", method: "POST", path: ({ proposal }: Paths) => proposal },
  { name: "a GET of the Author Edits", plan: "edits", method: "GET",
    path: ({ project }: Paths) => `${project}/manuscript/author-edits` },
  { name: "the Author Edits of another Project", plan: "edits", method: "POST",
    path: () => `${OTHER_PROJECT}/manuscript/author-edits` },
  { name: "a longer path of the Author Edits", plan: "edits", method: "POST",
    path: ({ project }: Paths) => `${project}/manuscript/author-edits/x` },
  { name: "an Edit Challenge of another Project", plan: "edits", method: "POST",
    path: () => `${OTHER_PROJECT}/anti-forgery-challenges`,
    body: JSON.stringify({ route_template: AUTHOR_EDITS_TEMPLATE }) },
  { name: "a Challenge with an empty body", plan: "edits", method: "POST",
    path: ({ project }: Paths) => `${project}/anti-forgery-challenges`, body: "", reason: "unreadable" },
  { name: "a Challenge whose body is not JSON", plan: "edits", method: "POST",
    path: ({ project }: Paths) => `${project}/anti-forgery-challenges`, body: "route_template", reason: "unreadable" },
  { name: "a Challenge of another route", plan: "edits", method: "POST",
    path: ({ project }: Paths) => `${project}/anti-forgery-challenges`,
    body: JSON.stringify({ route_template: "/api/v1/projects/{project_id}/chapters" }), reason: "challenge" },
  { name: "the Rejection of another Proposal", plan: "hold", method: "POST",
    path: ({ project }: Paths) => `${project}/proposals/${OTHER_ID}/rejections` },
  { name: "the Rejection in another Project", plan: "hold", method: "POST",
    path: ({ project, proposal }: Paths) => `${proposal.replace(project, OTHER_PROJECT)}/rejections` },
  { name: "a GET of the held Rejection", plan: "hold", method: "GET",
    path: ({ proposal }: Paths) => `${proposal}/rejections` },
  { name: "a longer path of the Rejection", plan: "hold", method: "POST",
    path: ({ proposal }: Paths) => `${proposal}/rejections/x` },
  { name: "a Challenge of another decision", plan: "hold", method: "POST",
    path: ({ project }: Paths) => `${project}/anti-forgery-challenges`,
    body: JSON.stringify({ route_template: COMMANDS.acceptances.template }), reason: "challenge" },
])("the wrapper refuses $name", async ({ plan, method, path, body, reason = "" }) => {
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  const proposal = candidateFor(workspace);
  const transport = transportFor(workspace, proposal, [], [], "503");
  const project = `/api/v1/projects/${workspace.partition.project_scope.project_id}`;
  const target = path({ project, list: `${project}/chapters/${workspace.session.base_snapshot.chapter_id}/open-proposals`,
    proposal: `${project}/proposals/${proposal.proposal_id}` });
  try {
    if (plan === "list") transport.control.failList = true;
    if (plan === "read" || plan === "held read") {
      transport.control.read = { proposalId: proposal.proposal_id, hold: plan === "held read" };
    }
    if (plan === "hold") transport.control.hold = "rejections";
    const before = { ...transport.control, held: transport.control.held.length };
    // The fake gives the error of the browser for a body that is not JSON, and its text changes with the browser.
    const browserError = await new Request(location.origin, { method, body: body ?? null }).json()
      .then(() => "", (error: Error) => error.message);
    const unreadable = reason === "unreadable" ? `unreadable: ${browserError}` : reason;
    await expect(transport.fetchImpl(`${location.origin}${target}`,
      { method, ...body === undefined ? {} : { body, headers: JSON_TYPE } })).rejects.toThrow();
    expect({ control: { ...transport.control, held: transport.control.held.length }, authorEdits: transport.authorEdits,
      requests: transport.requests, unexpected: transport.unexpected })
      .toEqual({ control: before, authorEdits: [], requests: [`${method} ${target}`],
        unexpected: [`${method} ${location.origin}${target} ${unreadable}`] });
  } finally {
    await test.close();
  }
});

// Rule 2 (round 1): a sentence that comes after an `await` shows only while its click is the last click on a control
// of that Proposal. `decisionMessages` keeps its writes as on 2e916820: the late failure of a copy writes its sentence
// there, so the copy sentence of S (proposal-decision-status.tsx:90-91) goes, and the status line shows the condition.
it("a copy whose read fails after a later copy succeeded shows no sentence of the failed copy", async () => {
  await updateClipboardPermission({ action: "grant" });
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  const proposal = recoveryConflict(workspace);
  const transport = transportFor(workspace, proposal, []);
  try {
    await display(workspace, [proposal], transport, async (tab) => {
      transport.control.read = { proposalId: proposal.proposal_id, hold: true };
      await userEvent.click(await controlOf(tab.host, proposal, "复制"));
      await expect.poll(() => transport.control.held.length).toBe(1);
      await userEvent.click(await controlOf(tab.host, proposal, "复制"));
      await expect.poll(() => statusText(tab.host, proposal)).toBe(`${RECOVERY}${COPIED}`);
      transport.release();
      await expect.poll(() => statusText(tab.host, proposal)).toBe(RECOVERY);
      // The read of the display and the reads of the two copies.
      expect({ requests: transport.requests.filter((name) => name === READ(workspace, proposal)).length,
        unexpected: transport.unexpected }).toEqual({ requests: 3, unexpected: [] });
    });
  } finally {
    await test.close();
  }
});

// Rule 2 (round 1): a decision click that the page does not refuse is a later click than a copy whose read waits.
// The late failure of the copy writes its sentence to `decisionMessages`. The refused Rejection shows the Proposal
// again, with the sentence of the refusal and no sentence of the copy.
it("a copy whose read fails after a later Rejection click shows no sentence of the failed copy", async () => {
  await updateClipboardPermission({ action: "grant" });
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  const proposal = recoveryConflict(workspace);
  const transport = transportFor(workspace, proposal, [rejected({ kind: "refused", reason: "not_eligible" })]);
  try {
    await display(workspace, [proposal], transport, async (tab, calls) => {
      await userEvent.click(await controlOf(tab.host, proposal, "复制"));
      await expect.poll(() => statusText(tab.host, proposal)).toBe(`${RECOVERY}${COPIED}`);
      transport.control.read = { proposalId: proposal.proposal_id, hold: true };
      await userEvent.click(await controlOf(tab.host, proposal, "复制"));
      await expect.poll(() => transport.control.held.length).toBe(1);
      transport.control.hold = "rejections";
      await scriptClick(await controlOf(tab.host, proposal, "拒绝"));
      await expect.poll(() => transport.control.held.length).toBe(2);
      // The read of the copy fails first, and its handler runs in the next tasks. Then the Rejection gets its answer.
      transport.control.held.shift()!();
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
      transport.control.hold = undefined;
      transport.release();
      await expect.poll(() => calls).toContain("onDecisionEnd");
      await settled(transport);
      // The sentence of the refusal can show in a render after the last read (issue 2313).
      await expect.poll(() => ({ after: statusText(tab.host, proposal), commands: transport.commands.length,
        unexpected: transport.unexpected })).toEqual({ after: REJECTION_REFUSED, commands: 1, unexpected: [] });
    });
  } finally {
    await test.close();
  }
});

// Rule 2 (round 1) and ADR 0123: the candidate of a Rejection goes at the click, so during the flush the author cannot
// copy it, and no copy can be a later click. The Rejection that the flush then refuses shows the candidate again with
// its condition. `decisionMessages` gets `请先保存候选文字。` as on 2e916820.
it("a Rejection whose flush ends with the text not saved shows the candidate again after a flush with no copy control",
  async () => {
    const test = await openBlocksWorkspace();
    const { workspace } = test;
    const proposal = recoveryConflict(workspace);
    const transport = transportFor(workspace, proposal, [], [], "hold");
    try {
      await display(workspace, [proposal], transport, async (tab, calls) => {
        await typeInParagraph(tab.host);
        await scriptClick(await controlOf(tab.host, proposal, "拒绝"));
        await expect.poll(() => transport.control.held.length).toBeGreaterThan(0);
        expect({ card: tab.host.querySelector(`.block-proposal[data-proposal-id="${proposal.proposal_id}"]`),
          status: statusText(tab.host, proposal) }).toEqual({ card: null, status: null });
        transport.release();
        await expect.poll(() => calls).toContain("onDecisionEnd");
        await settled(transport);
        expect({ status: statusText(tab.host, proposal), calls, commands: transport.commands.length,
          unexpected: transport.unexpected }).toEqual({ status: `${RECOVERY}请先保存候选文字。`,
          calls: ["onAccepted false", "onDecisionEnd"], commands: 0, unexpected: [] });
      });
    } finally {
      await test.close();
    }
  });
