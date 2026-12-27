import { afterEach, beforeEach, expect, it, vi } from "vitest";

import stored from "../../../../fixtures/local-edit-journal/version-6.json";
import { createChapterHistories, type ChapterHistory, type InputMark } from "../../src/chapter-edit-history.ts";
import type { CandidateSelectionEdit } from "../../src/editor-types.ts";
import { recoveryPrefix } from "../../src/local-recovery-record.ts";
import { captureManuscriptChange, contiguousUtf16Replace, flattenChapterBody, type ManuscriptParagraph } from "../../src/manuscript-doc.ts";
import { toList } from "../../src/text-place.ts";
import { changeTexts, takeTexts } from "../../src/text-record.ts";
import type { UnsavedTexts } from "../../src/text-owner.ts";
import { openUnsavedTexts } from "../../src/unsaved-texts.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, deleteJournal, jsonResponse, requestResult } from "./scenario.ts";
import { createTextServer, lost, offline, paragraph, problem, type Kind, type TextServer } from "./text-server.ts";

const id = (suffix: string) => `018f0000-0000-7001-8000-000000000${suffix}`;
const [OTHER_CHAPTER, OTHER_PROJECT, SECOND] = [id("0e3"), id("0e2"), id("0b2")];
const [PROPOSAL, OPERATION] = [id("0d1"), id("0d2")];
const OWNER_KEY = `${PROPOSAL}:${OPERATION}`;
const nameOf = (server: TextServer) => `unsaved-texts:${server.scope.project_id}`;
let server: TextServer;
let texts: UnsavedTexts;
let history: ChapterHistory;
let opens = 0;
const listeners = new Set<() => void>();
const onChange = () => { for (const listener of [...listeners]) listener(); };
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
beforeEach(() => {
  listeners.clear();
  server = createTextServer();
  history = createChapterHistories().of(CHAPTER);
  opens = 0;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await texts.close();
  expect(server.unknown).toEqual([]);
  for (const project of [PROJECT, OTHER_PROJECT]) await deleteJournal(`unsaved-texts:${project}`);
});
async function openDatabase(name: string): Promise<IDBDatabase> {
  const request = indexedDB.open(name, stored.version);
  request.onupgradeneeded = () => {
    for (const { name: store, keyPath } of stored.stores) request.result.createObjectStore(store, { keyPath });
  };
  return requestResult(request);
}
const openTexts = (from: TextServer) => openUnsavedTexts({ baseUrl: "http://localhost", scope: from.scope, cryptoImpl: crypto,
  fetchImpl: (input, init) => from.fetchImpl(input, init), openDatabase: () => openDatabase(nameOf(from)), reads: from.reads });
/** An open of the Project, and the mount of its editor part. */
async function openProject(chapterId: string | null = CHAPTER, limitMs = 3_000): Promise<void> {
  opens += 1;
  texts = await openTexts(server);
  await texts.sentEnds(limitMs);
  texts.adopt(chapterId === null ? undefined : server.open(chapterId), { history, onChange, onEarlierBase: () => { void openProject(chapterId); } });
}
/** The page ends, and a new page opens the Project. */
async function load(chapterId?: string | null): Promise<void> {
  await texts.close();
  opens = 0;
  await openProject(chapterId);
}
async function store() {
  const database = await openDatabase(nameOf(server));
  const rows = await requestResult(database.transaction("metadata").objectStore("metadata").getAll()) as { key: string; value: Record<string, unknown> }[];
  database.close();
  return { texts: rows.filter(({ key }) => key.startsWith("unsaved_text:")).length,
    list: rows.filter(({ key }) => key.startsWith(recoveryPrefix)).map(({ value }) => value) };
}
const list = async () => (await store()).list.map(({ text }) => text);
const shown = () => flattenChapterBody(texts.snapshot().blocks);
const blockTexts = (change: Record<string, string>) => texts.snapshot().blocks.map((block): ManuscriptParagraph =>
  ({ ...block, text: change[block.manuscript_block_id] ?? block.text }));
const typeBlocks = (blocks: readonly ManuscriptParagraph[], mark?: InputMark) =>
  texts.join(captureManuscriptChange(texts.snapshot().blocks, blocks)!, { mark });
