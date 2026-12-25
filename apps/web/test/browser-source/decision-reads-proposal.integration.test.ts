import { beforeAll, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { CHANGED, CONDITION, ID, OTHER, OTHER_OPERATION, PARTS, R2, R3, ROUTE, TEXT, part, press, withCards, type View }
  from "./card-button-harness.ts";
import { AUTHOR_EDITS, CHAPTER_B, P, PROPOSAL, openWorkspace, suggestBlockEdit, useArrivalWorkspace }
  from "./chapter-arrival-harness.ts";
import { acceptanceAnswer, rejectionAnswer } from "./decision-answer-fixture.ts";
import { accepted, rejected, withdrawn } from "./decision-page-fake.ts";
import { frames } from "./frames.ts";
import { SECOND_BLOCK, THIRD_BLOCK, type Proposal } from "./proposal-display-harness.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// Part (b) of issue 2541: a click while the page does not have the current Proposal Revision shows its result at once,
// and the decision reads its Proposal one time before its command.

const NOT_SENT = "本次请求未能执行。";
const CONFLICT = "候选文字的恢复材料冲突，正文保持不变。";
const DECISIONS = ["accept", "reject", "withdraw"] as const;
const FIRST = proposalFixture.proposal.revision_id;
/** A press and a release of the mouse on the button of the decision. */
async function click(control: (typeof DECISIONS)[number]) {
  await press.mouse.down(control);
  await press.mouse.up();
}
const conflicted = (kind: string) => (proposal: Proposal): Proposal => Object.assign({}, proposal, {
  condition_refs: [CONDITION], source_condition: { kind, [`${kind}_ref`]: CONDITION } });
const ended = ({ operations }: Proposal, at: number) => ({ operations: operations.map((operation, index) =>
  index === at ? { ...operation, resolution: "rejected", reservation_state: "resolved" } : operation) });
const more = ({ operations }: Proposal) => ({ bundle_policy: "atomic", operations: [...operations,
  { ...part(operations[0]!, 2), manuscript_block_id: CONDITION }] });
const otherText = (at: number) => ({ operations }: Proposal) => ({ operations: operations.map((operation, index) =>
  index === at ? { ...operation, candidate_text: "Another text." } : operation) });
const isRead = (request: string) => request.startsWith("GET") && request.endsWith(`/proposals/${ID}`);

beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

/** A click with the mouse at the decision, which then waits for its own read. The read of the display waits too. */
async function clickThatReads(view: View, control: (typeof DECISIONS)[number]) {
  const from = view.fake.requests.length;
  await press.mouse.down(control);
  await press.mouse.up();
  await expect.poll(view.fake.heldProposalReads).toBe(2);
  // The result shows at the click, and no command goes before the answer.
  expect({ card: view.card(), decided: view.decided, challenges: view.fake.challengeKeys })
    .toEqual({ card: null, decided: [], challenges: [] });
  return () => view.fake.requests.slice(from).filter(isRead).length;
}
/** No command went, and the card shows again with `sentence`. */
async function notSent(view: View, sentence: string) {
  await expect.poll(view.statuses).toContain(sentence);
  await expect.poll(view.card).not.toBeNull();
  expect({ decided: view.decided, challenges: view.fake.challengeKeys }).toEqual({ decided: [], challenges: [] });
}

it.each(DECISIONS)("sends one %s with the Revision that the decision reads, while the read of the display waits",
  async (control) => {
    await withCards(control, async (view) => {
      await view.listAhead();
      expect(view.button()).not.toBeNull();
      const reads = await clickThatReads(view, control);
      view.fake.releaseRead(-1);
      await expect.poll(view.fake.heldAnswers).toBe(1);
      expect({ reads: reads(), card: view.card(), decided: view.decided, routes: view.fake.commands.map(({ route }) => route),
        selected: view.selected }).toEqual({ reads: 1, card: null, decided: [R2], routes: [ROUTE[control]],
        selected: control === "withdraw" ? [] : [[view.fake.current().operations[0]!.operation_id]] });
    });
  });

it.each([
  { name: "the head of the list", revision: R2 }, { name: "a later Revision that the decision read", revision: R3 },
])("keeps the result of a click when the display reads $name", async ({ revision }) => {
  await withCards("reject", async (view) => {
    await view.listAhead();
    await clickThatReads(view, "reject");
    view.fake.change((proposal) => ({ ...proposal, revision_id: revision }));
    view.fake.releaseRead(-1);
    // The Challenge of the command waits, so the Server did not decide yet.
    await expect.poll(view.fake.held).toBe(1);
    await view.readAgain();
    expect({ card: view.card(), statuses: view.statuses() }).toEqual({ card: null, statuses: "[]" });
    view.fake.release();
    await expect.poll(view.fake.heldAnswers).toBe(1);
    expect(view.decided).toEqual([revision]);
  }, undefined, { holdDecisions: true });
});

it.each((["mouse", "Space"] as const).flatMap((by) => DECISIONS.map((control) => ({ by, control }))))(
  "keeps the press when the list answers in it: $control, $by", async ({ by, control }) => {
    await withCards(control, async (view) => {
      await press[by].down(control);
      await view.listAhead();
      await press[by].up();
      await expect.poll(view.fake.heldProposalReads).toBe(2);
      view.fake.releaseRead(-1);
      await expect.poll(view.fake.heldAnswers).toBe(1);
      expect(view.decided).toEqual([R2]);
    });
  });

it.each((["mouse", "Space"] as const).flatMap((by) => (["accept", "reject"] as const).map((control) => ({ by, control }))))(
  "sends no $control of two parts when a Growth adds a part with no card in the press: $by", async ({ by, control }) => {
    await withCards(control, async (view) => {
      await press[by].down(control);
      await view.listAhead(more);
      view.fake.releaseProposalRead();
      await expect.poll(() => view.button()?.hasAttribute("data-proposal-all")).toBe(true);
      await press[by].up();
      await notSent(view, CHANGED);
    });
  });

it.each(DECISIONS)("sends no %s for another text, and shows it at once with the sentence", async (control) => {
  await withCards(control, async (view) => {
    await view.listAhead("Another text.");
    const reads = await clickThatReads(view, control);
    view.fake.releaseRead(-1);
    await notSent(view, CHANGED);
    await view.ended();
    // The first read of the display still waits, and the display sends no other one.
    expect({ text: view.text(), statuses: view.statuses(), reads: reads(), waits: view.fake.heldProposalReads() })
      .toEqual({ text: "Another text.", statuses: JSON.stringify([[ID, `${control === "withdraw" ? CONFLICT : ""}${CHANGED}`, []]]),
        reads: 1, waits: 1 });
    expect(await view.quiet()).toBe("ran");
  });
});

it("keeps the text that the decision read when an earlier read of the display answers after it", async () => {
  await withCards("accept", async (view) => {
    await view.listAhead("Second text.");
    const earlier = view.fake.current();
    const reads = await clickThatReads(view, "accept");
    view.fake.revise(R3, "Third text.");
    const shown = new Set<string>();
    const record = new MutationObserver(() => { if (view.card() !== null) shown.add(view.text()!); });
    record.observe(view.tab.host, { subtree: true, childList: true, characterData: true, attributes: true });
    view.fake.releaseRead(-1);
    view.fake.releaseRead(0, earlier);
    await notSent(view, CHANGED);
    await view.ended();
    record.disconnect();
    expect({ shown: [...shown], text: view.text(), reads: reads() })
      .toEqual({ shown: ["Third text."], text: "Third text.", reads: 1 });
  });
});

it.each([{ order: "answered before it" }, { order: "starts in it, and answers after it" }])(
  "shows no part again that another tab rejected, when a later read of the display $order", async ({ order }) => {
    await withCards("accept", async (view) => {
      const other = () => view.tab.host.querySelector(`[data-proposal-operation-id="${PARTS[1]}"]`);
      let again = false;
      const record = new MutationObserver(() => { again ||= other() !== null; });
      await view.listAhead(otherText(0));
      const earlier = view.fake.current();
      await click("accept");
      await expect.poll(view.fake.heldProposalReads).toBe(2);
      // The other tab rejects the other part, which makes no new Revision.
      view.fake.change((proposal) => ({ ...proposal, ...ended(proposal, 1) }) as Proposal);
      if (order === "answered before it") {
        view.fake.releaseRead(0);
        await expect.poll(other).toBeNull();
        record.observe(view.tab.host, { subtree: true, childList: true });
        view.fake.releaseRead(0, earlier);
      } else {
        await view.report(ID);
        await expect.poll(view.fake.heldProposalReads).toBe(3);
        view.fake.releaseRead(1, earlier);
      }
      await notSent(view, CHANGED);
      await view.ended();
      view.fake.releaseProposalRead();
      await expect.poll(other).toBeNull();
      record.disconnect();
      expect({ text: view.text(), decided: view.decided, again }).toEqual({ text: "Another text.", decided: [], again: false });
    }, "independent");
  });

it("shows a new Proposal whose read answers after the read of a decision", async () => {
  await withCards("accept", async (view) => {
    await view.listAhead("Another text.");
    await clickThatReads(view, "accept");
    const added = await view.opened(THIRD_BLOCK);
    await expect.poll(view.fake.heldProposalReads).toBe(3);
    view.fake.releaseRead(1);
    await notSent(view, CHANGED);
    await view.ended();
    view.fake.releaseProposalRead();
    await expect.poll(() => view.card(added)).not.toBeNull();
  });
});

it.each(DECISIONS)("sends no %s when its read fails, and reads one time", async (control) => {
  await withCards(control, async (view) => {
    await view.listAhead();
    const reads = await clickThatReads(view, control);
    view.fake.failProposalRead(true);
    view.fake.releaseRead(-1);
    await notSent(view, NOT_SENT);
    await view.ended();
    expect(reads()).toBe(1);
    view.fake.failProposalRead(false);
    view.fake.releaseProposalRead();
    await expect.poll(() => view.card()?.getAttribute("data-proposal-revision-id")).toBe(R2);
    // The author can decide again.
    await click(control);
    await expect.poll(view.fake.heldAnswers).toBe(1);
    expect(view.decided).toEqual([R2]);
  });
});

it.each((["accept", "reject"] as const).flatMap((control) => [{ control, settled: false }, { control, settled: true }]))(
  "sends $control with the saved Revision at a click after typing, with the save settled before the click: $settled",
  async ({ control, settled }) => {
    await withCards(control, async (view) => {
      await view.type("!");
      view.fake.holdList();
      view.fake.holdProposalRead();
      if (settled) {
        view.fake.releaseEdits();
        await expect.poll(view.fake.heldList).toBe(1);
      }
      await press.mouse.down(control);
      await press.mouse.up();
      await expect.poll(view.card).toBeNull();
      view.fake.releaseEdits();
      await expect.poll(view.fake.heldProposalReads).toBeGreaterThan(1);
      view.fake.releaseProposalRead();
      await expect.poll(view.fake.heldAnswers).toBe(1);
      expect({ decided: view.decided, card: view.card() }).toEqual({ decided: [R2], card: null });
      view.fake.releaseAnswers();
      await view.ended();
      const typed = `${TEXT.slice(0, 3)}!${TEXT.slice(3)}`;
      await expect.poll(() => view.dom.querySelector(":scope > p")?.textContent).toBe(control === "accept" ? typed : "Base");
      // The status goes after the checks of the Local Edit Journal that follow the decision.
      await expect.poll(() => ({ card: view.card(), statuses: view.statuses() })).toEqual({ card: null, statuses: "[]" });
    });
  });

it.each(DECISIONS)("sends %s with a current read as before, with no read before it", async (control) => {
  await withCards(control, async (view) => {
    const from = view.fake.requests.length;
    await click(control);
    await expect.poll(view.fake.heldAnswers).toBe(1);
    expect({ gets: view.fake.requests.slice(from).filter((item) => item.startsWith("GET")), decided: view.decided })
      .toEqual({ gets: [], decided: [FIRST] });
  });
});

// Row 3 of issue 2562. The Proposal keeps its Revision, so the list does not tell that the earlier read is old.
it.each([
  { control: "reject", kind: "resolved", planned: rejected({ kind: "resolved" }) },
  { control: "accept", kind: "refused", planned: accepted({ kind: "refused", reason: "stale_authoritative_head" }) },
  { control: "reject", kind: "refused", planned: rejected({ kind: "refused", reason: "wrong_admission" }) },
  { control: "withdraw", kind: "refused", planned: withdrawn({ kind: "refused", reason: "wrong_admission" }) },
] as const)("shows no ended part again by a read from before the $kind answer of $control", async ({ control, kind, planned }) => {
  await withCards(control, async (view) => {
    const parts = () => [...view.tab.host.querySelectorAll(".block-proposal")]
      .map((card) => card.getAttribute("data-proposal-operation-id"));
    const earlier = view.fake.current();
    await click(control);
    await expect.poll(view.fake.heldAnswers).toBe(1);
    view.fake.holdProposalRead();
    await view.report(ID);
    await expect.poll(view.fake.heldProposalReads).toBe(1);
    // After a refusal, the other part ended: another tab rejected it.
    if (kind === "refused") view.fake.change((proposal) => ({ ...proposal, ...ended(proposal, 1) }) as Proposal);
    view.fake.releaseAnswers();
    await view.ended();
    view.fake.releaseRead(0, earlier);
    await frames(2);
    view.fake.releaseProposalRead();
    await frames(2);
    await view.tab.rerender();
    await expect.poll(parts).toEqual([PARTS[kind === "resolved" ? 1 : 0]]);
  }, "independent", { answers: [planned] });
});

it("shows the result of an Acceptance with the Proposal that the decision read", async () => {
  await withCards("accept", async (view) => {
    await view.listAhead();
    await clickThatReads(view, "accept");
    view.fake.releaseRead(-1);
    await expect.poll(view.fake.heldAnswers).toBe(1);
    view.fake.releaseAnswers();
    await view.ended();
    // Each other read of the Proposal still waits.
    expect({ first: view.dom.querySelector(":scope > p")?.textContent, card: view.card(), statuses: view.statuses() })
      .toEqual({ first: TEXT, card: null, statuses: "[]" });
  });
});

it("waits for the save before 撤回", async () => {
  await withCards("withdraw", async (view) => {
    await view.typeIn(OTHER_OPERATION, "!");
    await expect.poll(view.fake.heldEdits).toBe(1);
    const challenges = view.fake.challengeKeys.length;
    await click("withdraw");
    await expect.poll(view.card).toBeNull();
    expect(view.fake.challengeKeys.length).toBe(challenges);
    view.fake.releaseEdits();
    await expect.poll(view.fake.heldAnswers).toBe(1);
    expect(view.decided).toEqual([FIRST]);
  });
});

it.each([{ read: false }, { read: true }])(
  "sends 撤回 after a save that failed, with a read of its own: $read", async ({ read }) => {
    await withCards("withdraw", async (view) => {
      await view.typeIn(OTHER_OPERATION, "!");
      await expect.poll(() => view.tab.failures.length).toBe(1);
      if (read) await view.listAhead();
      await click("withdraw");
      if (read) {
        await expect.poll(view.fake.heldProposalReads).toBe(2);
        view.fake.releaseRead(-1);
      }
      await expect.poll(view.fake.heldAnswers).toBe(1);
      expect(view.decided).toEqual([read ? R2 : FIRST]);
    }, undefined, { refuseEdits: true });
  });

it("sends 撤回 when the page shows a text that the Server does not have, after a save that failed", async () => {
  await withCards("withdraw", async (view) => {
    await view.typeIn(view.fake.current().operations[0]!.operation_id, "!");
    await expect.poll(() => view.tab.failures.length).toBe(1);
    view.fake.change(conflicted("proposal_recovery_conflict"));
    await view.readAgain();
    await expect.poll(view.button).not.toBeNull();
    expect(view.text()).toBe(`!${TEXT}`);
    await view.listAhead();
    await click("withdraw");
    await expect.poll(view.fake.heldProposalReads).toBe(2);
    view.fake.releaseRead(-1);
    await expect.poll(view.fake.heldAnswers).toBe(1);
    expect(view.decided).toEqual([R2]);
  }, undefined, { refuseEdits: true, noConflict: true });
});

/** An IME composition at the caret, and a click of 撤回 in it. */
async function withdrawAtCaret(view: View) {
  const selection = getSelection()!;
  const [node, at] = [selection.anchorNode!, selection.anchorOffset];
  selection.setBaseAndExtent(view.dom, 0, node, at);
  const offset = selection.toString().length;
  selection.collapse(node, at);
  await applyImeComposition({ text: "zhong", replacementStart: offset, replacementEnd: offset, selectionStart: 5,
    selectionEnd: 5 });
  await expect.poll(() => view.dom.textContent).toContain("zhong");
  // A press ends a composition, so the click comes with no press, as from an assistive tool.
  view.button()!.click();
}
/** The same at the end of the third paragraph, which has no candidate. */
async function withdrawInComposition(view: View) {
  await view.caretInThird();
  await withdrawAtCaret(view);
}

it("sends no 撤回 during a composition", async () => {
  await withCards("withdraw", async (view) => {
    await withdrawInComposition(view);
    await notSent(view, "请先完成当前输入。");
    await applyImeComposition({ operation: "cancel" });
  });
});

it("sends 撤回 during a composition after a save that failed", async () => {
  await withCards("withdraw", async (view) => {
    await view.typeIn(OTHER_OPERATION, "!");
    await expect.poll(() => view.tab.failures.length).toBe(1);
    await withdrawInComposition(view);
    await expect.poll(view.fake.heldAnswers).toBe(1);
    expect(view.decided).toEqual([FIRST]);
  }, undefined, { refuseEdits: true });
});

it("sends 撤回 during a composition in a candidate after a save that failed", async () => {
  await withCards("withdraw", async (view) => {
    await view.typeIn(OTHER_OPERATION, "!");
    await expect.poll(() => view.tab.failures.length).toBe(1);
    await withdrawAtCaret(view);
    await expect.poll(view.fake.heldAnswers).toBe(1);
    expect(view.decided).toEqual([FIRST]);
  }, undefined, { refuseEdits: true });
});

it("takes no input at the first open before the read of each Proposal", async () => {
  await withCards("accept", async (view) => {
    await expect.poll(view.listAnswered).toBe(true);
    await view.tab.rerender();
    expect(view.dom.contentEditable).toBe("false");
    view.fake.releaseProposalRead();
    await expect.poll(() => view.dom.contentEditable).toBe("true");
  }, undefined, { holdFirstReads: true });
});

it.each([["not_eligible", "此次接受已被拒绝"], ["chapter_too_large", "这一章已经太长"]])(
  "shows only the sentence of a failed 复制 after a 接受 that the Server refused with %s", async (reason, earlier) => {
    await withCards("accept", async (view) => {
      // A Proposal Conflict permits 接受 and 复制.
      view.fake.change(conflicted("proposal_conflict"));
      await view.readAgain();
      await expect.poll(() => view.button("copy")).not.toBeNull();
      await click("accept");
      await expect.poll(() => { view.fake.releaseAnswers(); return view.statuses(); }).toContain(earlier);
      await view.ended();
      view.fake.failProposalRead(true);
      await expect.poll(() => view.button("copy")).not.toBeNull();
      await press.mouse.down("copy");
      await press.mouse.up();
      await expect.poll(view.statuses).toBe(JSON.stringify([[ID, "候选文字暂不能复制。请检查当前版本。", []]]));
    }, undefined, { answers: [accepted({ kind: "refused", reason })] });
  });

it.each([
  { name: "a part of a bundle that ended", bundle: "atomic" as const, next: (proposal: Proposal) => ended(proposal, 1) },
  { name: "a pressed part that ended", bundle: "independent" as const, next: (proposal: Proposal) => ended(proposal, 0),
    card: false },
  { name: "a new part of a bundle", bundle: "atomic" as const, next: more },
  { name: "a new part that makes a bundle", bundle: "independent" as const, next: more },
  { name: "another text of another part of a bundle", bundle: "atomic" as const, next: otherText(1) },
  { name: "a validation that is not valid", bundle: undefined, next: () => ({ validation: "invalid" }), controls: ["accept"] },
  { name: "a read with no Validation Receipt", bundle: undefined, next: () => ({ validation_receipt: { kind: "absent" } }),
    controls: ["accept"] },
].flatMap((row) => DECISIONS.filter((control) => (row.controls ?? DECISIONS).includes(control))
  .map((control) => ({ ...row, control }))))("sends no $control for $name", async ({ bundle, next, control, card = true }) => {
  await withCards(control, async (view) => {
    await view.listAhead(next);
    await click(control);
    await expect.poll(view.fake.heldProposalReads).toBe(2);
    // Another part that stays keeps its buttons, disabled (#2604).
    expect({ enabled: view.tab.host.querySelectorAll(".proposal-actions button:not(:disabled)").length,
      decided: view.decided }).toEqual({ enabled: 0, decided: [] });
    view.fake.releaseRead(-1);
    await expect.poll(view.statuses).toContain(CHANGED);
    await view.ended();
    expect({ decided: view.decided, challenges: view.fake.challengeKeys, pressed: view.tab.host.querySelector(
      `.block-proposal[data-proposal-operation-id="${view.fake.current().operations[0]!.operation_id}"]`) !== null })
      .toEqual({ decided: [], challenges: [], pressed: card });
  }, bundle);
});

it.each(DECISIONS)("sends no %s for a Proposal that a Run closed, and shows no card and no sentence of the click", async (control) => {
  await withCards(control, async (view) => {
    await view.listAhead(() => ({ closure: "withdrawn" }));
    await clickThatReads(view, control);
    view.fake.releaseRead(-1);
    await view.ended();
    const shown = () => ({ card: view.card(), statuses: view.statuses(), first: view.dom.querySelector(
      ":scope > p")?.textContent, decided: view.decided, challenges: view.fake.challengeKeys });
    const nothing = { card: null, statuses: "[]", first: "Base", decided: [], challenges: [] };
    // Until the list answers, a Proposal with a recovery conflict keeps the sentence of that condition, as before.
    expect(shown()).toEqual({ ...nothing, statuses: control === "withdraw" ? JSON.stringify([[ID, CONFLICT, []]]) : "[]" });
    view.fake.releaseProposalRead();
    await view.closed();
    expect(shown()).toEqual(nothing);
  });
});

it("sends 接受 of one part when only another part changed", async () => {
  await withCards("accept", async (view) => {
    await view.listAhead(otherText(1));
    await click("accept");
    await expect.poll(view.fake.heldProposalReads).toBe(2);
    view.fake.releaseRead(-1);
    await expect.poll(view.fake.heldAnswers).toBe(1);
    expect({ decided: view.decided, selected: view.selected }).toEqual({ decided: [R2], selected: [[PARTS[0]]] });
    view.fake.releaseAnswers();
    await view.ended();
    expect({ paragraphs: [...view.dom.querySelectorAll(":scope > p")].map((item) => item.textContent),
      statuses: view.statuses() }).toEqual({ paragraphs: [TEXT, "Second", "Third"], statuses: "[]" });
  }, "independent");
});

it("sends 接受 of a part that the author edited after a 拒绝 of the other part, before the page reads again", async () => {
  await withCards("reject", async (view) => {
    await click("reject");
    await expect.poll(view.fake.heldAnswers).toBe(1);
    view.fake.holdList();
    view.fake.holdProposalRead();
    view.fake.releaseAnswers();
    await view.ended();
    await view.typeIn(PARTS[1], "!");
    await expect.poll(view.fake.heldEdits).toBe(1);
    await click("accept");
    view.fake.releaseEdits();
    await expect.poll(() => view.tab.host.querySelector(".block-proposal")).toBeNull();
    await expect.poll(view.fake.heldProposalReads).toBeGreaterThan(0);
    view.fake.releaseProposalRead();
    await expect.poll(() => view.decided).toEqual([FIRST, R2]);
    expect(view.selected).toEqual([[PARTS[0]], [PARTS[1]]]);
    await expect.poll(view.fake.heldAnswers).toBe(1);
    view.fake.releaseAnswers();
    await view.ended();
    await expect.poll(() => [...view.dom.querySelectorAll(":scope > p")].map((item) => item.textContent))
      .toEqual(["Base", "!Part 1.", "Third"]);
  }, "independent", { answers: [rejected({ kind: "resolved" }), accepted({ kind: "applied" })] });
});

it("starts no other decision and takes no input while a decision reads", async () => {
  await withCards("reject", async (view) => {
    await view.listAhead();
    await clickThatReads(view, "reject");
    await applyTrustedInput({ operation: "pointer_down", selector: `[data-proposal-id="${OTHER}"] button[data-proposal-reject]` });
    await applyTrustedInput({ operation: "pointer_up" });
    // The button of the other card waits, so it takes no focus (#2604).
    await view.caretInThird();
    await userEvent.keyboard("?");
    expect({ third: view.dom.querySelector(":scope > p:last-of-type")!.textContent, reads: view.fake.heldProposalReads() })
      .toEqual({ third: "Third", reads: 2 });
    view.fake.releaseRead(-1);
    await expect.poll(view.fake.heldAnswers).toBe(1);
    expect({ decided: view.decided, other: view.card(OTHER) !== null, edits: view.fake.edits })
      .toEqual({ decided: [R2], other: true, edits: [] });
  });
});

it.each([
  { name: "接受 with an invalid Challenge", control: "accept" as const, answer: accepted("422"), earlier: "上次接受请求已被拒绝" },
  { name: "接受 with an invalid Challenge, which the read of the Proposal tells", control: "accept" as const,
    answer: accepted("422"), earlier: "上次接受请求已被拒绝", told: true as const },
  { name: "接受 that the Server refused", control: "accept" as const,
    answer: accepted({ kind: "refused", reason: "not_eligible" }), earlier: "此次接受已被拒绝" },
  { name: "接受 in a Chapter that is too long", control: "accept" as const,
    answer: accepted({ kind: "refused", reason: "chapter_too_large" }), earlier: "这一章已经太长" },
  { name: "拒绝 on a changed Chapter", control: "reject" as const,
    answer: rejected({ kind: "conflicted", reason: "changed_head" }), earlier: "正文已变化，拒绝结果请检查。" },
  { name: "拒绝 that the Server refused", control: "reject" as const,
    answer: rejected({ kind: "refused", reason: "wrong_admission" }), earlier: "此次拒绝未生效" },
])("shows the sentence of the current click, and not the one of an earlier $name", async ({ control, answer, earlier, told }) => {
  await withCards(control, async (view) => {
    if (told) view.fake.state.refusal = true;
    await click(control);
    await expect.poll(() => { view.fake.releaseAnswers(); return view.statuses(); }).toContain(earlier);
    await expect.poll(view.button).not.toBeNull();
    await press.mouse.down(control);
    await view.revise(ID, "Another text.");
    await press.mouse.up();
    await expect.poll(view.statuses).toBe(JSON.stringify([[ID, CHANGED, []]]));
    await view.settled();
    expect(view.decided).toEqual([FIRST]);
  }, undefined, { answers: [answer] });
});

it.each([["another", SECOND_BLOCK], ["the same", BLOCK]])(
  "shows no button until the first read of a new Proposal of %s paragraph", async (_name, block) => {
    await withCards("accept", async (view) => {
      view.fake.holdProposalRead();
      await view.opened(block);
      expect({ button: view.button(), text: view.text() }).toEqual({ button: null, text: TEXT });
      view.fake.releaseProposalRead();
      await expect.poll(view.button).not.toBeNull();
    });
  });

it("shows no candidate again after a resolved 拒绝, while the display has the earlier Revision", async () => {
  await withCards("reject", async (view) => {
    await view.listAhead();
    await clickThatReads(view, "reject");
    view.fake.releaseRead(-1);
    await expect.poll(view.fake.heldAnswers).toBe(1);
    const shown: string[] = [];
    const record = new MutationObserver(() => { if (view.card() !== null) shown.push(view.text()!); });
    record.observe(view.tab.host, { subtree: true, childList: true, attributes: true });
    view.fake.holdList();
    view.fake.releaseAnswers();
    // The decision ended, and the list after it waits, as the first read of the display does.
    await expect.poll(view.fake.heldList).toBe(1);
    await expect.poll(() => view.dom.contentEditable).toBe("true");
    record.disconnect();
    expect(view.fake.heldProposalReads()).toBeGreaterThan(0);
    view.fake.releaseList();
    expect({ shown, card: view.card(), decided: view.decided }).toEqual({ shown: [], card: null, decided: [R2] });
  });
});

it("takes input after the end of a decision while a new Proposal is not read", async () => {
  await withCards("reject", async (view) => {
    await click("reject");
    await expect.poll(view.fake.heldAnswers).toBe(1);
    view.fake.holdProposalRead();
    await view.opened(SECOND_BLOCK);
    view.fake.releaseAnswers();
    await expect.poll(() => view.dom.contentEditable).toBe("true");
    await view.typeInThird("?");
    // The fake refuses each Author Edit, so the failure tells that the input went to the save.
    await expect.poll(() => view.tab.failures.length).toBe(1);
    expect({ third: view.dom.querySelector(":scope > p:last-of-type")!.textContent, decided: view.decided })
      .toEqual({ third: "Third?", decided: [FIRST] });
  }, undefined, { refuseEdits: true });
});

it("shows the sentence of a changed candidate when the Server refuses 接受 of the earlier Revision", async () => {
  await withCards("accept", async (view) => {
    await click("accept");
    await expect.poll(view.fake.heldAnswers).toBe(1);
    // A Run revises the candidate before the command, and the display reads that Revision before the answer.
    view.fake.revise(R2, "Another text.");
    await view.readAgain();
    view.fake.releaseAnswers();
    await view.ended();
    await expect.poll(view.statuses).toBe(JSON.stringify([[ID, CHANGED, []]]));
    expect({ text: view.text(), decided: view.decided }).toEqual({ text: "Another text.", decided: [FIRST] });
  }, undefined, { answers: [accepted({ kind: "refused", reason: "stale_proposal_revision" })] });
});

it.each([{ control: "accept" as const, answer: accepted({ kind: "conflicted" }) },
  { control: "reject" as const, answer: rejected({ kind: "conflicted", reason: "changed_head" }) },
  { control: "withdraw" as const, answer: withdrawn({ kind: "resolved" }) }])(
  "holds a switch of the Chapter while $control reads, and not while the page opens after the answer", async ({ control, answer }) => {
    let open = () => {};
    const opened = new Promise<void>((resolve) => { open = resolve; });
    await withCards(control, async (view) => {
      await view.listAhead();
      await clickThatReads(view, control);
      expect(await view.quiet()).toBe("refused");
      view.fake.releaseRead(-1);
      await expect.poll(view.fake.heldAnswers).toBe(1);
      view.fake.releaseAnswers();
      await expect.poll(view.quiet).toBe("ran");
      expect(view.running()).toBe(1);
      open();
      await view.ended();
    }, undefined, { answers: [answer], onAccepted: () => opened });
  });

it.each(DECISIONS)("ends %s when the page goes away and its read has no answer, and sends and stores nothing",
  async (control) => {
    let opens = 0;
    await withCards(control, async (view) => {
      await view.listAhead();
      await clickThatReads(view, control);
      await view.tab.unmount();
      await expect.poll(view.running).toBe(0);
      view.fake.releaseProposalRead();
      await frames(2);
      expect({ stored: await view.stored(), challenges: view.fake.challengeKeys, opens })
        .toEqual({ stored: [], challenges: [], opens: 0 });
    }, undefined, { onAccepted: async () => { opens += 1; } });
  });

it("ends 撤回 when the page goes away in the save before it, and its read has no answer", async () => {
  await withCards("withdraw", async (view) => {
    await view.listAhead();
    await view.typeIn(OTHER_OPERATION, "!");
    await expect.poll(view.fake.heldEdits).toBe(1);
    const challenges = view.fake.challengeKeys.length;
    await click("withdraw");
    await expect.poll(view.card).toBeNull();
    await view.tab.unmount();
    view.fake.releaseEdits();
    await expect.poll(view.running).toBe(0);
    expect(view.fake.challengeKeys.length).toBe(challenges);
  });
});

describe("in the full workspace", () => {
  useArrivalWorkspace();
  const SWITCH_REFUSED = "无法切换章节：请等这次操作完成。";
  const READ = `GET ${P}/proposals/${PROPOSAL}`;
  const ACCEPTED_REVISION = "018f0000-0000-7001-8000-0000002541f1";

  it.each(["accept", "reject"] as const)("refuses a switch to another Chapter while %s reads", async (control) => {
    const route = `POST ${P}/proposals/${PROPOSAL}/${ROUTE[control]}`;
    const decided: string[] = [];
    const held: (() => void)[] = [];
    let later = false;
    const workspace = await openWorkspace((fake) => {
      fake.texts[CHAPTER] = { ...fake.texts[CHAPTER]!, body: "Base\nSecond", blocks: [
        { manuscript_block_id: BLOCK, text: "Base" }, { manuscript_block_id: SECOND_BLOCK, text: "Second" }] };
      fake.acceptEdits = true;
      suggestBlockEdit(fake);
      const first = fake.routes.get(READ)!;
      suggestBlockEdit(fake, { revision_id: R2 });
      const next = fake.routes.get(READ)!;
      const listed = fake.lists[CHAPTER]!;
      fake.routes.set(READ, async (init) => {
        if (!later) return first(init);
        await new Promise<void>((resolve) => { held.push(resolve); });
        return next(init);
      });
      fake.lists[CHAPTER] = listed;
      fake.routes.set(route, async (init) => {
        decided.push(/"proposal_revision_id":"([^"]+)"/.exec(String(init?.body))?.[1] ?? "no revision");
        const partition = { partition: { project_scope: { owner_user_id: OWNER, project_id: PROJECT } },
          session: { base_snapshot: { chapter_id: fake.currentChapter() } } };
        const key = new Headers(init?.headers).get("idempotency-key") ?? "";
        Reflect.deleteProperty(fake.lists, CHAPTER);
        if (control === "reject") return jsonResponse(await rejectionAnswer(String(init?.body), key, partition, PROPOSAL));
        const text = { ...fake.texts[CHAPTER]!, revision: ACCEPTED_REVISION, body: `${TEXT}\nSecond!`, blocks: [
          { manuscript_block_id: BLOCK, text: TEXT }, { manuscript_block_id: SECOND_BLOCK, text: "Second!" }] };
        fake.texts[CHAPTER] = text;
        return jsonResponse(await acceptanceAnswer(String(init?.body), key, partition, PROPOSAL, { kind: "applied",
          authoritative_commit_id: "018f0000-0000-7001-8000-0000002541f2",
          authoritative_revision: { revision_id: ACCEPTED_REVISION, body: text.body, blocks: text.blocks.map((block) =>
            ({ ...block, block_kind: "paragraph" })) } } as Parameters<typeof acceptanceAnswer>[4]));
      });
    });
    const { server } = workspace;
    const button = () => document.querySelector(`button[data-proposal-${control}]`);
    await expect.poll(button).not.toBeNull();
    // A Run revises the candidate, and the save of another paragraph reads the list and the Proposal again.
    later = true;
    server.lists[CHAPTER] = R2;
    await workspace.typeAtEnd("!");
    await expect.poll(() => server.answered.includes(AUTHOR_EDITS)).toBe(true);
    await expect.poll(() => held.length).toBe(1);
    await expect.poll(button).not.toBeNull();
    await applyTrustedInput({ operation: "pointer_down", selector: `button[data-proposal-${control}]` });
    await applyTrustedInput({ operation: "pointer_up" });
    await expect.poll(() => held.length).toBe(2);
    workspace.button(CHAPTER_B).click();
    await expect.poll(workspace.shown).toMatchObject({ title: server.texts[CHAPTER]!.title, alert: SWITCH_REFUSED });
    expect({ decided, card: document.querySelector(`.block-proposal`) }).toEqual({ decided: [], card: null });
    for (const release of held.splice(0)) release();
    await expect.poll(() => decided).toEqual([R2]);
    await expect.poll(() => workspace.shown().body).toBe(control === "accept" ? `${TEXT}\nSecond!` : "Base\nSecond!");
    // This fake gives no Editor Session on the Revision of an Acceptance, so only the 拒绝 goes on to the switch.
    if (control === "accept") return;
    await expect.poll(async () => {
      if (workspace.shown().title !== server.texts[CHAPTER_B]!.title) workspace.button(CHAPTER_B).click();
      await new Promise(requestAnimationFrame);
      return workspace.shown();
    }).toMatchObject({ title: server.texts[CHAPTER_B]!.title, body: server.texts[CHAPTER_B]!.body, editable: true });
  });
});
