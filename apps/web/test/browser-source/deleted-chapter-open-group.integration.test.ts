// Issue 2211: another Editor Session deletes the Chapter (Chapter A) of a Journal group that is not closed. When the page
// opens the Editor Session again, the tree read tells it of the deletion, and the Journal closes the group and each
// follower of it and keeps their text in the recovery list. A group label is `<first>-<last>:<Chapter>:<settlement>`,
// and "session N" is the Nth Editor Session that the fake created.
import { expect, it } from "vitest";

import { REMOVED_CHAPTER_SENTENCE } from "../../src/local-recovery-panel.tsx";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { AUTHOR_EDITS, P, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse, requestResult } from "./scenario.ts";

useArrivalWorkspace();

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type Row = Record<string, unknown>;

/** The Editor Session of the tab, and the groups and the working records of each Journal partition. */
async function journal(workspace: Workspace) {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(workspace.journal);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const transaction = database.transaction(["partitions", "intents", "submission_groups"]);
  const [partitions, records, groups] = await Promise.all(["partitions", "intents", "submission_groups"]
    .map((store) => requestResult(transaction.objectStore(store).getAll()))) as [Row[], Row[], Row[]];
  database.close();
  const active = sessionStorage.getItem(`active_session:${OWNER}:${PROJECT}`);
  const sessions = workspace.server.sessionIds();
  const label = (id: unknown) => `session ${sessions.indexOf(String(id)) + 1}`;
  return { active: active === null ? null : label(active), partitions: partitions.map((partition) => {
    const id = partition.journal_partition_id;
    const own = (row: Row) => row.journal_partition_id === id;
    return { session: label(partition.editor_session_id),
      records: records.filter((record) => own(record) && record.working_set_partition_id !== undefined).length,
      groups: groups.filter((group) => own(group) && group.working_set_partition_id !== undefined).map((group) => {
        const range = group.covered_sequence_range as { first: number; last: number };
        const settlement = group.settlement as { kind: string; effect?: { kind: string } };
        const chapter = (group.frozen_request_body as { chapter_id: string }).chapter_id === CHAPTER ? "A" : "other";
        return `${range.first}-${range.last}:${chapter}:${settlement.effect?.kind ?? settlement.kind}`;
      }) };
  }) };
}

type Screen = { title: string; body: string; editable: boolean; state: string; failure: string; recovery: string[] };

const screen = (workspace: Workspace) => ({ ...workspace.ready(), state: workspace.saveState(),
  failure: workspace.failure(), recovery: [...workspace.page().querySelectorAll("[data-local-recovery-text]")]
    .map((text) => text.textContent) });
const shown = (title: string, body: string, state = "saved", failure = "", recovery: string[] = []): Screen =>
  ({ title, body, editable: state === "saved" || state === "saving", state, failure, recovery });
/** The screen and the Journal, after the recovery list shows `texts` texts. */
const state = async (workspace: Workspace, texts = 1) => {
  await expect.poll(() => screen(workspace).recovery.length).toBe(texts);
  return { screen: screen(workspace), journal: await journal(workspace) };
};
const one = (records: number, ...groups: string[]) =>
  ({ active: "session 1", partitions: [{ session: "session 1", records, groups }] });
const settles = (workspace: Workspace) => expect.poll(() =>
  ["saved", "needs_attention"].includes(workspace.saveState() ?? ""), { timeout: 10_000 }).toBe(true);
const ATTENTION = "Author Edit requires attention";

/** Deletes Chapter A in another Editor Session, loads the tab again, and types two batches of three inputs. */
async function deleteReloadAndType(workspace: Workspace, texts = 1, real = false) {
  workspace.server.deleteElsewhere(CHAPTER);
  await workspace.reload(real);
  await expect.poll(() => workspace.ready().title).toBe("Chapter B");
  const opened = await state(workspace, texts);
  const batches = [];
  for (const batch of ["xyz", "uvw"]) {
    for (const text of batch) await workspace.typeAtEnd(text);
    await settles(workspace);
    batches.push(await state(workspace, texts));
  }
  return { opened, batches };
}

/**
 * The state after the deletion, the reload, and two batches: the groups `groups` of Chapter A are closed, their text is
 * in the recovery list, and they leave the working set at the first input after the reload (#2233).
 */