/** The author changes the text of the first paragraph. */
const type = (text: string, mark?: InputMark) => typeBlocks(blockTexts({ [BLOCK]: text }), mark);
const candidateTarget = (revision: string) => ({ proposal_id: PROPOSAL, operation_id: OPERATION, revision_id: revision, manuscript_block_id: SECOND });
const typeCandidate = (before: string, after: string, revision: string, heads = [revision]) => {
  const { from, to, text } = contiguousUtf16Replace(before, after)!;
  return texts.join({ kind: "candidate_selection", target: candidateTarget(revision), expectedProposalHeads: heads, from, to, text,
    priorText: before, resultingBody: after } as CandidateSelectionEdit);
};
const pause = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });
const saved = () => expect.poll(() => texts.snapshot().saveState).toBe("saved");
const state = (value: string) => expect.poll(() => texts.snapshot().saveState).toBe(value);
/** The network of `kind` does `end` until `works` runs. */
function network(kind: Kind | "all", end: (work: () => Promise<Response>) => Promise<Response>): () => void {
  const own = server;
  const before = own.on;
  own.on = (asked, work) => kind === "all" || asked === kind ? end(work) : before(asked, work);
  return () => { own.on = before; };
}
/** Each write of the store fails until the returned function runs. */
function fullDisk(): () => void {
  const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
  return () => { spy.mockRestore(); };
}

it("saves the letters of one pause one time, and no letter with its deletion", async () => {
  await openProject();
  const first = type("Basea");
  await pause(100);
  const second = type("Baseab");
  expect([first === second, texts.isOpen(first!), texts.snapshot().saveState, shown()]).toEqual([true, true, "saving", "Baseab"]);
  await saved();
  expect([server.text(), server.requests.length, texts.isOpen(first!), await store()]).toEqual(["Baseab", 1, false, { texts: 0, list: [] }]);
  type("Baseabc");
  type("Baseab");
  await saved();
  expect([server.requests.length, texts.snapshot().texts, opens]).toEqual([1, [], 1]);
  // An act waits for the letters from before it only.
  type("Baseabc");
  const flushed = texts.flush();
  type("Baseabcd");
  expect([await flushed, server.text()]).toEqual([true, "Baseabc"]);
  await saved();
  expect(server.text()).toBe("Baseabcd");
});

it("ends a wait for the letters from before it while the author writes on", async () => {
  await openProject();
  network("save", async (work) => { await pause(60); return work(); });
  const word = () => {
    const [{ text }] = texts.snapshot().blocks as [ManuscriptParagraph];
    texts.join(captureManuscriptChange(texts.snapshot().blocks, blockTexts({ [BLOCK]: `${text}a` }))!, { atOnce: true });
  };
  word();
  let ended: boolean | undefined;
  void texts.flush().then((end) => { ended = end; });
  let words = 0;
  for (; ended === undefined && words < 30; words += 1) {
    await pause(20);
    word();
  }
  expect([ended, words < 30, texts.snapshot().saveState]).toEqual([true, true, "saving"]);
  await saved();
  expect([server.text().length, await list()]).toEqual([5 + words, []]);
});

it("saves a letter that comes while the row of the request goes into the store, and one while the request runs", async () => {
  await openProject();
  type("Basea");
  let count = 0;
  subscribe(() => {
    if (count > 0 || texts.snapshot().texts.at(-1)?.sent === undefined) return;
    count = 1;
    type("Baseab");
  });
  network("save", async (work) => {
    if (count === 1) {
      count = 2;
      type("Baseabc");
    }
    return work();
  });
  await expect.poll(() => server.text()).toBe("Baseabc");
  await saved();
  expect([server.requests.map(({ request }) => request.author_edit_units[0]!.normalized_primitives[0]), await list(), opens]).toEqual([[
    { kind: "replace_block_selection", manuscript_block_id: BLOCK, from: 4, to: 4, text: "a" },
    { kind: "replace_block_selection", manuscript_block_id: BLOCK, from: 5, to: 5, text: "bc" }], [], 1]);
});

it("is the one place of a letter only until its first write ends, and not during the later writes of its save", async () => {
  await openProject();
  const seen: boolean[] = [];
  subscribe(() => {
    const { onlyOnPage } = texts.snapshot();
    if (seen.at(-1) !== onlyOnPage) seen.push(onlyOnPage);
  });
  type("Basea");
  await saved();
  expect(seen).toEqual([true, false]);
});

it("puts the text of an editor that does not have the text of the page into the list", async () => {
  await openProject();
  type("Basea");
  const edit = captureManuscriptChange([paragraph("Other")], [paragraph("Othera")])!;
  expect([texts.join(edit), texts.snapshot().texts.length]).toEqual([undefined, 1]);
  await saved();
  expect([server.text(), await list()]).toEqual(["Basea", ["Othera"]]);
});

