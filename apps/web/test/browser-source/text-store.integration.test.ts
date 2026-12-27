import { afterEach, expect, it } from "vitest";

import stored from "../../../../fixtures/local-edit-journal/version-6.json";
import { moveEarlierTexts } from "../../src/earlier-text.ts";
import { writeKeptTexts } from "../../src/journal-partitions.ts";
import { recoveryPrefix, unsavedText } from "../../src/local-recovery-record.ts";
import { changeTexts, takeTexts, type UnsavedText } from "../../src/text-record.ts";
import { CHAPTER, OWNER, PROJECT, deleteJournal, requestResult } from "./scenario.ts";

const NAME = "text-store";
let open: IDBDatabase | undefined;
afterEach(async () => {
  open?.close();
  await deleteJournal(NAME);
});
/** A store of version 6 with `rows`. */
async function store(rows: Record<string, object[]> = {}): Promise<IDBDatabase> {
  const request = indexedDB.open(NAME, stored.version);
  request.onupgradeneeded = () => {
    for (const { name, keyPath, indexes } of stored.stores) {
      const objects = request.result.createObjectStore(name, { keyPath });
      for (const index of indexes) objects.createIndex(index.name, index.keyPath, { unique: index.unique });
      for (const row of rows[name] ?? []) objects.add(row);
    }
  };
  return open = await requestResult(request);
}
const metadata = (database: IDBDatabase) => database.transaction("metadata").objectStore("metadata");
const list = async (database: IDBDatabase) => (await requestResult(metadata(database)
  .getAll(IDBKeyRange.bound(recoveryPrefix, `${recoveryPrefix}\uffff`))) as { value: { text?: string } }[]).map(({ value }) => value.text);
const text = (sequence: number, after: string, candidate = false): UnsavedText => ({ sequence, key: `key-${sequence}`, chapter_id: CHAPTER,
  ...candidate ? { before: "", after, heads: ["r"], candidate: { proposal_id: "p", operation_id: "o", revision_id: "r", manuscript_block_id: "b" } }
    : { before: [], after: [{ manuscript_block_id: "b", text: after }] } });
const place = { project_scope: { owner_user_id: OWNER, project_id: PROJECT }, journal_partition_id: "partition" };

it("gives the texts in their order after a load, and never a sequence again", async () => {
  const database = await store();
  const { texts, next } = await takeTexts(database, "page");
  const rows = Array.from({ length: 11 }, (_, index) => text(next + index, `t${index}`, index % 2 === 1));
  expect([texts, await changeTexts(database, "page", { put: rows })]).toEqual([[], true]);
  expect(await takeTexts(database, "page")).toEqual({ texts: rows, next: next + 11, unread: false });
  await changeTexts(database, "page", { remove: rows });
  expect(await takeTexts(database, "page")).toEqual({ texts: [], next: next + 11, unread: false });
});

it("changes no row for a page that is no longer the owner", async () => {
  const database = await store();
  await takeTexts(database, "first");
  await changeTexts(database, "first", { put: [text(1, "a")] });
  await takeTexts(database, "second");
  expect(await changeTexts(database, "first", { remove: [text(1, "a")], put: [text(2, "b")], list: [unsavedText(place, "a")] })).toBe(false);
  expect([(await takeTexts(database, "second")).texts, await list(database)]).toEqual([[text(1, "a")], []]);
  // The first page puts its last text into the list, and the rows of the second page stay.
  await writeKeptTexts(database, [unsavedText(place, "ab")]);
  expect([(await takeTexts(database, "second")).texts, await list(database)]).toEqual([[text(1, "a")], ["ab"]]);
});

it("moves a text into the list and leaves a row that a change replaces", async () => {
  const database = await store();
  await takeTexts(database, "page");
  await changeTexts(database, "page", { put: [text(1, "a"), text(2, "b")] });
  const base = { journal_partition_id: "partition", value: { snapshot_id: "s" } as never };
  await changeTexts(database, "page", { remove: [text(1, "a"), text(2, "b")], put: [text(1, "c")], list: [unsavedText(place, "a")], base });
  expect([(await takeTexts(database, "page")).texts, await list(database), await requestResult(metadata(database).get("active_base:partition"))])
    .toEqual([[text(1, "c")], ["a"], { key: "active_base:partition", value: { snapshot_id: "s" } }]);
});

it("changes nothing when the browser does not take one row of a change", async () => {
  const database = await store();
  await takeTexts(database, "page");
  await changeTexts(database, "page", { put: [text(1, "a")] });
  const unstorable = { ...text(2, "b"), heads: () => {} } as never;
  await expect(changeTexts(database, "page", { remove: [text(1, "a")], put: [unstorable], list: [unsavedText(place, "a")] })).rejects.toThrow();
  expect([await takeTexts(database, "page"), await list(database)]).toEqual([{ texts: [text(1, "a")], next: 2, unread: false }, []]);
});