const closes = (text: string, groups: string[]) => {
  const first = groups.length > 1 ? Number(groups.at(-1)!.split("-")[1]!.split(":")[0]) : 1;
  const range = (offset: number) => `${first + offset}-${first + offset + 2}:other:applied_receipt_settled`;
  return {
    opened: { screen: shown("Chapter B", "Beta", "saved", "", [text]), journal: one(first, ...groups) },
    batches: [{ screen: shown("Chapter B", "Betaxyz", "saved", "", [text]), journal: one(3, range(1)) },
      { screen: shown("Chapter B", "Betaxyzuvw", "saved", "", [text]), journal: one(3, range(4)) }] };
};

const writer = (server: Workspace["server"]) => { Object.assign(server, { sessionBases: true, acceptEdits: true }); };
const creations = (workspace: Workspace) =>
  workspace.server.requests.filter((name) => name === `POST ${P}/editor-sessions`).length;

/**
 * Another Editor Session saves an edit of Chapter A first, so the Server refuses the edit of this tab on its stale head.
 * With `beforeCatchUp`, the deletion comes after the conflict and before the catch-up reads the Project and the Editor
 * Session. It gives the state after the catch-up.
 */
async function conflict(workspace: Workspace, beforeCatchUp: boolean) {
  const sessionRead = `GET ${P}/editor-sessions/${workspace.server.sessionIds()[0]}`;
  if (beforeCatchUp) {
    workspace.server.hold(sessionRead);
    workspace.server.hold(`GET ${P}`);
  }
  workspace.server.editElsewhere(CHAPTER);
  await workspace.typeAtEnd("!");
  if (beforeCatchUp) {
    await expect.poll(() => workspace.server.isHeld(sessionRead) && workspace.server.isHeld(`GET ${P}`),
      { timeout: 10_000 }).toBe(true);
    // The early read of Chapter A of the catch-up answers before the deletion.
    await expect.poll(() => workspace.server.answered.filter((name) => name === `GET ${P}/chapters/${CHAPTER}`).length)
      .toBe(2);
    workspace.server.deleteElsewhere(CHAPTER);
    workspace.server.release(`GET ${P}`);
    workspace.server.release(sessionRead);
    await expect.poll(() => workspace.ready().title, { timeout: 10_000 }).toBe("Chapter B");
  } else {
    await expect.poll(() => workspace.server.editRequests.length, { timeout: 10_000 }).toBe(2);
  }
  await settles(workspace);
  return { creations: creations(workspace), ...await state(workspace, beforeCatchUp ? 1 : 0) };
}

it("moves a conflicted group out of the tab when the catch-up opens a new Editor Session before the deletion", async () => {
  const workspace = await openWorkspace(writer);
  const caughtUp = await conflict(workspace, false);
  const after = await deleteReloadAndType(workspace, 0);
  const old = { session: "session 1", records: 1, groups: ["1-1:A:conflicted"] };
  const tab = (records: number, ...groups: string[]) =>
    ({ active: "session 2", partitions: [old, { session: "session 2", records, groups }] });
  // The catch-up creates Editor Session 2 and saves the text of the group there. The other text of the other Editor
  // Session is overwritten, as ADR 0107 says.
  expect({ caughtUp, ...after }).toEqual({
    caughtUp: { creations: 2, screen: shown("Chapter A", "Base!"), journal: tab(1, "2-2:A:applied_receipt_settled") },
    opened: { screen: shown("Chapter B", "Beta"), journal: tab(1, "2-2:A:applied_receipt_settled") },
    batches: [{ screen: shown("Chapter B", "Betaxyz"), journal: tab(3, "3-5:other:applied_receipt_settled") },
      { screen: shown("Chapter B", "Betaxyzuvw"), journal: tab(3, "6-8:other:applied_receipt_settled") }] });
}, 60_000);

it("closes a conflicted group when the deletion comes before the catch-up reads the Editor Session", async () => {
  const workspace = await openWorkspace(writer);
  const caughtUp = await conflict(workspace, true);
  await workspace.reload();
  const opened = await state(workspace);
  const batches = [];
  for (const batch of ["xyz", "uvw"]) {
    for (const text of batch) await workspace.typeAtEnd(text);
    await settles(workspace);
    batches.push(await state(workspace));
  }
  // The catch-up keeps Editor Session 1, whose base the deletion moved to Chapter B.
  expect({ caughtUp, opened, batches }).toEqual({
    caughtUp: { creations: 1, screen: shown("Chapter B", "Beta", "saved", "", ["Base!"]),
      journal: one(1, "1-1:A:conflicted") },
    ...closes("Base!", ["1-1:A:conflicted"]) });
}, 60_000);