it("says that all is saved, and tells the list to read, only after the store has the row", async () => {
  await openProject();
  // A read that goes on holds each write of the store.
  const database = await openDatabase(nameOf(server));
  const metadata = database.transaction("metadata", "readwrite").objectStore("metadata");
  let holds = true;
  const read = () => { if (holds) metadata.get("none").onsuccess = read; };
  read();
  texts.join(captureManuscriptChange([paragraph("Other")], [paragraph("Othera")])!);
  await pause(50);
  const { saveState, listWrites } = texts.snapshot();
  holds = false;
  await saved();
  expect([saveState, listWrites, texts.snapshot().listWrites, await list()]).toEqual(["saving", 0, 1, ["Othera"]]);
  database.close();
});

it("puts a letter on the next Revision of a candidate that the editor does not have yet", async () => {
  server.candidates.set(OPERATION, { target: candidateTarget(id("0f1")), text: "x" });
  await openProject();
  typeCandidate("x", "xy", id("0f1"));
  await saved();
  const { revisions } = texts.snapshot().candidates.get(OWNER_KEY)!;
  typeCandidate("xy", "xyz", id("0f1"));
  type("Basea");
  await saved();
  expect([revisions.length, server.candidates.get(OPERATION)!.text, server.text(), await list(), opens]).toEqual([2, "xyz", "Basea", [], 1]);
  expect(server.requests[1]!.request.proposal_target!.revision_id).toBe(revisions[1]);
  // A new suggestion comes between two letters of one text: the request names it too.
  const other = id("0f7");
  const latest = server.candidates.get(OPERATION)!.target.revision_id;
  typeCandidate("xyz", "xyz1", latest);
  server.candidates.set(id("0d4"), { target: { ...candidateTarget(other), operation_id: id("0d4"), manuscript_block_id: id("0b3") }, text: "y" });
  typeCandidate("xyz1", "xyz12", latest, [latest, other]);
  await saved();
  expect([server.candidates.get(OPERATION)!.text, await list(), opens]).toEqual(["xyz12", [], 1]);
});

it("saves a letter in a candidate from before a load when another candidate changes during its read", async () => {
  const [other, third] = [id("0d4"), id("0b3")];
  server.write(CHAPTER, [paragraph("Base"), paragraph("Two", SECOND), paragraph("Three", third)]);
  server.candidates.set(OPERATION, { target: candidateTarget(id("0f1")), text: "x" });
  const target = { proposal_id: id("0d7"), operation_id: other, revision_id: id("0f7"), manuscript_block_id: third };
  server.candidates.set(other, { target, text: "y" });
  await openProject();
  const works = network("save", offline);
  typeCandidate("x", "xa", id("0f1"), [id("0f1"), id("0f7")]);
  await texts.written();
  await texts.close();
  works();
  let read = 0;
  network("candidate", async (work) => {
    const answer = await work();
    read += 1;
    await expect.poll(() => server.candidates.get(other)!.text).toBe("yb");
    return answer;
  });
  await openProject();
  await expect.poll(() => read).toBe(1);
  texts.join({ kind: "candidate_selection", target, expectedProposalHeads: [id("0f1"), id("0f7")], from: 1, to: 1, text: "b",
    priorText: "y", resultingBody: "yb" } as CandidateSelectionEdit, { atOnce: true });
  await saved();
  expect([server.candidates.get(OPERATION)!.text, await list()]).toEqual(["xa", []]);
});

it("waits while a command runs, and saves the letter when the command gets no answer", async () => {
  await openProject();
  const command = async (step: () => Promise<void>) => {
    const goes = texts.pause();
    try {
      await step();
    } finally {
      goes();
    }
  };
  let fails = () => {};
  const failed = command(() => new Promise((_resolve, reject) => { fails = () => reject(new Error("no answer")); })).catch(() => "failed");
  type("Basea");
  expect([await texts.flush(), server.requests]).toEqual([false, []]);
  fails();
  expect(await failed).toBe("failed");
  await saved();
  // The command changes the Chapter, and the next part adopts the new Session.
  const goes = texts.pause();
  type("Baseab");
  server.write(CHAPTER, [...server.chapters.get(CHAPTER)!.blocks, paragraph("new", SECOND)]);
  texts.adopt(server.open(), { history, onChange, onEarlierBase: () => { opens += 1; } });
  goes();
  await saved();
  expect([server.text(), await list(), opens]).toEqual(["Baseab\nnew", [], 1]);
  // A command starts while the row of the request goes into the store. Its Session puts the letter on the accepted text at once.
  let held = () => {};
  let paused = false;
  const subscribed = subscribe(() => {
    if (texts.snapshot().texts[0]?.sent === undefined) return;
    subscribed();
    held = texts.pause();
    paused = true;
  });
  type("Baseabc");
  await expect.poll(() => paused).toBe(true);
  await texts.written();
  await pause(50);
  server.write(CHAPTER, [paragraph("Baseab"), paragraph("accepted", SECOND)]);
  texts.installs(server.open());
  expect([server.requests.length, shown()]).toEqual([2, "Baseabc\naccepted"]);
  held();
  await saved();
  expect([server.text(), await list(), opens]).toEqual(["Baseabc\naccepted", [], 1]);
});

