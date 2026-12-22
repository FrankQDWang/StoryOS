import { beforeAll, describe, expect, it } from "vitest";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { CHANGED, CONDITION, ID, OTHER, R2, R3, ROUTE, TEXT, part, press, withCards, type View } from "./card-button-harness.ts";
import { AUTHOR_EDITS, CHAPTER_B, P, PROPOSAL, openWorkspace, suggestBlockEdit, useArrivalWorkspace }
  from "./chapter-arrival-harness.ts";
import { acceptanceAnswer, rejectionAnswer } from "./decision-answer-fixture.ts";
import { accepted, rejected } from "./decision-page-fake.ts";
import { SECOND_BLOCK, type Proposal } from "./proposal-display-harness.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// Part (b) of issue 2541: a click while the page does not have the current Proposal Revision shows its result at once,
// and the decision reads its Proposal one time before its command.

const NOT_SENT = "本次请求未能执行。";
const DECISIONS = ["accept", "reject", "withdraw"] as const;
const FIRST = proposalFixture.proposal.revision_id;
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
const views = new WeakMap<object, object>();
/** The snapshot of a controller whose save did not end. */
function unsaved<Snapshot extends { projection: object }>(snapshot: Snapshot): Snapshot {
  const made = views.get(snapshot) ?? { ...snapshot, projection: { ...snapshot.projection, save_state: "saving" } };
  views.set(snapshot, made);
  return made as Snapshot;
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
      view.fake.releaseLastRead();
      await expect.poll(view.fake.heldAnswers).toBe(1);
      expect({ reads: reads(), card: view.card(), decided: view.decided, routes: view.fake.commands.map(({ route }) => route) })
        .toEqual({ reads: 1, card: null, decided: [R2], routes: [ROUTE[control]] });
    });
  });

it.each([
  { name: "the head of the list", revision: R2 }, { name: "a later Revision that the decision read", revision: R3 },
])("keeps the result of a click when the display reads $name", async ({ revision }) => {
  await withCards("reject", async (view) => {
    await view.listAhead();
    await clickThatReads(view, "reject");
    view.fake.change((proposal) => ({ ...proposal, revision_id: revision }));
    view.fake.releaseLastRead();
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
      view.fake.releaseLastRead();
      await expect.poll(view.fake.heldAnswers).toBe(1);
      expect(view.decided).toEqual([R2]);
    });
  });

it.each(DECISIONS)("sends no %s for another text, and shows it with the sentence", async (control) => {
  await withCards(control, async (view) => {
    await view.listAhead("Another text.");
    await clickThatReads(view, control);
    view.fake.releaseLastRead();
    await notSent(view, CHANGED);
    view.fake.releaseProposalRead();
    await expect.poll(view.text).toBe("Another text.");
    expect(view.statuses()).toContain(CHANGED);
  });
});

it.each(DECISIONS)("sends no %s when its read fails, and reads one time", async (control) => {
  await withCards(control, async (view) => {
    await view.listAhead();
    const reads = await clickThatReads(view, control);
    view.fake.failProposalRead(true);
    const own = reads();
    view.fake.releaseLastRead();
    await notSent(view, NOT_SENT);
    expect(own).toBe(1);
    view.fake.failProposalRead(false);
    view.fake.releaseProposalRead();
    await expect.poll(() => view.card()?.getAttribute("data-proposal-revision-id")).toBe(R2);
    // The author can decide again.
    await press.mouse.down(control);
    await press.mouse.up();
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
    });
  });

it("sends a decision with a current read as before, with no read before it", async () => {
  await withCards("reject", async (view) => {
    const from = view.fake.requests.length;
    await press.mouse.down("reject");
    await press.mouse.up();
    await expect.poll(view.fake.heldAnswers).toBe(1);
    expect({ gets: view.fake.requests.slice(from).filter((item) => item.startsWith("GET")), decided: view.decided })
      .toEqual({ gets: [], decided: [FIRST] });
  });
});

it("shows the result of an Acceptance with the Proposal that the decision read", async () => {
  await withCards("accept", async (view) => {
    await view.listAhead();
    await clickThatReads(view, "accept");
    view.fake.releaseLastRead();
    await expect.poll(view.fake.heldAnswers).toBe(1);
    const from = view.fake.requests.length;
    view.fake.releaseAnswers();
    // The page goes on to its next list while each other read of the Proposal waits.
    await expect.poll(() => view.fake.requests.slice(from).some((item) => item.endsWith("/open-proposals"))).toBe(true);
  });
});