it.each([["a later form", { sequence: 7, form: "later" }], ["no value", null], ["the value of another row", text(2, "b")]])(
  "leaves a row that the page cannot read in the store, and goes on with the other rows: %s", async (_name, value) => {
    const unread = { key: "unsaved_text:7", value };
    const database = await store({ metadata: [unread, { key: "local_intent_sequence", value: 2 }, { key: "unsaved_text:2", value: text(2, "b") }] });
    // A new text comes after the row that the page cannot read, so it does not take its place.
    expect(await takeTexts(database, "page")).toEqual({ texts: [text(2, "b")], next: 8, unread: true });
    await changeTexts(database, "page", { remove: [text(2, "b")], put: [text(8, "c")] });
    expect([(await takeTexts(database, "page")).texts, await requestResult(metadata(database).get(unread.key))]).toEqual([[text(8, "c")], unread]);
  });

type State = keyof typeof stored.states;
/** The texts that the open adds to the list, with the stored name of the Editor Session and with none. */
const EARLIER: Record<State, readonly [named: readonly string[], unnamed: readonly string[]]> = {
  "each text is saved": [[], []],
  "a save did not start": [["Base\nSeconda\nThird"], ["Base\nSeconda\nThird"]],
  "a save has no answer, and more text waits": [["Base\nSeconda\nb\nThird"], ["Base\nSeconda\nb\nThird"]],
  "a save of a candidate has no answer after a save": [["Third new.cd"], ["Third new.cd"]],
  "a save of a candidate has no answer, and text of the Chapter waits": [["Base\nSeconda\nThird", "Third new.c"], ["Base\nSeconda\nThird", "Third new.c"]],
  "a save had a conflict": [[], []],
  "a save was refused": [[], []],
  "a decision has no answer": [[], []],
  "two Editor Sessions have text": [["Third new.c"], ["Base\nSeconda\nThird", "Third new.c"]],
};
it.each((Object.keys(EARLIER) as State[]).flatMap((state) => [true, false].map((named) => [state, named] as const)))(
  "moves the text of an earlier page one time when %s; the browser has the name of the Editor Session: %s", async (state, named) => {
    const database = await store(stored.states[state]);
    const session = named ? stored.sessions[state] : null;
    const added = EARLIER[state][named ? 0 : 1];
    const before = await list(database);
    // With no name, the text of a save that had an end is in the list already, and it gets the same row again.
    expect(await moveEarlierTexts(database, session)).toBe(added.length > 0 || !named && before.length > 0);
    expect((await list(database)).sort()).toEqual([...before, ...added].sort());
    expect(await moveEarlierTexts(database, session)).toBe(false);
    expect((await list(database)).sort()).toEqual([...before, ...added].sort());
  });

it("lists a text that the author changed back while its save has no answer, and none when no save went out", async () => {
  type Row = { key: string; value: { materialized_revision: { blocks: { text: string }[] } } };
  // One record is left, and the base of the page has its text, so that input made the text of the base again.
  const changedBack = async (state: State) => {
    const rows = structuredClone(stored.states[state]) as Record<string, object[]>;
    (rows.metadata as Row[]).find(({ key }) => key.startsWith("active_base:"))!.value.materialized_revision.blocks[1]!.text = "Seconda";
    const database = await store({ ...rows, intents: rows.intents!.slice(0, 1) });
    return [await moveEarlierTexts(database, null), await list(database)];
  };
  expect(await changedBack("a save did not start")).toEqual([false, []]);
  open!.close();
  await deleteJournal(NAME);
  expect(await changedBack("a save has no answer, and more text waits")).toEqual([true, ["Base\nSeconda\nThird"]]);
});

it("gives each Chapter of a partition a row, and the Chapter of the base keeps its key", async () => {
  const rows = structuredClone(stored.states["a save has no answer, and more text waits"]) as Record<string, object[]>;
  const other = "018f0000-0000-7001-8000-0000000000c9";
  Object.assign(rows.intents!.at(-1)!, { chapter_object_id: other });
  const database = await store(rows);
  await moveEarlierTexts(database, null);
  const keys = await requestResult(metadata(database).getAllKeys(IDBKeyRange.bound(recoveryPrefix, `${recoveryPrefix}\uffff`))) as string[];
  expect(keys.map((key) => key.split(":earlier_journal")[1])).toEqual(["", `:${other}`]);
});

it("leaves a partition with a row of the list that the page cannot read, and moves the text of the other ones", async () => {
  const state = "two Editor Sessions have text";
  const [first] = stored.states[state].partitions as { journal_partition_id: string }[];
  const chapter = (stored.states[state].intents as { chapter_object_id: string }[])[0]!.chapter_object_id;
  const database = await store({ ...stored.states[state], metadata: [...stored.states[state].metadata,
    { key: `${recoveryPrefix}${first!.journal_partition_id}:removed_chapter:${chapter}:1`, value: { format_version: 9 } }] });
  expect(await moveEarlierTexts(database, null)).toBe(true);
  expect((await list(database)).filter((text) => text !== undefined)).toHaveLength(1);
});

it("moves nothing for an empty name, and leaves text that the page cannot read", async () => {
  const { payload_chains: _chains, ...rows } = stored.states["a save did not start"] as Record<string, object[]>;
  const database = await store(rows);
  expect([await moveEarlierTexts(database, ""), await moveEarlierTexts(database, null), await list(database)]).toEqual([false, false, []]);
  expect(await requestResult(database.transaction("intents").objectStore("intents").getAll())).toEqual(rows.intents);
});