it("keeps the letters on a full disk, and saves them one time when the disk has room", async () => {
  await openProject();
  const room = fullDisk();
  type("Basea");
  await state("needs_attention");
  type("Baseab");
  await texts.flush();
  // No request goes without its row.
  expect([await texts.flush(), await texts.written(), texts.snapshot().onlyOnPage, server.requests]).toEqual([false, false, true, []]);
  room();
  // Another browser changed the Chapter before the room comes.
  server.write(CHAPTER, [...server.chapters.get(CHAPTER)!.blocks, paragraph("new", SECOND)]);
  texts.tryNow();
  await expect.poll(() => server.text()).toBe("Baseab\nnew");
  await saved();
  expect([await list(), opens]).toEqual([[], 2]);
});

it.each([
  ["the read has it", SECOND, "Basea\nTwo", ["Twob"]],
  ["the read does not have it", id("0b9"), "Base\nTwo", ["Basea", "Twob"]],
])("puts the text of a paragraph with an open candidate into the list when %s", async (_name, block, onServer, rows) => {
  server.write(CHAPTER, [paragraph("Base"), paragraph("Two", SECOND)]);
  await openProject();
  server.candidates.set(OPERATION, { target: { ...candidateTarget(id("0f1")), manuscript_block_id: SECOND }, text: "x" });
  let reads = 0;
  // The first read gets no answer, and it goes again.
  network("blocks", async () => { reads += 1; return reads === 1 ? offline() : jsonResponse([block]); });
  type("Basea");
  typeBlocks(blockTexts({ [SECOND]: "Twob" }));
  await saved();
  expect([server.text(), await list(), opens, reads]).toEqual([onServer, rows, 2, 2]);
});

/** The page sends a letter and gets no answer. Then it ends, and the text of the Server changes or not. */
const AT_A_LOAD: Record<string, readonly [end: (work: () => Promise<Response>) => Promise<Response>, before: () => void,
  onServer: string, rows: string[], keys: number]> = {
  "the Server has the save": [lost, () => {}, "Basea", [], 1],
  "the Server does not have the save": [offline, () => {}, "Basea", [], 1],
  "another browser changed the Chapter": [offline, () => { server.write(CHAPTER, [paragraph("Base"), paragraph("new", SECOND)]); }, "Basea\nnew", [], 2],
  "another browser changed the paragraph": [offline, () => { server.write(CHAPTER, [paragraph("Base2")]); }, "Basea", [], 2],
  "another browser deleted the last Chapter": [lost, () => { server.chapters.delete(CHAPTER); }, "", [], 1],
};
it.each(Object.entries(AT_A_LOAD))("gives a letter with no answer its end at the next load: %s", async (_name, [end, before, onServer, rows, keys]) => {
  await openProject();
  const works = network("save", end);
  type("Basea");
  expect(await texts.flush()).toBe(false);
  await texts.close();
  works();
  before();
  await load(server.chapters.has(CHAPTER) ? CHAPTER : null);
  await expect.poll(async () => (await store()).texts).toBe(0);
  expect([server.text(), await list(), opens, new Set(server.requests.map(({ key }) => key)).size]).toEqual([onServer, rows, 1, keys]);
});

it("puts a text whose Chapter another browser deleted into the list with that reason", async () => {
  await openProject();
  const works = network("all", offline);
  type("Basea");
  await texts.flush();
  await texts.close();
  works();
  server.chapters.delete(CHAPTER);
  await load(null);
  await expect.poll(async () => (await store()).list.map(({ text, disposition }) => [text, disposition])).toEqual([["Basea", "retained_from_removed_chapter"]]);
  expect(texts.snapshot().saveState).toBe("saved");
});

it.each([
  ["a refusal", { kind: "refused" as const, reason: "chapter_too_large" as const }],
  ["an ownership that changed", { kind: "conflicted" as const, reason: "ownership_changed" as const, current_authoritative_revision_id: id("0f9") }],
])("opens the Project one time after %s, and keeps the letter of the meantime", async (_name, effect) => {
  await openProject();
  server.gives = effect;
  network("save", async (work) => {
    if (opens === 1 && texts.snapshot().texts.length === 1) type("Baseab");
    return work();
  });
  type("Basea");
  await saved();
  expect([server.text(), await list(), opens, (await store()).texts]).toEqual(["Base", ["Baseab"], 2, 0]);
});

