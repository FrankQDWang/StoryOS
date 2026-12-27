import { expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import stored from "../../../../fixtures/local-edit-journal/version-6.json";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { CHAPTER_B } from "./chapter-arrival-harness.ts";
import { ONE, ROUTES, THIRD_PART, open, suggestOther, useDecisionPage, type Workspace } from "./decision-page.ts";
import { CHAPTER, OWNER, PROJECT, deleteJournal, requestResult } from "./scenario.ts";

// Text that an earlier page left in its store is on the Server or in 本地恢复内容 one time after a load. The rows are
// those of a page of `main` 93d5a390 (#2689).
useDecisionPage();

type State = keyof typeof stored.states;
type Row = readonly [string, string];
/** The second paragraph, the other candidate, and the rows of the list. */
type End = readonly [second: string, candidate: string, rows: readonly Row[]];
const TEXT = "正文修改 · 未能保存";
const CANDIDATE = "候选修改 · 未能保存";
const A: Row = [TEXT, "Base\nSeconda\nThird"];
/** The end after a load of a browser that has the name of the Editor Session, and of one with no stored name. */
const STATES: Record<State, readonly [named: End, unnamed: End]> = {
  "each text is saved": [["Seconda", "Third new.c", []], ["Seconda", "Third new.c", []]],
  "a save did not start": [["Seconda", "Third new.", []], ["Second", "Third new.", [A]]],
  "a save has no answer, and more text waits": [["Seconda\nb", "Third new.", []], ["Second", "Third new.", [[TEXT, "Base\nSeconda\nb\nThird"]]]],
  "a save of a candidate has no answer after a save": [["Seconda", "Third new.cd", []], ["Seconda", "Third new.", [[CANDIDATE, "Third new.cd"]]]],
  "a save of a candidate has no answer, and text of the Chapter waits": [["Seconda", "Third new.c", []], ["Second", "Third new.", [A, [CANDIDATE, "Third new.c"]]]],
  "a save had a conflict": [["Second", "Third new.", [A]], ["Second", "Third new.", [A]]],
  "a save was refused": [["Second", "Third new.", [A]], ["Second", "Third new.", [A]]],
  "a decision has no answer": [["Second", "Third new.", []], ["Second", "Third new.", []]],
  "two Editor Sessions have text": [["Second", "Third new.c", []], ["Second", "Third new.", [A, [CANDIDATE, "Third new.c"]]]],
};
const accepted = (state: State, named: boolean) => named && state === "a decision has no answer";
const list = () => [...document.querySelectorAll("[data-local-recovery] article")].map((row) =>
  [row.querySelector("p")!.textContent, row.querySelector("[data-local-recovery-text]")!.textContent]);

/** Loads the page with the store of the earlier page, whose texts the Server had then. `change` runs before the load. */
async function load(state: State, named: boolean, change: (server: Workspace["server"], rows: Record<string, object[]>) => void = () => {}) {
  const workspace = await open(ONE, (server) => {
    Object.assign(server, { undoEdits: true, sessionBases: true });
    suggestOther(server);
  });
  const { server } = workspace;
  await workspace.reload(true, { between: async () => {
    const rows: Record<string, object[]> = structuredClone(stored.states[state]);
    const session = stored.sessions[state];
    const base = (rows.metadata as { key: string; value: Parameters<typeof server.adoptSession>[1] }[])
      .find(({ key }) => key.startsWith("active_base:") && key.includes(session))!;
    server.adoptSession(session, base.value, (rows.submission_groups as { idempotency_key: string }[] | undefined ?? [])
      .map((group) => group.idempotency_key));
    if (state === "each text is saved") {
      const primitive = { kind: "replace_selection" as const, from: 10, to: 10, text: "c" } as never;
      (await server.candidateEdit!(THIRD_PART.operation_id, [primitive])).revise();
    }
    change(server, rows);
    await deleteJournal(workspace.journal);
    localStorage.clear();
    if (named) localStorage.setItem(`active_session:${OWNER}:${PROJECT}`, session);
    const request = indexedDB.open(workspace.journal, stored.version);
    request.onupgradeneeded = () => {
      for (const { name, keyPath, indexes } of stored.stores) {
        const store = request.result.createObjectStore(name, { keyPath });
        for (const index of indexes) store.createIndex(index.name, index.keyPath, { unique: index.unique });
        for (const row of rows[name] ?? []) store.add(row);
      }
    };
    (await requestResult(request)).close();
  } });
  return workspace;
}

it.each((Object.keys(STATES) as State[]).flatMap((state) => [true, false].map((named) => [state, named] as const)))(
  "has each text one time when %s; the browser has the name of the Editor Session: %s", async (state, named) => {
    const workspace = await load(state, named);
    const { server } = workspace;
    const [second, candidate, rows] = STATES[state][named ? 0 : 1];
    const shows = (typed: string) => {
      const body = `${accepted(state, named) ? "First new." : "Base"}\n${second}${typed}\nThird`;
      return expect.poll(async () => [workspace.shown().body, workspace.shown().editable, workspace.saveState(), server.texts[CHAPTER]!.body,
        [...document.querySelectorAll(".block-proposal-text")].at(-1)?.textContent,
        (await server.candidateEdit!(THIRD_PART.operation_id, [])).before, list().sort()])
        .toEqual([body, true, "saved", body, candidate, candidate, [...rows].sort()]);
    };
    // A decision with no answer waits for the author.
    if (accepted(state, named)) await userEvent.click(page.getByRole("button", { name: "重试接受" }).last());
    await shows("");
    if (!named) expect([server.saveKeys, server.requests.includes(ROUTES.accept)]).toEqual([[], false]);
    // The page goes on, and one more load changes nothing.
    await applyTrustedInput({ operation: "click_block_end", block: second.split("\n").length });
    await applyTrustedInput({ operation: "insert_text", text: "n" });
    await shows("n");
    await workspace.reload(true);
    await shows("n");
  });

it.each([true, false])("puts the text of a Chapter that is deleted now into the list one time; the browser has the name of the Editor Session: %s", async (named) => {
  const workspace = await load("a save did not start", named, (server) => { server.deleteElsewhere(CHAPTER); });
  const shows = (body: string) => expect.poll(() => [workspace.shown().title, workspace.shown().body, workspace.saveState(), list()])
    .toEqual(["Chapter B", body, "saved", [named ? ["正文修改 · 所在章节已被删除", A[1]] : A]]);
  await shows("Beta");
  await workspace.typeAtEnd("n", CHAPTER_B);
  await shows("Betan");
  await workspace.reload(true);
  await shows("Betan");
});

it.each([true, false])("leaves text that the page cannot read in the store, and sends nothing; the text is of the stored Editor Session: %s", async (named) => {
  // With no payload chain, no page can read the text of a record.
  const workspace = await load("a save did not start", named, (_server, rows) => { rows.payload_chains = []; });
  await expect.poll(() => [document.querySelector("[data-manuscript-editor]") !== null && workspace.shown().editable, list()]).toEqual([!named, []]);
  await workspace.reload(true);
  await expect.poll(() => [document.querySelector("[data-manuscript-editor]") !== null && workspace.shown().editable, list()]).toEqual([!named, []]);
  const database = await requestResult(indexedDB.open(workspace.journal));
  const records = await requestResult(database.transaction("intents").objectStore("intents").getAll());
  database.close();
  expect([records, workspace.server.saveKeys]).toEqual([stored.states["a save did not start"].intents, []]);
});