it("closes an outcome_query_rejected_no_admission group after its Challenge expired", async () => {
  const workspace = await openWorkspace((server) => {
    writer(server);
    server.refuse.add(AUTHOR_EDITS);
  });
  // The Author Edit does not arrive, and the read of its outcome gets no answer.
  await workspace.typeAtEnd("!");
  await expect.poll(() => workspace.server.requests.some((name) => name.includes("author-edit-outcomes")),
    { timeout: 10_000 }).toBe(true);
  const unknown = screen(workspace);
  workspace.server.outcomes = "rejected";
  workspace.server.refuse.delete(AUTHOR_EDITS);
  const after = await deleteReloadAndType(workspace, 1, true);
  const sent = workspace.server.requests.filter((name) => name === AUTHOR_EDITS).length;
  // The lost Author Edit and the Author Edit of each batch.
  expect({ unknown, ...after, sent }).toEqual({
    unknown: shown("Chapter A", "Base!", "saving"),
    ...closes("Base!", ["1-1:A:outcome_query_rejected_no_admission"]), sent: 3 });
}, 60_000);

const problem = (status: number, code: string) => () => jsonResponse({ schema_id: "storyos.problem.v1", code, message: code }, status);
/** The answers of the close, and the settlement that the answer gives. */
const CLOSES: Record<string, readonly [answer: Workspace["server"]["closeAnswer"], settlement?: string]> = {
  "the proof": [undefined, "outcome_query_rejected_no_admission"],
  "the refusal of the save": [undefined, "refused"],
  // The Editor Session no longer has a base with the text, so the group settles with no installed base, and the tab leaves.
  "the save as done": [undefined, "applied_receipt_settled"],
  "404": [problem(404, "resource_unavailable")],
  "409": [problem(409, "idempotency_binding_conflict")],
  "429": [problem(429, "challenge_rate_limited")],
  "503": [problem(503, "challenge_store_unavailable")],
  "no answer": [() => { throw new TypeError("Failed to fetch"); }],
  "no answer in time": [() => new Promise(() => {})],
  "an open Admission": [async (outcome) => jsonResponse({ ...await (await outcome()).json() as object, outcome: {
    outcome_kind: "still_unknown", observation: { observation_kind: "admission_committed",
      command_id: "018f0000-0000-7001-8000-000000262801", author_command_admission_id: "018f0000-0000-7001-8000-000000262802",
      reconciliation_required: true } } })],
};
// ADR 0160: only an answer that settles the group gives its text the row of the removed Chapter, and a saved text gets none.
// After each other answer, the tab leaves the Editor Session, and the text is in the list with no proof.
it.each(Object.keys(CLOSES))("closes the key of a lost save before its text goes to the list, with %s of the close", async (name) => {
  const workspace = await openWorkspace((server) => {
    writer(server);
    if (name === "the refusal of the save") server.editRefusal = "invalid_selection";
    if (name.includes("the save")) Object.assign(server, { lostEdits: 1, hidesOutcomes: true });
    else server.refuse.add(AUTHOR_EDITS);
  });
  const { server } = workspace;
  await workspace.typeAtEnd("!");
  await expect.poll(() => server.requests.some((request) => request.includes("author-edit-outcomes"))).toBe(true);
  const [answer, settlement] = CLOSES[name]!;
  server.closeAnswer = answer;
  server.refuse.delete(AUTHOR_EDITS);
  server.deleteElsewhere(CHAPTER);
  await workspace.reload(true);
  await expect.poll(() => workspace.ready().title).toBe("Chapter B");
  const saved = name === "the save as done";
  const old = { session: "session 1", records: 1, groups: [`1-1:A:${settlement ?? "unsettled"}`] };
  expect(await state(workspace, saved ? 0 : 1)).toEqual({ screen: shown("Chapter B", "Beta", "saved", "", saved ? [] : ["Base!"]),
    journal: settlement !== undefined && !saved ? { active: "session 1", partitions: [old] }
      : { active: "session 2", partitions: [old, { session: "session 2", records: 0, groups: [] }] } });
  expect(workspace.page().querySelector("[data-local-recovery]")?.textContent?.includes(REMOVED_CHAPTER_SENTENCE) ?? false)
    .toBe(settlement !== undefined && !saved);
  expect(server.requests.filter((request) => request === `POST ${P}/manuscript/author-edit-outcomes/${server.saveKeys[0]!}/close`).length).toBe(1);
  expect(server.saveKeys.length).toBe(1);
}, 60_000);