it("keeps a text that StoryOS does not take, and saves it at the next load", async () => {
  await openProject();
  const works = network("save", problem("authentication_required", 401));
  type("Basea");
  await state("needs_attention");
  type("Baseab");
  expect([await texts.flush(), (await store()).texts, opens]).toEqual([false, 1, 1]);
  works();
  await load();
  await saved();
  expect([server.text(), await list(), opens]).toEqual(["Baseab", [], 1]);
});

it.each([[401, "needs_attention", []], [422, "saved", ["Baseab"]]] as const)(
  "after a load, a second refusal with the status %s gives the state %s, and one row at most", async (status, end, rows) => {
    await openProject();
    const works = network("save", problem("refused", status));
    type("Basea");
    await state("needs_attention");
    network("save", async () => {
      if (texts.snapshot().texts.length === 1) type("Baseab");
      return problem("refused", status)();
    });
    await load();
    await state(end);
    works();
    expect([await list(), server.text()]).toEqual([rows, "Base"]);
    if (rows.length === 0) return;
    type("Basec");
    await saved();
    expect([await list(), server.text()]).toEqual([rows, "Basec"]);
  });

it("keeps the request of a text when the Server refuses its repeat and the close of its key", async () => {
  await openProject();
  let saves = 0;
  const works = network("all", () => { saves += 1; return saves === 1 ? offline() : problem("authentication_required", 401)(); });
  type("Basea");
  await state("needs_attention");
  expect([texts.snapshot().texts.map(({ sent }) => sent !== undefined), saves]).toEqual([[true], 3]);
  works();
  await load();
  await saved();
  expect([server.text(), await list(), opens]).toEqual(["Basea", [], 1]);
});

it("reads the Editor Session again when the answer of a save has none, and then saves the next letter", async () => {
  await openProject();
  let [saves, reads] = [0, 0];
  network("save", (work) => { saves += 1; return saves === 1 ? lost(work) : work(); });
  network("session", (work) => { reads += 1; return reads < 3 ? offline() : work(); });
  type("Basea");
  expect(await texts.flush()).toBe(false);
  type("Baseab");
  await saved();
  expect([server.text(), saves, reads, await list(), opens]).toEqual(["Baseab", 3, 3, [], 1]);
});

it("opens the Project one time when the Server has no Editor Session after a save", async () => {
  await openProject();
  let [saves, reads] = [0, 0];
  network("save", (work) => { saves += 1; return saves === 1 ? lost(work) : work(); });
  network("session", () => { reads += 1; type(`Baseab${"c".repeat(reads)}`); return problem("resource_unavailable", 404)(); });
  type("Basea");
  await texts.flush();
  type("Baseab");
  await saved();
  expect([server.text(), reads, await list(), opens]).toEqual(["Baseabcc", 2, [], 2]);
});

it("puts the text of a candidate into the list when another browser changed the candidate", async () => {
  server.candidates.set(OPERATION, { target: candidateTarget(id("0f1")), text: "x" });
  await openProject();
  server.candidates.set(OPERATION, { target: candidateTarget(id("0f2")), text: "x2" });
  typeCandidate("x", "xy", id("0f1"));
  type("Basea");
  await saved();
  expect([server.text(), server.candidates.get(OPERATION)!.text, await list(), opens]).toEqual(["Basea", "x2", ["xy"], 2]);
});

it("opens the Project one time when each open gives the Session from before a save", async () => {
  await openProject();
  const same = server.open();
  const mount = () => { texts.adopt(same, { history, onChange, onEarlierBase: () => { opens += 1; setTimeout(mount, 5); } }); };
  mount();
  let saves = 0;
  network("save", (work) => { saves += 1; return saves === 1 ? lost(work) : work(); });
  network("session", problem("resource_unavailable", 404));
  type("Basea");
  await state("needs_attention");
  await pause(100);
  expect([opens, shown(), server.text(), saves]).toEqual([2, "Basea", "Basea", 2]);
});

it("saves the open Chapter while the text of another Chapter waits, and then puts that text into the list", async () => {
  server.chapters.set(OTHER_CHAPTER, { revision: id("0f8"), blocks: [paragraph("Other", SECOND)] });
  await openProject();
  const works = network("all", offline);
  type("Basea");
  await texts.flush();
  await texts.close();
  works();
  const closes = network("close", offline);
  const saves = network("save", offline);
  opens = 0;
  await openProject(OTHER_CHAPTER, 100);
  saves();
  typeBlocks(blockTexts({ [SECOND]: "Otherb" }));
  // The Chapter is saved, so an act can go. The page does not say so, because the store has a text with no end.
  await expect.poll(() => texts.snapshot().chapterSaved).toBe(true);
  expect([texts.snapshot().saveState, server.text(OTHER_CHAPTER), (await store()).texts, await list()]).toEqual(["saving", "Otherb", 1, []]);
  closes();
  texts.tryNow();
  await saved();
  expect(await list()).toEqual(["Basea"]);
  expect([server.text(), server.requests.length, (await store()).texts, opens]).toEqual(["Base", 1, 0, 1]);
});