it("sends no 撤回 when the save fails", async () => {
  await withCards("withdraw", async (view) => {
    await press.mouse.down("withdraw");
    await press.mouse.up();
    await notSent(view, "请先保存候选文字。");
  }, undefined, { writing: (made) => ({ snapshot: () => unsaved(made.snapshot()) }) });
});

it("waits for the save before 撤回, and refuses it at an incomplete input", async () => {
  let save = () => {};
  const saved = new Promise<void>((resolve) => { save = resolve; });
  let incomplete = true;
  await withCards("withdraw", async (view) => {
    await press.mouse.down("withdraw");
    await press.mouse.up();
    await notSent(view, "请先完成当前输入。");
    incomplete = false;
    await press.mouse.down("withdraw");
    await press.mouse.up();
    await expect.poll(view.card).toBeNull();
    expect(view.fake.challengeKeys).toEqual([]);
    save();
    await expect.poll(view.fake.heldAnswers).toBe(1);
    expect(view.decided).toEqual([FIRST]);
  }, undefined, { writing: (made) => ({ hasIncompleteInput: () => incomplete,
    flush: async () => { await saved; return made.flush(); } }) });
});

const ended = ({ operations }: Proposal, at: number) => ({ operations: operations.map((operation, index) =>
  index === at ? { ...operation, resolution: "rejected", reservation_state: "resolved" } : operation) });
it.each([
  { name: "a Proposal that a Run withdrew", bundle: undefined, next: () => ({ closure: "withdrawn" }) },
  { name: "a part that ended", bundle: "atomic" as const, next: (proposal: Proposal) => ended(proposal, 1) },
  { name: "a pressed part that ended", bundle: "independent" as const, next: (proposal: Proposal) => ended(proposal, 0) },
  { name: "a new part", bundle: "atomic" as const, next: ({ operations }: Proposal) => ({ operations: [...operations,
    { ...part(operations[0]!, 2), manuscript_block_id: CONDITION }] }) },
  { name: "another text of another part", bundle: "atomic" as const, next: ({ operations }: Proposal) => ({ operations:
    operations.map((operation, index) => index === 1 ? { ...operation, candidate_text: "Another text." } : operation) }) },
  { name: "a validation that is not valid", bundle: undefined, next: () => ({ validation: "invalid" }) },
])("sends no 接受 for $name", async ({ bundle, next }) => {
  await withCards("accept", async (view) => {
    await view.listAhead(next);
    await press.mouse.down("accept");
    await press.mouse.up();
    await expect.poll(view.fake.heldProposalReads).toBe(2);
    expect({ button: view.button(), decided: view.decided }).toEqual({ button: null, decided: [] });
    view.fake.releaseLastRead();
    await notSent(view, CHANGED);
  }, bundle);
});

it("shows no sentence after the card of a closed Proposal is gone", async () => {
  await withCards("accept", async (view) => {
    await view.listAhead(() => ({ closure: "withdrawn" }));
    await clickThatReads(view, "accept");
    view.fake.releaseLastRead();
    await notSent(view, CHANGED);
    view.fake.releaseProposalRead();
    await view.closed();
    await expect.poll(() => ({ card: view.card(), statuses: view.statuses() })).toEqual({ card: null, statuses: "[]" });
  });
});

it("sends 接受 of one part when only another part changed", async () => {
  await withCards("accept", async (view) => {
    await view.listAhead(({ operations }) => ({ operations: operations.map((operation, index) => index === 1
      ? { ...operation, candidate_text: "Another text." } : operation) }));
    await press.mouse.down("accept");
    await press.mouse.up();
    await expect.poll(view.fake.heldProposalReads).toBe(2);
    view.fake.releaseLastRead();
    await expect.poll(view.fake.heldAnswers).toBe(1);
    expect(view.decided).toEqual([R2]);
  }, "independent");
});