it("closes an outcome_query_requires_reconfirmation group that the author did not keep", async () => {
  const workspace = await openWorkspace((server) => {
    writer(server);
    server.reconfirmEdits = true;
  });
  await workspace.typeAtEnd("!");
  await expect.poll(workspace.saveState, { timeout: 10_000 }).toBe("needs_attention");
  workspace.server.reconfirmEdits = false;
  const settled = await state(workspace);
  const after = await deleteReloadAndType(workspace);
  // After the reload, the recovery list shows the text one time, in the row of the removed Chapter.
  expect({ settled, ...after }).toEqual({
    settled: { screen: shown("Chapter A", "Base!", "needs_attention", ATTENTION, ["Base!"]),
      journal: one(1, "1-1:A:outcome_query_requires_reconfirmation") },
    ...closes("Base!", ["1-1:A:outcome_query_requires_reconfirmation"]) });
  expect(workspace.page().querySelector("[data-local-recovery] article p")?.textContent)
    .toBe(`正文修改 · ${REMOVED_CHAPTER_SENTENCE}`);
}, 60_000);

it("keeps an outcome_query_requires_reconfirmation group that the author kept when its Chapter is removed", async () => {
  const workspace = await openWorkspace((server) => {
    writer(server);
    server.reconfirmEdits = true;
  });
  await workspace.typeAtEnd("!");
  await expect.poll(workspace.saveState, { timeout: 10_000 }).toBe("needs_attention");
  workspace.server.reconfirmEdits = false;
  await state(workspace);
  (workspace.page().querySelector("[data-local-recovery-continue]") as HTMLButtonElement).click();
  await expect.poll(() => workspace.page().querySelector("[data-local-recovery-continue]")).toBeNull();
  const after = await deleteReloadAndType(workspace);
  // The recovery list shows the kept text one time. The kept group stays alone in its Session, and the tab goes on in a
  // new one, because no Chapter can show a group whose result is not known (#2606).
  const old = { session: "session 1", records: 1, groups: ["1-1:A:outcome_query_requires_reconfirmation"] };
  const tab = (records: number, ...groups: string[]) =>
    ({ active: "session 2", partitions: [old, { session: "session 2", records, groups }] });
  const last = { screen: shown("Chapter B", "Betaxyzuvw", "saved", "", ["Base!"]),
    journal: tab(3, "5-7:other:applied_receipt_settled") };
  expect(after).toEqual({
    opened: { screen: shown("Chapter B", "Beta", "saved", "", ["Base!"]), journal: tab(0) },
    batches: [{ screen: shown("Chapter B", "Betaxyz", "saved", "", ["Base!"]),
      journal: tab(3, "2-4:other:applied_receipt_settled") }, last] });
  await workspace.reload();
  expect(await state(workspace)).toEqual(last);
}, 60_000);

it("closes a no_effect follower group of a Challenge wait with its group", async () => {
  const workspace = await openWorkspace(writer);
  // The first Challenge has a rate limit. During the wait, the author types "x" and removes it again.
  workspace.server.limited = true;
  await workspace.typeAtEnd("!?");
  await expect.poll(() => workspace.waits.length, { timeout: 10_000 }).toBe(1);
  await workspace.typeAtEnd("x");
  await applyTrustedInput({ operation: "backspace" });
  await expect.poll(async () => (await journal(workspace)).partitions[0]!.records, { timeout: 10_000 }).toBe(3);
  workspace.waits[0]!();
  await expect.poll(() => workspace.server.editRequests.length, { timeout: 10_000 }).toBe(2);
  await settles(workspace);
  const settled = await state(workspace, 0);
  const after = await deleteReloadAndType(workspace);
  const groups = ["1-1:A:applied_receipt_settled", "2-3:A:no_effect"];
  const closed = closes("Base!?", groups);
  // The first group and its closed follower leave the working set at the first input after the reload (#2233).
  expect({ settled, ...after }).toEqual({
    settled: { screen: shown("Chapter A", "Base!?"), journal: one(3, ...groups) }, ...closed });
}, 60_000);

