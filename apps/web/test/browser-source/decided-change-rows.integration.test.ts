import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { CHAPTER_B, P, PROPOSAL, RETURN_C, SWITCH, UNDO, openProposals, openWorkspace } from "./chapter-arrival-harness.ts";
import { rejectionAnswer } from "./decision-answer-fixture.ts";
import { FIRST_PART, OTHER_PART, PROPOSAL_READ, RECOVERY, ROUTES, SESSION, TWO, cards, click, keyOf, open, reroute, suggest, useDecisionPage, withReturn, type Server }
  from "./decision-page.ts";
import { frames } from "./frames.ts";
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

/** The stored record has the turn of the changes before its last turn, with the state of the changes at the last message. */
const EARLIER = "018f0000-0000-7001-8000-000000002657";
function earlierTurn(server: Server, chapterId = CHAPTER) {
  const run = { ...JSON.parse(JSON.stringify(server.run).replaceAll(`"chapter_id":"${CHAPTER}"`, `"chapter_id":"${chapterId}"`)) as typeof server.run,
    run_id: EARLIER };
  server.run = { ...server.run!, results: [], decision: { kind: "absent" } };
  const [key, stored] = Object.entries({ ...sessionStorage }).find(([name]) => name.startsWith("prose_request:"))!;
  const record = JSON.parse(String(stored)) as { conversationId: string };
  sessionStorage.setItem(key, JSON.stringify({ ...record, history: [{ requestId: "018f0000-0000-7001-8000-000000002659",
    chapterId: CHAPTER, conversationId: record.conversationId, runId: EARLIER, run, message: "Change two places.", status: "completed" }] }));
}
/** The page of `openRows`, also when it shows no card. */
const openPage = (prepare: (server: Server) => void) => openWorkspace((server) => {
  suggest(server, TWO);
  withReturn(server, CHAPTER, locations);
  prepare(server);
});
/** The Server has no open suggestion. */
const noSuggestion = (server: Server) => { server.lists = {}; server.derived.length = 0; };
const LIST = openProposals(CHAPTER);

it("shows the jumps of an earlier turn after a load by the list of the open suggestions, with no read of its Run", async () => {
  const { server } = await openPage((fake) => {
    earlierTurn(fake);
    noSuggestion(fake);
    fake.hold(LIST);
  });
  // The stored state counts until the list has its answer.
  await expect.poll(jumps).toEqual([true, true]);
  await expect.poll(() => server.isHeld(LIST)).toBe(true);
  server.release(LIST);
  await expect.poll(jumps).toEqual([false, false]);
  expect(server.requests.filter((name) => name.includes(EARLIER))).toEqual([]);
});

it.each<[string, (server: Server) => void]>([
  ["has the suggestion", () => {}],
  ["is cut", (server) => { noSuggestion(server); server.truncated = true; }],
  ["fails", (server) => { noSuggestion(server); server.refuse.add(LIST); }],
])("keeps the jumps of an earlier turn after a load when the list %s", async (_name, prepare) => {
  const { server } = await openPage((fake) => {
    earlierTurn(fake);
    prepare(fake);
  });
  await expect.poll(jumps).toEqual([true, true]);
  await expect.poll(() => server.answered.includes(LIST)).toBe(true);
  await frames(5);
  expect(jumps()).toEqual([true, true]);
});

it("takes the jumps of an earlier turn into another Chapter away when the author opens that Chapter", async () => {
  const page = await openPage((server) => {
    earlierTurn(server, CHAPTER_B);
    noSuggestion(server);
  });
  await expect.poll(() => page.server.answered.includes(LIST)).toBe(true);
  await expect.poll(jumps).toEqual([true, true]);
  await userEvent.click(page.button(CHAPTER_B));
  await expect.poll(() => page.shown().title).toBe("Chapter B");
  await expect.poll(jumps).toEqual([false, false]);
});

it("keeps the jumps of a suggestion that the list does not have yet, also after the next message", async () => {
  const { server } = await openPage((fake) => {
    noSuggestion(fake);
    fake.acceptRuns = true;
  });
  await expect.poll(() => server.answered.includes(LIST)).toBe(true);
  await expect.poll(jumps).toEqual([true, true]);
  await userEvent.fill(document.querySelector('[name="assistant-message"]')!, "Go on.");
  await click(".composer button.send-button");
  await expect.poll(() => document.querySelectorAll("[data-assistant-history-run] .proposal-locations > p").length).toBe(2);
  await frames(5);
  expect(jumps().slice(0, 2)).toEqual([true, true]);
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

// Issue 2641: a later message with no reference gives the first suggestion of the earlier turn a new version.
it("shows the new version in the card and gives the rows of the two turns a jump to it", async () => {
  const run = "018f0000-0000-7001-8000-000000264101";
  const revision = "018f0000-0000-7001-8000-000000264102";
  const text = "First again.";
  const { server } = await openRows((fake) => {
    fake.acceptRuns = true;
    fake.admitRuns = true;
    fake.runIds = [run];
  });
  const shown = (part: typeof FIRST_PART) => document.querySelector(`${card(part)} .block-proposal-text`)?.textContent;
  await expect.poll(() => [shown(FIRST_PART), shown(OTHER_PART)]).toEqual([FIRST_PART.candidate_text, OTHER_PART.candidate_text]);
  await userEvent.fill(document.querySelector('[name="assistant-message"]')!, "Another version of the first one.");
  await click(".composer button.send-button");
  await expect.poll(() => server.watch.open).toBe(1);
  const read = server.routes.get(PROPOSAL_READ)!;
  server.routes.set(PROPOSAL_READ, async (init) => {
    const answer = await (await read(init)).json() as { proposal: { operations: { operation_id: string }[] } };
    return jsonResponse({ ...answer, proposal: { ...answer.proposal, revision_id: revision, candidate_text: text,
      operations: answer.proposal.operations.map((operation) => operation.operation_id === FIRST_PART.operation_id
        ? { ...operation, candidate_text: text } : operation) } });
  });
  server.lists[CHAPTER] = revision;
  const decision = "018f0000-0000-7001-8000-000000264103";
  const revised = [{ ...locations[0]!, candidate_text: text, outcome: { ...locations[0]!.outcome, kind: "revised",
    revision_id: revision, prior_revision_id: RETURN_C.outcome.revision_id }, current: { ...locations[0]!.current, revision_id: revision } }];
  server.run = { ...server.run!, status: "completed",
    results: [{ kind: "proposal", decision_id: decision, proposal_id: PROPOSAL, locations: revised }],
    decision: { kind: "prose_change", decision_id: decision, selected: true, text: "A new version.", producer_input: "[]",
      locations: revised, continuation: { kind: "absent" }, authoritative: false, opened_proposal: { kind: "present", proposal_id: PROPOSAL } } };
  server.watch.last.send(server.run);

  await expect.poll(() => [shown(FIRST_PART), shown(OTHER_PART)]).toEqual([text, OTHER_PART.candidate_text]);
  await expect.poll(jumps).toEqual([true, true, true]);
  // The row of the earlier turn goes to the paragraph with the new version.
  await click(`[data-assistant-history-run] [data-proposal-location="${FIRST_PART.operation_id}"]`);
  await expect.poll(() => document.querySelector<HTMLElement>(card(FIRST_PART))?.dataset.proposalFocused).toBe("true");
});
