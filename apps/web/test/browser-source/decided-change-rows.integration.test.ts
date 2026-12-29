import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { CHAPTER_B, P, PROPOSAL, RETURN_C, SWITCH, UNDO } from "./chapter-arrival-harness.ts";
import { rejectionAnswer } from "./decision-answer-fixture.ts";
import { FIRST_PART, OTHER_PART, PROPOSAL_READ, RECOVERY, ROUTES, SESSION, TWO, cards, click, keyOf, open, reroute, useDecisionPage, withReturn, type Server }
  from "./decision-page.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";
import { shortLimits, undo } from "./undo-decision-page.ts";

// The row of a change in the conversation has no jump while the change has no card in the manuscript (#2657).
useDecisionPage();

const locations = [FIRST_PART, OTHER_PART].map(({ operation_id, manuscript_block_id, candidate_text }) => ({ ...RETURN_C,
  chapter_id: CHAPTER, manuscript_block_id, candidate_text, outcome: { ...RETURN_C.outcome, operation_id },
  current: { revision_id: RETURN_C.outcome.revision_id, generation: "1", validation: "valid", closure: "open", resolution: "pending",
    reservation_state: "unresolved" } }));
const openRows = (prepare: (server: Server) => void = () => {}, fields: object = {}) => open({ ...TWO, ...fields }, (server) => {
  server.undoEdits = true;
  withReturn(server, CHAPTER, locations);
  prepare(server);
});
/** Each row of a change: true when a click on it goes to the change. */
const jumps = () => [...document.querySelectorAll(".proposal-locations > p")].map((row) => row.querySelector("button svg") !== null);
const card = ({ operation_id }: { operation_id: string }) => `.block-proposal[data-proposal-operation-id="${operation_id}"]`;
const button = (control: "accept" | "reject", part = FIRST_PART) => `${card(part)} [data-proposal-${control}]`;

it.each(["applied", "rejected"])("shows no jump for a part that was %s before the load", async (resolution) => {
  await openRows((server) => {
    withReturn(server, CHAPTER, [{ ...locations[0]!, current: { ...locations[0]!.current, resolution, reservation_state: "resolved" } }, locations[1]!]);
  });
  await expect.poll(jumps).toEqual([false, true]);
});

// The next message put the Run into the history of the record, with the state of its changes at that time. A load reads the
// Run again, so the rows show the later decisions.
it.each([["拒绝", "rejected"], ["接受", "applied"], ["no decision", "pending"]] as const)(
  "shows the jumps of an earlier turn as the Server has them at a load after %s", async (_name, resolution) => {
    const earlier = "018f0000-0000-7001-8000-000000002657";
    let read = "";
    const { server } = await openRows((fake) => {
      const run = { ...fake.run!, run_id: earlier };
      // An Undo and a second decision make a later Revision (ADR 0157).
      const now = JSON.stringify(run).replaceAll('"resolution":"pending"', `"resolution":"${resolution}"`)
        .replaceAll(`"revision_id":"${RETURN_C.outcome.revision_id}","generation"`, '"revision_id":"018f0000-0000-7001-8000-000000002658","generation"');
      read = `GET ${P}/agent-runs/${earlier}`;
      fake.routes.set(read, () => jsonResponse(JSON.parse(now)));
      fake.run = { ...run, run_id: fake.run!.run_id, results: [], decision: { kind: "absent" } };
      const [key, stored] = Object.entries({ ...sessionStorage }).find(([name]) => name.startsWith("prose_request:"))!;
      const record = JSON.parse(String(stored)) as { conversationId: string };
      sessionStorage.setItem(key, JSON.stringify({ ...record, history: [{ requestId: "018f0000-0000-7001-8000-000000002659",
        chapterId: CHAPTER, conversationId: record.conversationId, runId: earlier, run, message: "Change two places.", status: "completed" }] }));
    });
    await expect.poll(() => server.answered.includes(read)).toBe(true);
    await expect.poll(jumps).toEqual(resolution === "pending" ? [true, true] : [false, false]);
  });

it.each(["accept", "reject"] as const)("takes the jump of a change away at the press of %s, and ⌘Z gives it back", async (control) => {
  const { server } = await openRows();
  await expect.poll(jumps).toEqual([true, true]);
  server.hold(ROUTES[control]);
  await click(button(control));
  expect(jumps()).toEqual([false, true]);
  await expect.poll(() => server.isHeld(ROUTES[control])).toBe(true);
  server.release(ROUTES[control]);
  await expect.poll(() => server.requests.filter((name) => name === PROPOSAL_READ).length).toBeGreaterThan(1);
  // The other part takes a decision again, so the page has the answer and the read after it.
  await expect.poll(() => [document.querySelector(card(FIRST_PART)), document.querySelector<HTMLButtonElement>(button(control, OTHER_PART))?.disabled])
    .toEqual([null, false]);
  expect(jumps()).toEqual([false, true]);
  await undo();
  await expect.poll(() => server.requests.includes(UNDO)).toBe(true);
  await expect.poll(jumps).toEqual([true, true]);
  // The Undo made a later Revision, and the row goes to the change. The first read of the jump has no answer.
  shortLimits();
  let left = 1;
  server.silent = (name) => name === PROPOSAL_READ && left-- > 0;
  await click(`[data-proposal-location="${FIRST_PART.operation_id}"]`);
  await expect.poll(() => document.querySelector<HTMLElement>(card(FIRST_PART))?.dataset.proposalFocused).toBe("true");
  expect(document.querySelector(card(FIRST_PART))!.contains(window.getSelection()!.anchorNode)).toBe(true);
});

