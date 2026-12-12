// The first step of issue 2211: for each settlement of a Journal group that is not closed, the state after another
// Editor Session deletes the Chapter of the group (Chapter A) and the tab loads again. Each test asserts the behavior of
// today. A group label is `<first>-<last>:<Chapter>:<settlement>`, and "session N" is the Nth Editor Session that the
// fake created.
import { expect, it } from "vitest";

import { applyTrustedInput } from "../support/browser-command-client.ts";
import { AUTHOR_EDITS, P, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { CHAPTER, OWNER, PROJECT, requestResult } from "./scenario.ts";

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
const state = async (workspace: Workspace) => ({ screen: screen(workspace), journal: await journal(workspace) });
const one = (records: number, ...groups: string[]) =>
  ({ active: "session 1", partitions: [{ session: "session 1", records, groups }] });
const settles = (workspace: Workspace) => expect.poll(() =>
  ["saved", "needs_attention"].includes(workspace.saveState() ?? ""), { timeout: 10_000 }).toBe(true);
const STOPPED = "One pending Author Edit is required";
const ATTENTION = "Author Edit requires attention";

/** Deletes Chapter A in another Editor Session, loads the tab again, and types each batch. */
async function deleteReloadAndType(workspace: Workspace, inputs = ["xyz", "uvw"]) {
  workspace.server.deleteElsewhere(CHAPTER);
  await workspace.reload();
  await expect.poll(() => workspace.ready().title).toBe("Chapter B");
  const opened = await state(workspace);
  const batches = [];
  for (const batch of inputs) {
    for (const text of batch) await workspace.typeAtEnd(text);
    await settles(workspace);
    batches.push(await state(workspace));
  }
  return { opened, batches };
}

/** The state of an open group `group` of Chapter A after the deletion, the reload, and two batches. */
const growsBehind = (group: string, recovery: string[] = []) => ({
  opened: { screen: shown("Chapter B", "Beta", "saved", "", recovery), journal: one(1, group) },
  batches: [{ screen: shown("Chapter B", "Betaxyz", "saved", "", recovery), journal: one(4, group, "2-4:other:applied_receipt_settled") },
    { screen: shown("Chapter B", "Betaxyzuvw", "saved", "", recovery),
      journal: one(7, group, "2-4:other:applied_receipt_settled", "5-7:other:applied_receipt_settled") }] });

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
  return { creations: creations(workspace), ...await state(workspace) };
}

it("moves a conflicted group out of the tab when the catch-up opens a new Editor Session before the deletion", async () => {
  const workspace = await openWorkspace(writer);
  const caughtUp = await conflict(workspace, false);
  const after = await deleteReloadAndType(workspace);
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

it("keeps a conflicted group in the tab when the deletion comes before the catch-up reads the Editor Session", async () => {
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
  // The catch-up keeps Editor Session 1, whose base the deletion moved to Chapter B. Effect A: the group stays first in
  // the working set, input continues, and nothing leaves.
  expect({ caughtUp, opened, batches }).toEqual({
    caughtUp: { creations: 1, screen: shown("Chapter B", "Beta"), journal: one(1, "1-1:A:conflicted") },
    ...growsBehind("1-1:A:conflicted") });
}, 60_000);

it("keeps an outcome_query_rejected_no_admission group in the tab after its Challenge expired", async () => {
  const workspace = await openWorkspace((server) => {
    writer(server);
    server.outcomes = "challenge_issued";
    server.refuse.add(AUTHOR_EDITS);
  });
  // The Author Edit does not arrive. Its Challenge is open, so the outcome is not known.
  await workspace.typeAtEnd("!");
  await expect.poll(() => workspace.server.requests.some((name) => name.includes("author-edit-outcomes")),
    { timeout: 10_000 }).toBe(true);
  const unknown = screen(workspace);
  workspace.server.outcomes = "rejected";
  await expect.poll(workspace.saveState, { timeout: 15_000 }).toBe("needs_attention");
  workspace.server.refuse.delete(AUTHOR_EDITS);
  const settled = await state(workspace);
  const after = await deleteReloadAndType(workspace);
  const sent = workspace.server.requests.filter((name) => name === AUTHOR_EDITS).length;
  // The lost Author Edit and the Author Edit of each batch.
  expect({ unknown, settled, ...after, sent }).toEqual({
    unknown: shown("Chapter A", "Base!", "saving"),
    settled: { screen: shown("Chapter A", "Base!", "needs_attention", ATTENTION),
      journal: one(1, "1-1:A:outcome_query_rejected_no_admission") },
    ...growsBehind("1-1:A:outcome_query_rejected_no_admission"), sent: 3 });
}, 60_000);

it("keeps an outcome_query_requires_reconfirmation group that the author did not keep in the tab", async () => {
  const workspace = await openWorkspace((server) => {
    writer(server);
    server.reconfirmEdits = true;
  });
  await workspace.typeAtEnd("!");
  await expect.poll(workspace.saveState, { timeout: 10_000 }).toBe("needs_attention");
  workspace.server.reconfirmEdits = false;
  const settled = await state(workspace);
  const after = await deleteReloadAndType(workspace);
  // The recovery list of the tab still shows the text of the group.
  expect({ settled, ...after }).toEqual({
    settled: { screen: shown("Chapter A", "Base!", "needs_attention", ATTENTION, ["Base!"]),
      journal: one(1, "1-1:A:outcome_query_requires_reconfirmation") },
    ...growsBehind("1-1:A:outcome_query_requires_reconfirmation", ["Base!"]) });
}, 60_000);

it("shows the text of a no_effect follower group of Chapter A in Chapter B and stops the first input", async () => {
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
  const settled = await state(workspace);
  const after = await deleteReloadAndType(workspace, ["x"]);
  const groups = ["1-1:A:applied_receipt_settled", "2-3:A:no_effect"];
  const stopped = { screen: shown("Chapter B", "Base!?x", "needs_attention", STOPPED), journal: one(3, ...groups) };
  // Before the deletion, the follower already needs attention in Chapter A. Effect B after the reload.
  expect({ settled, ...after }).toEqual({
    settled: { screen: shown("Chapter A", "Base!?", "needs_attention", ATTENTION), journal: one(3, ...groups) },
    opened: { screen: shown("Chapter B", "Base!?", "saving"), journal: one(3, ...groups) },
    batches: [stopped] });
}, 60_000);

it("shows the text of a conflicted follower group of Chapter A in Chapter B when the deletion comes before the catch-up",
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
    await workspace.typeAtEnd("y");
    await settles(workspace);
    const groups = ["1-1:A:applied_receipt_settled", "2-2:A:conflicted"];
    expect({ caughtUp, opened, typed: await state(workspace), creations: creations(workspace) }).toEqual({
      caughtUp: { screen: shown("Chapter B", "Base!?x", "saving"), journal: one(2, ...groups) },
      opened: { screen: shown("Chapter B", "Base!?x", "saving"), journal: one(2, ...groups) },
      typed: { screen: shown("Chapter B", "Base!?xy", "needs_attention", STOPPED), journal: one(2, ...groups) },
      creations: 1 });
  }, 60_000);