it("closes a conflicted follower group of a Challenge wait when the deletion comes before the catch-up",
  async () => {
    const workspace = await openWorkspace(writer);
    const sessionRead = `GET ${P}/editor-sessions/${workspace.server.sessionIds()[0]}`;
    workspace.server.limited = true;
    await workspace.typeAtEnd("!?");
    await expect.poll(() => workspace.waits.length, { timeout: 10_000 }).toBe(1);
    await workspace.typeAtEnd("x");
    await expect.poll(async () => (await journal(workspace)).partitions[0]!.records, { timeout: 10_000 }).toBe(2);
    workspace.server.hold(sessionRead);
    workspace.server.hold(`GET ${P}`);
    workspace.server.hold(AUTHOR_EDITS);
    workspace.waits[0]!();
    // The first group applies. Another Editor Session saves an edit of Chapter A before the follower group arrives.
    await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS), { timeout: 10_000 }).toBe(true);
    workspace.server.release(AUTHOR_EDITS);
    await expect.poll(() => workspace.server.editRequests.length, { timeout: 10_000 }).toBe(1);
    workspace.server.editElsewhere(CHAPTER);
    await expect.poll(() => workspace.server.isHeld(sessionRead) && workspace.server.isHeld(`GET ${P}`),
      { timeout: 10_000 }).toBe(true);
    workspace.server.deleteElsewhere(CHAPTER);
    workspace.server.release(`GET ${P}`);
    workspace.server.release(sessionRead);
    await expect.poll(() => workspace.ready().title, { timeout: 10_000 }).toBe("Chapter B");
    const caughtUp = await state(workspace);
    await workspace.reload();
    const opened = await state(workspace);
    for (const text of "yz") await workspace.typeAtEnd(text);
    await settles(workspace);
    const groups = ["1-1:A:applied_receipt_settled", "2-2:A:conflicted"];
    const closed = shown("Chapter B", "Beta", "saved", "", ["Base!?x"]);
    expect({ caughtUp, opened, typed: await state(workspace), creations: creations(workspace) }).toEqual({
      caughtUp: { screen: closed, journal: one(2, ...groups) },
      opened: { screen: closed, journal: one(2, ...groups) },
      typed: { screen: { ...closed, body: "Betayz" }, journal: one(4, ...groups, "3-4:other:applied_receipt_settled") },
      creations: 1 });
  }, 60_000);

it("closes a follower that no group covers when its conflicted group is in a removed Chapter", async () => {
  const workspace = await openWorkspace(writer);
  const sessionRead = `GET ${P}/editor-sessions/${workspace.server.sessionIds()[0]}`;
  workspace.server.limited = true;
  await workspace.typeAtEnd("!?");
  await expect.poll(() => workspace.waits.length, { timeout: 10_000 }).toBe(1);
  await workspace.typeAtEnd("x");
  await expect.poll(async () => (await journal(workspace)).partitions[0]!.records, { timeout: 10_000 }).toBe(2);
  // Another Editor Session saves an edit of Chapter A, so the first group is conflicted, and no group covers "x".
  workspace.server.editElsewhere(CHAPTER);
  workspace.server.hold(sessionRead);
  workspace.server.hold(`GET ${P}`);
  workspace.waits[0]!();
  await expect.poll(() => workspace.server.isHeld(sessionRead) && workspace.server.isHeld(`GET ${P}`),
    { timeout: 10_000 }).toBe(true);
  workspace.server.deleteElsewhere(CHAPTER);
  workspace.server.release(`GET ${P}`);
  workspace.server.release(sessionRead);
  await expect.poll(() => workspace.ready().title, { timeout: 10_000 }).toBe("Chapter B");
  await settles(workspace);
  const caughtUp = await state(workspace);
  await workspace.reload();
  const opened = await state(workspace);
  const batches = [];
  for (const batch of ["yz", "uvw"]) {
    for (const text of batch) await workspace.typeAtEnd(text);
    await settles(workspace);
    batches.push(await state(workspace));
  }
  const closed = shown("Chapter B", "Beta", "saved", "", ["Base!?x"]);
  expect({ caughtUp, opened, batches }).toEqual({
    caughtUp: { screen: closed, journal: one(2, "1-1:A:conflicted") },
    opened: { screen: closed, journal: one(2, "1-1:A:conflicted") },
    // The closed group leaves at the first input after the reload (#2233). The record that no group covers cannot end
    // the prefix, so it leaves with the collected group after it.
    batches: [{ screen: { ...closed, body: "Betayz" }, journal: one(3, "3-4:other:applied_receipt_settled") },
    { screen: { ...closed, body: "Betayzuvw" }, journal: one(3, "5-7:other:applied_receipt_settled") }] });
}, 60_000);