it("starts no other decision and takes no input while a decision reads", async () => {
  await withCards("reject", async (view) => {
    await view.listAhead();
    await clickThatReads(view, "reject");
    await applyTrustedInput({ operation: "pointer_down", selector: `[data-proposal-id="${OTHER}"] button[data-proposal-reject]` });
    await applyTrustedInput({ operation: "pointer_up" });
    expect({ editable: view.dom.contentEditable, reads: view.fake.heldProposalReads() }).toEqual({ editable: "false", reads: 2 });
    view.fake.releaseLastRead();
    await expect.poll(view.fake.heldAnswers).toBe(1);
    expect({ decided: view.decided, other: view.card(OTHER) !== null }).toEqual({ decided: [R2], other: true });
  });
});

it.each([
  { name: "接受 that the Server refused", control: "accept" as const, answer: accepted("422"), earlier: "上次接受请求已被拒绝" },
  { name: "拒绝 that the Server refused", control: "reject" as const,
    answer: rejected({ kind: "refused", reason: "not_eligible" }), earlier: "此次拒绝未生效" },
])("shows the sentence of the current click, and not the one of an earlier $name", async ({ control, answer, earlier }) => {
  await withCards(control, async (view) => {
    await press.mouse.down(control);
    await press.mouse.up();
    await expect.poll(() => { view.fake.releaseAnswers(); return view.statuses(); }).toContain(earlier);
    await expect.poll(view.button).not.toBeNull();
    await press.mouse.down(control);
    await view.revise(ID, "Another text.");
    await press.mouse.up();
    await expect.poll(view.statuses).toContain(CHANGED);
    expect(view.statuses()).not.toContain(earlier);
    await view.settled();
    expect(view.decided).toEqual([FIRST]);
  }, undefined, { answers: [answer] });
});

it.each([["another", SECOND_BLOCK], ["the same", BLOCK]])(
  "keeps the buttons, and accepts, while a new Proposal of %s paragraph is not read", async (_name, block) => {
    await withCards("accept", async (view) => {
      view.fake.holdProposalRead();
      const base = proposalFixture.proposal as unknown as Proposal;
      const added = "018f0000-0000-7001-8000-0000002541e1";
      await view.opened({ ...base, proposal_id: added, revision_id: "018f0000-0000-7001-8000-0000002541e2",
        chapter_id: view.chapterId, manuscript_block_id: block, operations: base.operations.map((item) => ({ ...item,
          operation_id: "018f0000-0000-7001-8000-0000002541e3", manuscript_block_id: block, candidate_text: "New." })) });
      expect({ button: view.button() !== null, text: view.text() }).toEqual({ button: true, text: TEXT });
      await press.mouse.down("accept");
      await press.mouse.up();
      await expect.poll(view.fake.heldAnswers).toBe(1);
      expect(view.decided).toEqual([FIRST]);
    });
  });

describe("in the full workspace", () => {
  useArrivalWorkspace();
  const READ = `GET ${P}/proposals/${PROPOSAL}`;
  const ACCEPTED_REVISION = "018f0000-0000-7001-8000-0000002541f1";

  it.each(["accept", "reject"] as const)("ends %s after a switch to another Chapter while it reads", async (control) => {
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
    await expect.poll(workspace.ready).toMatchObject({ body: server.texts[CHAPTER_B]!.body, editable: true });
    await workspace.typeAtEnd("?");
    const typed = server.texts[CHAPTER_B]!.body;
    const editor = workspace.editor();
    for (const release of held.splice(0)) release();
    await expect.poll(() => decided).toEqual([R2]);
    await expect.poll(() => server.texts[CHAPTER_B]!.body).toBe(`${typed}?`);
    await expect.poll(workspace.saveState).toBe("saved");
    await expect.poll(workspace.runIdle).toBe(false);
    expect({ shown: workspace.shown(), accepted: server.texts[CHAPTER]!.revision === ACCEPTED_REVISION,
      failure: workspace.failure() }).toEqual({ shown: { title: server.texts[CHAPTER_B]!.title, body: `${typed}?`,
      editable: true, alert: undefined }, accepted: control === "accept", failure: "" });
    // The author keeps the caret, and types on.
    expect({ focus: document.activeElement === workspace.editor(), caret: getSelection()!.anchorOffset, same: editor === workspace.editor() })
      .toEqual({ focus: true, caret: typed.length + 1, same: true });
  });
});