it("waits for the save on its way before it moves the later letters of a Chapter that the page left", async () => {
  server.chapters.set(OTHER_CHAPTER, { revision: id("0f8"), blocks: [paragraph("Other", SECOND)] });
  await openProject();
  let answers = () => {};
  let refuses = false;
  const closes: Kind[] = [];
  network("close", (work) => { closes.push("close"); return work(); });
  network("save", async (work) => {
    await new Promise<void>((resolve) => { answers = resolve; });
    const refused = refuses;
    refuses = false;
    return refused ? problem("resource_unavailable", 409)() : work();
  });
  type("Basea");
  await expect.poll(() => texts.snapshot().texts[0]?.sent).toBeDefined();
  type("Baseab");
  const leave = () => texts.adopt(server.open(OTHER_CHAPTER), { onChange, onEarlierBase: () => { opens += 1; } });
  leave();
  expect(await list()).toEqual([]);
  await expect.poll(() => { answers(); return server.text(); }).toBe("Basea");
  await expect.poll(list).toEqual(["Baseab"]);
  expect([closes, (await store()).texts, opens]).toEqual([[], 0, 1]);
  // StoryOS does not take the save on its way. The other Chapter saves its letters.
  texts.adopt(server.open(), { onChange, onEarlierBase: () => { opens += 1; } });
  type("Based");
  await expect.poll(() => texts.snapshot().texts[0]?.sent).toBeDefined();
  leave();
  refuses = true;
  typeBlocks(blockTexts({ [SECOND]: "Otherb" }));
  await expect.poll(() => { answers(); return server.text(OTHER_CHAPTER); }).toBe("Otherb");
  await saved();
  expect([server.text(), (await list()).sort()]).toEqual(["Basea", ["Baseab", "Based"]]);
});

it("puts a text above the limit of one Author Edit into the list", async () => {
  await openProject();
  type("雨".repeat(400_000));
  await saved();
  expect([(await list()).map((text) => (text as string).length), server.requests, opens]).toEqual([[400_000], [], 2]);
});

it("saves the Chapter while a candidate from before the load gets no read, and then the candidate", async () => {
  server.candidates.set(OPERATION, { target: candidateTarget(id("0f1")), text: "x" });
  await openProject();
  const works = network("all", problem("authentication_required", 401));
  typeCandidate("x", "xy", id("0f1"));
  await state("needs_attention");
  await texts.close();
  works();
  const reads = network("candidate", offline);
  opens = 0;
  await openProject();
  type("Basea");
  await expect.poll(() => server.text()).toBe("Basea");
  expect([texts.snapshot().saveState, texts.snapshot().candidates.get(OWNER_KEY)!.text, server.requests.length]).toEqual(["saving", "xy", 1]);
  reads();
  // An answer that is no candidate is not asked again by itself, and it stops no letter of the Chapter.
  const refuses = network("candidate", problem("authentication_required", 401));
  await state("needs_attention");
  type("Baseab");
  await expect.poll(() => server.text()).toBe("Baseab");
  refuses();
  texts.tryNow();
  await saved();
  expect([server.candidates.get(OPERATION)!.text, await list(), opens]).toEqual(["xy", [], 1]);
  // The Proposal of a second text is closed at the next load.
  const down = network("all", problem("authentication_required", 401));
  typeCandidate("xy", "xyz", id("0f1"));
  await state("needs_attention");
  await texts.close();
  down();
  server.candidates.clear();
  await load();
  await saved();
  expect(await list()).toEqual(["xyz"]);
});

it("puts only the letters that no write took into the list when another page has the edit", async () => {
  await openProject();
  texts.pause();
  type("Basea");
  await texts.written();
  // The other page puts the same text into the list before the next letter.
  const database = await openDatabase(nameOf(server));
  const { texts: rows } = await takeTexts(database, "another page");
  await changeTexts(database, "another page", toList(rows, { project_scope: server.scope, journal_partition_id: `${OWNER}:${PROJECT}` }));
  type("Baseab");
  // A row of the list that comes during the write goes in too.
  texts.join(captureManuscriptChange([paragraph("Other")], [paragraph("Othera")])!);
  await expect.poll(async () => (await list()).sort()).toEqual(["Basea", "Baseab", "Othera"]);
  expect([texts.snapshot().lost, texts.snapshot().saveState, type("Baseabc")]).toEqual([true, "needs_attention", undefined]);
  texts.tryNow();
  // The editor stops at the refused input, and its text is in the list.
  expect([await texts.written(), (await list()).sort(), (await store()).texts]).toEqual([true, ["Basea", "Baseab", "Baseabc", "Othera"], 0]);
  // A page whose text is all in the store writes nothing.
  await load();
  type("Basec");
  const works = network("save", offline);
  await texts.flush();
  type("Basecd");
  await texts.written();
  await takeTexts(database, "another page");
  works();
  texts.tryNow();
  await expect.poll(() => texts.snapshot().lost).toBe(true);
  expect([await texts.written(), (await list()).length, (await store()).texts]).toEqual([true, 4, 2]);
  database.close();
});

