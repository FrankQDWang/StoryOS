import { expect, it } from "vitest";

import stored from "../../../../fixtures/local-edit-journal/version-6.json";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { ONE, open, suggestOther, useDecisionPage } from "./decision-page.ts";
import { CHAPTER, deleteJournal, requestResult } from "./scenario.ts";

// Text that an earlier page left in its store is in 本地恢复内容 one time after a load, and nothing sends it. The rows are
// those of a page of `main` 93d5a390 (#2689).
useDecisionPage();

const TEXT = "正文修改 · 未能保存";
const CANDIDATE = "候选修改 · 未能保存";
/** What the author typed before the page closed, and the rows of the list after a load. */
const STATES: Record<keyof typeof stored.states, (readonly [string, string])[]> = {
  "each text is saved": [],
  "a save did not start": [[TEXT, "Base\nSeconda\nThird"]],
  "a save has no answer, and more text waits": [[TEXT, "Base\nSeconda\nb\nThird"]],
  "a save of a candidate has no answer after a save": [[CANDIDATE, "Third new.cd"]],
};
/** Writes the store of the earlier page, in a browser that lost the name of its Editor Session. */
async function restore(journal: string, state: keyof typeof STATES) {
  localStorage.clear();
  await deleteJournal(journal);
  const request = indexedDB.open(journal, stored.version);
  request.onupgradeneeded = () => {
    const rows: Record<string, object[]> = stored.states[state];
    for (const { name, keyPath, indexes } of stored.stores) {
      const store = request.result.createObjectStore(name, { keyPath });
      for (const index of indexes) store.createIndex(index.name, index.keyPath, { unique: index.unique });
      for (const row of rows[name] ?? []) store.add(row);
    }
  };
  (await requestResult(request)).close();
}

it.each(Object.keys(STATES) as (keyof typeof STATES)[])("shows the text of an earlier page one time when %s", async (state) => {
  const workspace = await open(ONE, (server) => {
    Object.assign(server, { undoEdits: true, sessionBases: true });
    suggestOther(server);
  });
  const { server } = workspace;
  await workspace.reload(true, { between: () => restore(workspace.journal, state) });
  const page = (body: string) => expect.poll(() => [workspace.shown().body, workspace.shown().editable, workspace.saveState(),
    server.texts[CHAPTER]!.body, [...document.querySelectorAll("[data-local-recovery] article")].map((row) =>
      [row.querySelector("p")!.textContent, row.querySelector("[data-local-recovery-text]")!.textContent])])
    .toEqual([body, true, "saved", body, STATES[state]]);
  await page("Base\nSecond\nThird");
  expect(server.saveKeys).toEqual([]);
  // The page goes on, and one more load changes nothing.
  await applyTrustedInput({ operation: "click_block_end", block: 1 });
  await applyTrustedInput({ operation: "insert_text", text: "n" });
  await page("Base\nSecondn\nThird");
  await workspace.reload(true);
  await page("Base\nSecondn\nThird");
});