it("gives no jump back when the Server gives the change to a new Proposal", async () => {
  await openRows();
  await click(button("accept"));
  await expect.poll(() => document.querySelector<HTMLButtonElement>(button("accept", OTHER_PART))?.disabled).toBe(false);
  await click(button("accept", OTHER_PART));
  await expect.poll(cards).toEqual([]);
  await undo();
  await expect.poll(() => [cards(), jumps()]).toEqual([[OTHER_PART.operation_id], [false, true]]);
  await undo();
  await expect.poll(() => document.querySelector<HTMLButtonElement>(button("accept"))?.disabled).toBe(false);
  expect(jumps()).toEqual([false, true]);
});

it("keeps the row of a rejected change with no jump in another Chapter", async () => {
  await openRows();
  await expect.poll(jumps).toEqual([true, true]);
  await click(button("reject"));
  await userEvent.click(document.querySelector(`[data-chapter-id="${CHAPTER_B}"]`)!);
  await expect.poll(() => document.querySelector("[data-manuscript-editor]")?.textContent).toContain("Beta");
  expect(jumps()).toEqual([false, true]);
});

it("gives the jump of a change back when the Server refuses its 拒绝", async () => {
  const { server } = await openRows((server) => {
    reroute(server, ROUTES.reject, async (_before, init) => jsonResponse(await rejectionAnswer(String(init?.body), keyOf(init), SESSION, PROPOSAL,
      { kind: "refused", reason: "stale_proposal_revision" })));
  });
  await expect.poll(jumps).toEqual([true, true]);
  const check = `GET ${P}/chapters/${CHAPTER}`;
  server.hold(check);
  await click(button("reject"));
  // The arrow comes back with the card, and not after the check of the text.
  await expect.poll(() => server.isHeld(check)).toBe(true);
  expect(jumps()).toEqual([true, true]);
  server.release(check);
  await expect.poll(() => document.querySelector(button("reject"))).not.toBeNull();
});

it("gives the jumps back in another Chapter when the Server refuses the 撤回", async () => {
  const { server, button: chapter, ready } = await openRows((fake) => {
    reroute(fake, ROUTES.withdraw, () => jsonResponse({ schema_id: "storyos.problem.v1", code: "command_not_applied", message: "No." }, 422));
  }, RECOVERY);
  await expect.poll(jumps).toEqual([true, true]);
  server.hold(ROUTES.withdraw);
  await click("[data-proposal-withdraw]");
  expect(jumps()).toEqual([false, false]);
  await userEvent.click(chapter(CHAPTER_B));
  await expect.poll(() => [ready().title, "arriving" in ready(), ready().editable]).toEqual(["Chapter B", false, true]);
  expect(jumps()).toEqual([false, false]);
  server.release(ROUTES.withdraw);
  await expect.poll(jumps).toEqual([true, true]);
});

it.each(["before", "after"])("tells until the next letter that a change went %s the open of its Chapter at a jump", async (when) => {
  let gone = false;
  const page = await openRows((server) => {
    reroute(server, PROPOSAL_READ, async (before, init) => {
      const answer = await (await before(init)).json() as { proposal: object };
      return jsonResponse(gone ? { ...answer, proposal: { ...answer.proposal, closure: "withdrawn" } } : answer);
    });
  });
  await expect.poll(jumps).toEqual([true, true]);
  await userEvent.click(page.button(CHAPTER_B));
  await expect.poll(() => [page.shown().title, page.shown().editable]).toEqual(["Chapter B", true]);
  gone = when === "before";
  if (!gone) page.server.hold(SWITCH);
  await click(`[data-proposal-location="${FIRST_PART.operation_id}"]`);
  if (!gone) {
    await expect.poll(() => page.server.isHeld(SWITCH)).toBe(true);
    gone = true;
    page.server.release(SWITCH);
  }
  const [title, chapter] = when === "before" ? ["Chapter B", CHAPTER_B] : ["Chapter A", CHAPTER];
  await expect.poll(() => [page.shown().alert, page.shown().title, page.shown().editable]).toEqual(["候选位置已变化，请检查本次结果。", title, true]);
  await page.typeAtEnd("x", chapter);
  await expect.poll(() => page.shown().alert).toBeUndefined();
});