it("gives each Project its own owner, and closes the earlier one first", async () => {
  await openProject();
  const works = network("save", offline);
  type("Basea");
  const [first, project] = [texts, server];
  server = createTextServer(OTHER_PROJECT);
  await openProject();
  expect([shown(), texts.snapshot().texts, first === texts, first.join(captureManuscriptChange([paragraph("Basea")], [paragraph("Baseab")])!)])
    .toEqual(["Base", [], false, undefined]);
  type("Other");
  await saved();
  works();
  expect([server.text(), project.text(), project.requests]).toEqual(["Other", "Base", []]);
  server = project;
  await openProject();
  await saved();
  expect([server.text(), await list()]).toEqual(["Basea", []]);
  expect(await openTexts(server)).toBe(texts);
});

it("gives the next owner the letters of an owner that still writes at its end", async () => {
  await openProject();
  texts.pause();
  type("Basea");
  type("Baseab");
  void texts.close();
  await openProject();
  await saved();
  expect([server.text(), await list(), opens]).toEqual(["Baseab", [], 2]);
});

it("opens the Project no second time when an open on a later Revision comes before the conflict of a save", async () => {
  await openProject();
  let answers = () => {};
  const works = network("save", async (work) => {
    await new Promise<void>((resolve) => { answers = resolve; });
    return work();
  });
  type("Basea");
  await expect.poll(() => texts.snapshot().texts[0]?.sent).toBeDefined();
  type("Baseab");
  server.write(CHAPTER, [paragraph("Base"), paragraph("new", SECOND)]);
  texts.adopt(server.newSession(), { history, onChange, onEarlierBase: () => { opens += 1; } });
  expect(shown()).toBe("Baseab");
  works();
  answers();
  await saved();
  expect([server.text(), shown(), await list(), opens]).toEqual(["Baseab\nnew", "Baseab\nnew", [], 1]);
});

it("changes nothing after its end, and the next page gets the Receipt of the same key", async () => {
  await openProject();
  let answers = () => {};
  const works = network("save", async (work) => {
    const answer = await work();
    await new Promise<void>((resolve) => { answers = resolve; });
    return answer;
  });
  type("Basea");
  await expect.poll(() => server.requests.length).toBe(1);
  await texts.close();
  const [ended, view] = [texts, texts.snapshot()];
  let changes = 0;
  subscribe(() => { changes += 1; });
  works();
  answers();
  const edit = captureManuscriptChange(view.blocks, [paragraph("Baseab")])!;
  expect([ended.join(edit), await ended.flush(), await ended.written(), await ended.close()]).toEqual([undefined, false, true, true]);
  ended.adopt(server.newSession());
  ended.installs(server.newSession());
  ended.tryNow();
  await ended.sentEnds(60_000);
  expect(changes).toBe(0);
  await load();
  await saved();
  expect([ended.snapshot() === view, server.text(), server.requests[0]!.key === server.requests[1]!.key, server.requests.length])
    .toEqual([true, "Basea", true, 2]);
});

it("is the one place of a deletion that the store does not take", async () => {
  await openProject();
  type("Basea");
  await texts.written();
  const room = fullDisk();
  const noDelete = vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
  type("Base");
  expect([await texts.written(), texts.snapshot().onlyOnPage]).toEqual([false, true]);
  noDelete.mockRestore();
  room();
  expect([await texts.written(), texts.snapshot().onlyOnPage]).toEqual([true, false]);
  await load();
  expect([shown(), server.requests]).toEqual(["Base", []]);
});

it("ends with the texts of a deleted Project, and writes and sends nothing after that", async () => {
  await openProject();
  const room = fullDisk();
  type("Basea");
  await state("needs_attention");
  room();
  expect(await texts.close(true)).toBe(true);
  texts.tryNow();
  globalThis.dispatchEvent(new Event("online"));
  await pause(400);
  expect([server.requests, await store()]).toEqual([[], { texts: 0, list: [] }]);
});

it("keeps the paragraph with no first line of its own after a load", async () => {
  server.write(CHAPTER, [{ ...paragraph("Base"), first_line: "flush" }]);
  await openProject();
  const works = network("save", offline);
  typeBlocks([paragraph("Base")]);
  await texts.flush();
  await texts.close();
  works();
  await openProject();
  await saved();
  expect([texts.snapshot().blocks, server.chapters.get(CHAPTER)!.blocks]).toEqual([[paragraph("Base")], [paragraph("Base")]]);
});

it("does not end, and keeps the other Project closed, when no place takes the last letters", async () => {
  await openProject();
  const room = fullDisk();
  type("Basea");
  await state("needs_attention");
  await expect(openTexts(createTextServer(OTHER_PROJECT))).rejects.toThrow("No place took");
  expect([await openTexts(server) === texts, type("Baseab") !== undefined, texts.snapshot().onlyOnPage]).toEqual([true, true, true]);
  room();
  texts.tryNow();
  await saved();
  expect([server.text(), await list()]).toEqual(["Baseab", []]);
});

/** A letter has no answer, and the page ends. The next page reads the Session, and then the save ends before the mount. */
async function saveEndsBeforeMount(letter: () => void): Promise<void> {
  await openProject();
  const works = network("save", offline);
  letter();
  await texts.flush();
  await texts.close();
  works();
  let goes = () => {};
  const gate = new Promise<void>((resolve) => { goes = resolve; });
  network("save", async (work) => { await gate; return work(); });
  opens = 0;
  texts = await openTexts(server);
  await texts.sentEnds(30);
  const read = server.open();
  goes();
  await expect.poll(() => texts.snapshot().texts.filter(({ sent }) => sent !== undefined)).toEqual([]);
  texts.adopt(read, { history, onChange, onEarlierBase: () => { void openProject(); } });
}
it("keeps the text of a save that ends between the read of an open and the mount", async () => {
  await saveEndsBeforeMount(() => { type("Base one"); });
  expect(shown()).toBe("Base one");
  type("Base onex");
  await saved();
  expect([server.text(), await list(), opens]).toEqual(["Base onex", [], 0]);
});
it("keeps one paragraph when the save of a new one ends before the mount and a letter waits in it", async () => {
  await saveEndsBeforeMount(() => {
    typeBlocks([...texts.snapshot().blocks, paragraph("Two", SECOND)]);
    const subscribed = subscribe(() => {
      if (texts.snapshot().texts.length !== 1 || texts.snapshot().texts[0]!.sent === undefined) return;
      subscribed();
      typeBlocks(blockTexts({ [SECOND]: "Twox" }));
    });
  });
  await saved();
  expect([server.text(), await list(), opens]).toEqual(["Base\nTwox", [], 0]);
});

it("takes no read from before a save of the page, also of a new Editor Session", async () => {
  await openProject();
  const part = { history, onChange, onEarlierBase: () => { opens += 1; } };
  const [same, other] = [server.open(), server.newSession()];
  type("Basea");
  await saved();
  for (const read of [same, other]) {
    texts.adopt(read, part);
    expect(shown()).toBe("Basea");
  }
  // The letter is typed back: the text of the save is under it.
  type("Base");
  texts.adopt(other, part);
  await saved();
  expect([server.text(), server.requests.length, opens]).toEqual(["Base", 2, 1]);
});

it("opens the Project one time when an open decision keeps the base of a conflict", async () => {
  await openProject();
  const same = server.open();
  server.write(CHAPTER, [paragraph("Base"), paragraph("new", SECOND)]);
  const mount = () => { texts.adopt(same, { history, onChange, onEarlierBase: () => { opens += 1; setTimeout(mount, 5); } }); };
  mount();
  type("Basea");
  await state("needs_attention");
  await pause(100);
  expect([opens, server.requests.length, shown(), await list()]).toEqual([2, 1, "Basea", []]);
  // The decision has its end, and the next part has the new base.
  texts.adopt(server.open(), { history, onChange, onEarlierBase: () => { opens += 1; } });
  await saved();
  expect([server.text(), opens]).toEqual(["Basea\nnew", 2]);
});

it("tells the Server which save a step of ⌘Z takes back", async () => {
  await openProject();
  const letter: InputMark = {};
  type("Basea", letter);
  await saved();
  type("Base", { move: "undo" });
  type("Baseb", {});
  await saved();
  expect(server.requests.map(({ request }) => request.compensated_source_sequence)).toEqual([undefined, "1", undefined]);
  expect([letter.action, history.noWayBack.get("2"), history.saves.actions, server.text()]).toEqual([1n, "barrier", ["3"], "Baseb"]);
});
