import type { Root } from "react-dom/client";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import "../support/short-poll.ts";

import type { MemoryEntryInspect } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { relativeTime } from "../../src/relative-time.ts";
import { OWNER, jsonResponse } from "./scenario.ts";
import { heldRequests, recordPages } from "./at-click-support.ts";
import { frames } from "./frames.ts";
import { memoryCommandAnswer, type MemoryCommandReply } from "./memory-command-answer.ts";
import { cardShown, renderSettingsCard } from "./settings-card-host.ts";

// The Memory section of the settings card (ADR 0094).
const PROJECT = "018f0000-0000-7001-8000-0000000d2001";
const SCOPE = { owner_user_id: OWNER, project_id: PROJECT };
const MEMORY = `/api/v1/projects/${PROJECT}/memory-entries`;
const CONVERSATION = "018f0000-0000-7001-8000-0000000d2002";
const CHAPTER = "018f0000-0000-7001-8000-0000000d2003";
const MARKUP = "<b>他看灯。</b>\nhttps://example.com/lamp";

const idOf = (number: number) => `018f0000-0000-7001-8000-0000000d21${String(number).padStart(2, "0")}`;
function entry(number: number, fields: Partial<MemoryEntryInspect>): MemoryEntryInspect {
  return { memory_entry_id: idOf(number),
    entry_number: String(number), version: "1", entry_type: "other", title: `条目${number}`,
    description: `描述${number}。`, text: `内容${number}。`, origin: "author_request",
    source: { kind: "conversation", conversation_id: CONVERSATION, availability: "available" },
    changed_at: `2026-11-1${number}T08:30:00.000Z`, ...fields };
}

// One entry for each case of the origin line, in the order of the query.
const ENTRIES: MemoryEntryInspect[] = [
  entry(4, { entry_type: "writing_preference", title: "语气", text: "克制。\n不用感叹号。" }),
  entry(2, { entry_type: "relationship", title: "林舟", text: MARKUP, origin: "conversation",
    source: { kind: "conversation", conversation_id: CONVERSATION, availability: "unavailable" } }),
  entry(3, { entry_type: "relationship", title: "阿青", origin: "chapter",
    source: { kind: "chapter", chapter_id: CHAPTER, title: "渡口", availability: "available" } }),
  entry(1, { title: "旧事", origin: "chapter",
    source: { kind: "chapter", chapter_id: CHAPTER, title: null, availability: "unavailable" } }),
];

type Answer = Response | Error | MemoryCommandReply;

/** An answer that the test gives later with `give`. */
function held() {
  let give: (answer: Answer) => void = () => {};
  const answer = new Promise<Answer>((resolve) => { give = resolve; });
  return { answer, give };
}

type Sent = { method: string; path: string; key: string | null; nonce: string | null; body: unknown };

/** The record of the requests of one fake Server. Each test has its own. */
type ServerRecord = {
  /** Each request that the fake does not expect, also a request after the end of the test. Each test ends with none. */
  unexpected: string[];
  /** The path of each delete that the fake got, in the order of their arrival. */
  deletePaths: string[];
  /** The number of requests whose answer the fake did not give. */
  open: number;
  closed: boolean;
};
// The records of the fake Servers of the test.
const servers: ServerRecord[] = [];
/** The paths of the deletes of the newest fake Server of the test. */
const deletePaths = () => servers.at(-1)?.deletePaths ?? [];

/**
 * A fake Server whose answer to each read of the Memory Entries is the next item of `reads`, whose answer to each
 * delete is the next item of `deletes`, and whose answer to each change is the next item of `updates`. An item of
 * `challenges` is the answer to the next Command Challenge in place of a nonce. The fake serves only the exact method,
 * Project, and target of each request of the page: a change or a delete goes only to an entry of a read that it served.
 * Each other request, and each request after the end of the test, throws and goes into `unexpected`.
 */
function fakeServer(reads: (Answer | Promise<Answer>)[], deletes: (Answer | Promise<Answer>)[] = [],
  updates: (Answer | Promise<Answer>)[] = [],
  { challenges = [], instructionSaves = [] }: { challenges?: Answer[]; instructionSaves?: Promise<Answer>[] } = {}) {
  const paths: string[] = [];
  const sent: Sent[] = [];
  // The number of deletes whose answer the fake gave.
  const answered = { deletes: 0 };
  const nonces = new Map<string, string>();
  const record: ServerRecord = { unexpected: [], deletePaths: [], open: 0, closed: false };
  servers.push(record);
  // The entries of the reads that the fake served.
  const listedIds = new Set<string>();
  const entryTarget = (path: string) => path.startsWith(`${MEMORY}/`) && listedIds.has(path.slice(MEMORY.length + 1));
  const refuse = (request: string) => {
    record.unexpected.push(request);
    throw new Error(`unexpected request ${request}`);
  };
  const serve = async (input: RequestInfo | URL, init: RequestInit | undefined): Promise<Response> => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = init?.method ?? "GET";
    paths.push(path);
    if (record.closed) refuse(`late ${method} ${path}`);
    const key = new Headers(init?.headers).get("idempotency-key") ?? "";
    const give = (answer: Answer | undefined, kind: string) => {
      if (answer === undefined) throw new Error(`no ${kind} answer`);
      if (answer instanceof Error) throw answer;
      return typeof answer === "function" ? answer(key) : answer;
    };
    if (method !== "GET") {
      const headers = new Headers(init?.headers);
      sent.push({ method, path, key: headers.get("idempotency-key"), nonce: headers.get("x-storyos-anti-forgery"),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    }
    if (method === "POST" && path === `/api/v1/projects/${PROJECT}/anti-forgery-challenges`) {
      const refused = challenges.shift();
      if (refused !== undefined) return give(refused, "challenge");
      // As the Server, one nonce for each idempotency key: "a" * 64 for the first key, then "b" * 64.
      const key = (JSON.parse(String(init?.body)) as { idempotency_key: string }).idempotency_key;
      if (!nonces.has(key)) nonces.set(key, String.fromCharCode(97 + nonces.size).repeat(64));
      const nonce = nonces.get(key)!;
      return jsonResponse({ nonce, expires_at: "2026-11-17T12:05:00.000Z",
        limit_profile_revision: "storyos.foundation.absolute.v1" });
    }
    if (method === "PUT" && entryTarget(path)) return give(await updates.shift(), "update");
    if (method === "DELETE" && entryTarget(path)) {
      record.deletePaths.push(path);
      const answer = await deletes.shift();
      answered.deletes += 1;
      return give(answer, "delete");
    }
    if (method === "PUT" && path === `/api/v1/projects/${PROJECT}/instruction`) {
      return give(await instructionSaves.shift(), "instruction");
    }
    if (method === "GET" && path === `/api/v1/projects/${PROJECT}/instruction`) {
      return jsonResponse({ schema_id: "storyos.query.project-instruction.response.v1",
        correlation_id: "018f0000-0000-7001-8000-0000000d2011", project_scope: SCOPE, instruction: null });
    }
    if (method === "GET" && path === MEMORY) {
      const answer = give(await reads.shift(), "read");
      // The entries of a read that the page gets are the targets of its changes and deletes.
      const body = await answer.clone().json().catch(() => undefined) as { entries?: MemoryEntryInspect[] } | undefined;
      for (const item of body?.entries ?? []) listedIds.add(item.memory_entry_id);
      return answer;
    }
    return refuse(`${method} ${path}`);
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    record.open += 1;
    try {
      return await serve(input, init);
    } finally {
      record.open -= 1;
    }
  };
  return { paths, sent, fetchImpl, answered };
}

// The Project of the answers of the fake Server.
const PROJECT_ANSWER = { scope: SCOPE, title: "渡口" };
const deleted = (effect: Record<string, unknown> & { kind: string }) =>
  memoryCommandAnswer("deleteMemoryEntry", effect, PROJECT_ANSWER);

const challengeRefused = () => jsonResponse({ schema_id: "storyos.problem.v1", code: "challenge_invalid",
  message: "The challenge is invalid." }, 422);

const applied = (memoryEntryId: string) => deleted({ kind: "authoritative_applied", memory_entry_id: memoryEntryId,
  version: "2", memory_revision: "9", project_activity_position: "7" });

/** The answer of a read with `entries`. After the fake serves it, a change or a delete can go to each of them. */
function listed(entries: MemoryEntryInspect[], scope = SCOPE) {
  return jsonResponse({ schema_id: "storyos.query.memory-entries.response.v1",
    correlation_id: "018f0000-0000-7001-8000-0000000d2012", project_scope: scope, entries });
}

/**
 * A crypto whose random values throw while `gate.fails` is true: the identity of a command then throws before its
 * first request, and the promise of the command rejects.
 */
function failingRandom() {
  const gate = { fails: false };
  const cryptoImpl: Crypto = {
    subtle: crypto.subtle,
    randomUUID: () => crypto.randomUUID(),
    getRandomValues: <T extends ArrayBufferView<ArrayBuffer>>(array: T): T => {
      if (gate.fails) throw new Error("no random values");
      return crypto.getRandomValues(array);
    },
  };
  return { gate, cryptoImpl };
}

const roots: Root[] = [];
// The card of the newest `settingsPage` of the test.
let shownCard: ReturnType<typeof renderSettingsCard> | undefined;

/**
 * Opens the settings card and its section 记忆, as the author sees it before a click. Gives each close and each source
 * that the card gave to its owner.
 */
async function settingsPage(fetchImpl: typeof fetch, cryptoImpl: Crypto = crypto) {
  for (const earlier of roots.splice(0)) earlier.unmount();
  shownCard = renderSettingsCard({ scope: SCOPE, fetchImpl, cryptoImpl });
  const { root, events } = shownCard;
  roots.push(root);
  await expect.poll(() => document.querySelector("[data-project-instruction]")).not.toBeNull();
  document.querySelector<HTMLButtonElement>('[data-settings-item="memory"]')!.click();
  await expect.poll(() => section()?.checkVisibility()).toBe(true);
  return events;
}

const section = () => document.querySelector<HTMLElement>("[data-memory-section]");
/** The titles of the list of 记忆. */
const titles = () => [...document.querySelectorAll("[data-memory-item]")].map((title) => title.textContent);
/** The controls and the sentence of the entry `number`, when it is the selected entry. */
const actions = (number: number) => [...document.querySelectorAll(
  `[data-memory-entry="${number}"] [data-memory-entry-actions] > *`)].map((element) => element.textContent);
/** Selects the entry `number` in the list, and waits until it shows at the right. */
async function choose(number: number) {
  if (document.querySelector(`[data-memory-entry="${number}"]`) !== null) return;
  // The item shows when the list of the read shows (issue 2313).
  await expect.poll(() => document.querySelector(`[data-memory-item="${number}"]`)).not.toBeNull();
  document.querySelector<HTMLButtonElement>(`[data-memory-item="${number}"]`)!.click();
  await expect.poll(() => document.querySelector(`[data-memory-entry="${number}"]`)).not.toBeNull();
}
async function press(number: number, control: string) {
  await choose(number);
  document.querySelector<HTMLButtonElement>(`[data-memory-entry="${number}"] [data-memory-${control}]`)!.click();
}
/** The time of the origin line of an entry that changed at `time`. */
const shortTime = (time: string) => relativeTime(new Date(time), new Date());
/** Shows the section `key` of the card, and waits until it shows. */
async function showSection(key: string) {
  document.querySelector<HTMLButtonElement>(`[data-settings-item="${key}"]`)!.click();
  await expect.poll(() => document.querySelector(`[data-settings-panel="${key}"]`)?.checkVisibility()).toBe(true);
}
/**
 * Sends the held deletes with a close of the card (ADR 0133), and shows the card again at once at the section `key`, as
 * the gear control does. The card stays mounted while a sent delete waits.
 */
async function sendHeld(key = "memory") {
  document.querySelector<HTMLButtonElement>("[data-return-to-writing]")!.click();
  shownCard!.open();
  await expect.poll(cardShown).toBe(true);
  await showSection(key);
}
/** Presses 删除 of the entry `number`, and waits until it leaves the list. */
async function remove(number: number) {
  await press(number, "delete");
  await expect.poll(() => document.querySelector(`[data-memory-item="${number}"]`)).toBeNull();
}
/** Waits until the fake Server got one more delete of the entry `number` than at `before`. */
const sentAgain = async (number: number, send: () => Promise<void>) => {
  const count = () => deletePaths().filter((path) => path === `${MEMORY}/${idOf(number)}`).length;
  const before = count();
  await send();
  await expect.poll(count).toBe(before + 1);
};
/** Presses 删除 of the entry `number`, sends the delete with a close of the card, and waits until it is sent. */
async function deleteAndSend(number: number) {
  await sentAgain(number, async () => {
    await remove(number);
    await sendHeld();
  });
}
/**
 * A change that the page does not make, or a request that it does not send, has no condition to wait for: the test waits
 * 100 ms, and then reads the page or the record of the fake Server.
 */
const nothingMore = () => new Promise((resolve) => setTimeout(resolve, 100));
/** Waits until the page sent `count` deletes. An entry leaves the list at the click (ADR 0123), before its delete. */
const deletesSent = (server: { sent: Sent[] }, count: number) => expect.poll(() =>
  server.sent.filter((item) => item.method === "DELETE").length).toBe(count);
// The sentence where the entries come from and the status of the foot are in each state, so a test that reads the state
// leaves them out.
const sectionText = () => [...section()?.querySelectorAll("p:not([data-memory-source], [data-memory-foot-status]), button") ?? []]
  .map((element) => element.textContent);

// The end of a test removes the page, and then waits until no request of a fake Server is open. A request after that
// is a failure of the test. A request can come later still (after the answer of a Command Challenge, before its
// delete), so the records stay, and the end of the file examines each of them again.
const ended: { test: string | undefined; record: ServerRecord }[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) root.unmount();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  const records = servers.splice(0);
  await expect.poll(() => records.map((server) => server.open)).toEqual(records.map(() => 0));
  for (const server of records) server.closed = true;
  ended.push(...records.map((record) => ({ test: expect.getState().currentTestName, record })));
  expect(records.flatMap((server) => server.unexpected)).toEqual([]);
});
afterAll(() => {
  expect(ended.filter((item) => item.record.unexpected.length > 0)
    .map((item) => ({ test: item.test, unexpected: item.record.unexpected }))).toEqual([]);
});

/** The title, the text, the origin, the links, the time, and the controls of the entry at the right. */
function shownEntry() {
  const item = document.querySelector<HTMLElement>("[data-memory-file] [data-memory-entry]")!;
  return { title: item.querySelector("h3")?.firstChild?.textContent,
    text: item.querySelector(".memory-entry-text")?.textContent,
    origin: item.querySelector("[data-memory-entry-origin]")?.textContent,
    originKind: item.querySelector("[data-memory-entry-origin]")?.getAttribute("data-memory-entry-origin"),
    links: [...item.querySelectorAll("a")].map((link) => link.getAttribute("href")),
    time: item.querySelector("time")?.textContent,
    controls: [...item.querySelectorAll("input, textarea, select, button")].map((control) => control.textContent) };
}

it("lists each entry below the name of its type, and shows the selected entry with its origin line and its time",
  async () => {
    await settingsPage(fakeServer([listed(ENTRIES)]).fetchImpl);
    await expect.poll(titles).toEqual(["语气", "林舟", "阿青", "旧事"]);
    const headings = [...document.querySelectorAll(".settings-section > h2")].map((heading) => heading.textContent);
    expect(headings).toEqual(["项目指令", "记忆", "人物", "正文"]);
    expect([...section()!.querySelectorAll("[data-memory-list] > li")].map((item) =>
      item.hasAttribute("data-memory-group") ? `# ${item.textContent}` : item.textContent)).toEqual(
      ["# 写作偏好", "语气", "# 关系", "林舟", "阿青", "# 其他", "旧事"]);
    // The first entry is selected.
    const chosen = () => document.querySelector('[data-memory-item][aria-current="true"]')?.textContent;
    expect(chosen()).toBe("语气");
    const shown = [];
    for (const number of [4, 2, 3, 1]) {
      await choose(number);
      shown.push(shownEntry());
    }
    const at = (day: number) => shortTime(`2026-11-1${day}T08:30:00.000Z`);
    expect([chosen(), shown]).toEqual(["旧事", [
      { title: "语气", text: "克制。\n不用感叹号。", origin: "你让助手记住的", originKind: "conversation",
        links: [`/projects/${PROJECT}?conversation=${CONVERSATION}`], time: at(4), controls: ["编辑", "删除"] },
      { title: "林舟", text: MARKUP, origin: "来自对话来源已不可用", originKind: "unavailable", links: [], time: at(2),
        controls: ["编辑", "删除"] },
      { title: "阿青", text: "内容3。", origin: "来自章节《渡口》", originKind: "chapter",
        links: [`/projects/${PROJECT}?chapter=${CHAPTER}`], time: at(3), controls: ["编辑", "删除"] },
      { title: "旧事", text: "内容1。", origin: "来源已不可用", originKind: "unavailable", links: [], time: at(1),
        controls: ["编辑", "删除"] },
    ]]);
    // The text is data: the markup is text, and the address in it is not a link. The place of the flag is empty.
    expect(section()!.querySelector("b")).toBeNull();
    await choose(2);
    expect(section()!.querySelector("[data-memory-entry-flag]")?.childNodes.length).toBe(0);
    // The full time shows at hover.
    await userEvent.hover(section()!.querySelector<HTMLElement>("[data-memory-entry] time")!);
    await expect.poll(() => document.querySelector("[data-hover-name]")?.textContent).toBe(new Intl.DateTimeFormat("zh-CN",
      { dateStyle: "long", timeStyle: "short" }).format(new Date("2026-11-12T08:30:00.000Z")));
  });

it("shows 可能已过时, the reason, the source, and the sentence on a flagged entry", async () => {
  const flag = (source: NonNullable<MemoryEntryInspect["source"]>) =>
    ({ reason: "第三章说桥在下游。", source, flagged_at: "2026-11-17T09:00:00.000Z" });
  const flagged = [
    entry(1, { flag: flag({ kind: "chapter", chapter_id: CHAPTER, title: "渡口", availability: "available" }) }),
    entry(2, { flag: flag({ kind: "conversation", conversation_id: CONVERSATION, availability: "available" }) }),
    entry(3, { flag: flag({ kind: "chapter", chapter_id: CHAPTER, title: null, availability: "unavailable" }) }),
  ];
  await settingsPage(fakeServer([listed(flagged)]).fetchImpl);
  await expect.poll(titles).toEqual(["条目1", "条目2", "条目3"]);
  const shown = [];
  for (const number of [1, 2, 3]) {
    await choose(number);
    const item = document.querySelector<HTMLElement>("[data-memory-entry]")!;
    const place = item.querySelector(".memory-entry-text + [data-memory-entry-flag=flagged]");
    const source = place?.querySelector("[data-memory-flag-source]");
    shown.push([item.querySelector("h3 [data-memory-flag-tag]")?.textContent,
      [...place?.querySelectorAll("p") ?? []].map((line) => line.textContent),
      source?.getAttribute("data-memory-flag-source"), source?.getAttribute("href") ?? null,
      item.querySelector(".memory-entry-text")?.textContent, shownEntry().controls]);
  }
  // 可能已过时 is a tag after the title, and the note below the text has the reason, the source, and the sentence.
  const lines = (source: string) => ["第三章说桥在下游。", source, "改成对的内容，或删除这条记忆。"];
  expect(shown.map(([tag, ...rest]) => [tag === "可能已过时", ...rest])).toEqual([
    [true, lines("来自章节《渡口》"), "chapter", `/projects/${PROJECT}?chapter=${CHAPTER}`, "内容1。", ["编辑", "删除"]],
    [true, lines("来自对话"), "conversation", `/projects/${PROJECT}?conversation=${CONVERSATION}`, "内容2。", ["编辑", "删除"]],
    [true, lines("来源已不可用"), "unavailable", null, "内容3。", ["编辑", "删除"]],
  ]);
});

/** The foot of the list of the section `place`, with the text of its controls. */
const foot = (place = section()) => place?.querySelector("[data-memory-foot]")?.textContent ?? null;
const pressUndo = (place = section()) => place!.querySelector<HTMLButtonElement>("[data-memory-undo]")!.click();
/** The row of the list, or 撤销, that has the focus. */
const focusedRow = () => {
  const at = document.activeElement;
  return at?.getAttribute("data-memory-item") ?? at?.getAttribute("data-character-name")
    ?? (at?.hasAttribute("data-memory-undo") === true ? "撤销" : at?.tagName);
};
/** The number of landing marks of the row of the entry `number` in 记忆, or of the name `name` in 人物. */
const marks = (number: number | string) => document.querySelector(typeof number === "number"
  ? `[data-memory-item="${number}"]` : `[data-character-name="${number}"]`)?.getAttribute("data-landing-round") ?? null;

// ADR 0133: 删除 asks nothing. The entry leaves the list, the next entry shows, and the foot has 撤销. Each 撤销 takes
// back the last held delete. Nothing goes to the Server before the card leaves the screen.
it("holds a delete at 删除 with no question, and each 撤销 takes back the last one with the landing mark on its row", async () => {
  const server = fakeServer([listed(ENTRIES)]);
  await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await remove(4);
  await expect.poll(() => [titles(), shownEntry().title, focusedRow(), foot()])
    .toEqual([["林舟", "阿青", "旧事"], "林舟", "2", "已删除。撤销"]);
  await remove(3);
  await expect.poll(() => [titles(), shownEntry().title, focusedRow(), foot()])
    .toEqual([["林舟", "旧事"], "旧事", "1", "已删除 2 条。撤销"]);
  pressUndo();
  await expect.poll(() => [titles(), shownEntry().title, focusedRow(), foot(), marks(3)])
    .toEqual([["林舟", "阿青", "旧事"], "阿青", "3", "已删除。撤销", "1"]);
  pressUndo();
  await expect.poll(() => [titles(), shownEntry().title, focusedRow(), foot(), marks(4)])
    .toEqual([["语气", "林舟", "阿青", "旧事"], "语气", "4", "已恢复。", "1"]);
  // 已恢复。 goes at the next 删除.
  await remove(1);
  await expect.poll(foot).toBe("已删除。撤销");
  expect(server.sent).toEqual([]);
});

it("gives the focus to 撤销 when the last entry of the list goes, and to its row when 撤销 takes it back", async () => {
  const server = fakeServer([listed([ENTRIES[0]!, character(5, "林舟")])]);
  await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await remove(4);
  await expect.poll(() => [titles(), focusedRow(), foot(), sectionText()])
    .toEqual([[], "撤销", "已删除。撤销", ["这里还没有人物以外的记忆。", "撤销"]]);
  pressUndo();
  await expect.poll(() => [titles(), focusedRow(), foot()]).toEqual([["语气"], "4", "已恢复。"]);
  expect(server.sent).toEqual([]);
});

it("removes a deleted entry and an entry that was deleted before, with no sentence", async () => {
  const [first, second] = [ENTRIES[0]!.memory_entry_id, ENTRIES[1]!.memory_entry_id];
  const server = fakeServer([listed(ENTRIES)],
    [applied(first), deleted({ kind: "no_effect", reason: "already_deleted" })]);
  await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await deleteAndSend(4);
  await expect.poll(titles).toEqual(["林舟", "阿青", "旧事"]);
  await deletesSent(server, 1);
  await deleteAndSend(2);
  await expect.poll(titles).toEqual(["阿青", "旧事"]);
  await deletesSent(server, 2);
  expect(section()!.querySelector("[role=alert]")).toBeNull();
  const deletes = server.sent.filter((item) => item.method === "DELETE");
  expect(deletes.map((item) => [item.path, (item.body as { delete_memory_entry_input: { expected_version: string } })
    .delete_memory_entry_input.expected_version])).toEqual([[`${MEMORY}/${first}`, "1"], [`${MEMORY}/${second}`, "1"]]);
  expect(new Set(deletes.map((item) => item.key)).size).toBe(2);
  expect(server.paths.filter((path) => path === MEMORY).length).toBe(1);
});

it("reads the list again after a changed entry, and shows the changed entry with one sentence", async () => {
  const changed = [{ ...ENTRIES[0]!, version: "2", text: "克制。" }, ...ENTRIES.slice(1)];
  const server = fakeServer([listed(ENTRIES), listed(changed)], [deleted({ kind: "conflicted", reason: "entry_changed" })]);
  await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await deleteAndSend(4);
  await expect.poll(() => actions(4)).toEqual(["删除", "这条记忆已经改变，没有删除。"]);
  await expect.poll(() => document.querySelector('[data-memory-entry="4"] .memory-entry-text')?.textContent)
    .toBe("克制。");
  expect([server.paths.filter((path) => path === MEMORY).length, titles().length]).toEqual([2, 4]);
});

it("keeps the entry after a failed delete with one sentence, and the next send has the same key", async () => {
  const first = ENTRIES[0]!.memory_entry_id;
  const server = fakeServer([listed(ENTRIES)], [new TypeError("Failed to fetch"), applied(first)]);
  await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await deleteAndSend(4);
  await expect.poll(() => actions(4)).toEqual(["删除", "无法删除这条记忆，请稍后再试。"]);
  expect(titles()).toEqual(["语气", "林舟", "阿青", "旧事"]);
  await deleteAndSend(4);
  await expect.poll(titles).toEqual(["林舟", "阿青", "旧事"]);
  // One Command Challenge, and one idempotency key for the delete intent.
  const sent = server.sent.map((item) => [item.method, item.key]);
  const key = sent[1]?.[1];
  expect([typeof key, sent]).toEqual(["string", [["POST", null], ["DELETE", key], ["DELETE", key]]]);
});

it("sends the next delete with a new idempotency key and a new Challenge after a refused Challenge", async () => {
  const first = ENTRIES[0]!.memory_entry_id;
  const server = fakeServer([listed(ENTRIES)], [challengeRefused(), applied(first)]);
  await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await deleteAndSend(4);
  await expect.poll(() => actions(4)).toEqual(["删除", "无法删除这条记忆，请稍后再试。"]);
  await deleteAndSend(4);
  await expect.poll(titles).toEqual(["林舟", "阿青", "旧事"]);
  await deletesSent(server, 2);
  const sent = server.sent.map((item) => [item.method, item.key, item.nonce]);
  const [refusedKey, retryKey] = [sent[1]?.[1], sent[3]?.[1]];
  expect([typeof refusedKey, typeof retryKey, refusedKey === retryKey, sent]).toEqual(["string", "string", false,
    [["POST", null, null], ["DELETE", refusedKey, "a".repeat(64)], ["POST", null, null],
      ["DELETE", retryKey, "b".repeat(64)]]]);
});

it("keeps the step and the key of each entry apart when the author deletes two entries", async () => {
  const [first, second] = [ENTRIES[0]!.memory_entry_id, ENTRIES[1]!.memory_entry_id];
  const failure = held();
  const server = fakeServer([listed(ENTRIES)], [failure.answer, applied(second), applied(first)]);
  await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await deleteAndSend(4);
  // While the delete of entry 4 is sent, the entry is not in the list, and 删除 of entry 2 holds only entry 2.
  await remove(2);
  expect([actions(4), titles(), foot()]).toEqual([[], ["阿青", "旧事"], "已删除。撤销"]);
  // The failure selects its entry. The held delete stays.
  failure.give(new TypeError("Failed to fetch"));
  await expect.poll(() => actions(4)).toEqual(["删除", "无法删除这条记忆，请稍后再试。"]);
  expect([titles(), foot()]).toEqual([["语气", "阿青", "旧事"], "已删除。撤销"]);
  // The applied delete of entry 2 does not remove the delete intent of entry 4.
  await sendHeld();
  await expect.poll(titles).toEqual(["语气", "阿青", "旧事"]);
  await deletesSent(server, 2);
  await choose(4);
  expect(actions(4)).toEqual(["删除", "无法删除这条记忆，请稍后再试。"]);
  await deleteAndSend(4);
  await expect.poll(titles).toEqual(["阿青", "旧事"]);
  await deletesSent(server, 3);
  const deletes = server.sent.filter((item) => item.method === "DELETE").map((item) => [item.path, item.key]);
  const [firstKey, secondKey] = [deletes[0]?.[1], deletes[1]?.[1]];
  expect([typeof firstKey, firstKey === secondKey, deletes]).toEqual(["string", false,
    [[`${MEMORY}/${first}`, firstKey], [`${MEMORY}/${second}`, secondKey], [`${MEMORY}/${first}`, firstKey]]]);
});

it("does not show again a deleted entry when an earlier read gives it later", async () => {
  const second = ENTRIES[1]!.memory_entry_id;
  const reread = held();
  const changed = [{ ...ENTRIES[0]!, version: "2", text: "克制。" }, ...ENTRIES.slice(1)];
  const server = fakeServer([listed(ENTRIES), reread.answer],
    [deleted({ kind: "conflicted", reason: "entry_changed" }), applied(second)]);
  await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await deleteAndSend(4);
  await expect.poll(() => server.paths.filter((path) => path === MEMORY).length).toBe(2);
  // The read after the changed entry is open, and the author deletes entry 2. The entry leaves at the click
  // (ADR 0123), so the test waits for the answer of the delete.
  await deleteAndSend(2);
  await expect.poll(() => server.answered.deletes).toBe(2);
  await expect.poll(titles).toEqual(["语气", "阿青", "旧事"]);
  reread.give(listed(changed));
  await choose(4);
  await expect.poll(() => document.querySelector('[data-memory-entry="4"] .memory-entry-text')?.textContent)
    .toBe("克制。");
  expect([titles(), actions(4)]).toEqual([["语气", "阿青", "旧事"], ["删除", "这条记忆已经改变，没有删除。"]]);
});

// ADR 0133: at 删除, the entry leaves the list, and the hide of the card sends the delete. It stays away while the
// Command Challenge waits (ADR 0123). At `changed` or `failed` it is in its place again with the sentence of `main`.
const ALL = ["语气", "林舟", "阿青", "旧事"];
const AWAY = ["林舟", "阿青", "旧事"];
it.each([
  { name: "deleted", answer: (): Answer => applied(ENTRIES[0]!.memory_entry_id), reads: 1, end: [] as string[] },
  { name: "changed", answer: (): Answer => deleted({ kind: "conflicted", reason: "entry_changed" }), reads: 2,
    end: ["删除", "这条记忆已经改变，没有删除。"] },
  { name: "a failed request", answer: (): Answer => new TypeError("Failed to fetch"), reads: 1,
    end: ["删除", "无法删除这条记忆，请稍后再试。"] },
  { name: "a refused Challenge", answer: challengeRefused, reads: 1, end: ["删除", "无法删除这条记忆，请稍后再试。"] },
])("takes the entry away at the click of 删除, and shows the page of $name after the answer of its send", async ({
  answer, reads, end }) => {
  const server = fakeServer([listed(ENTRIES), listed(ENTRIES)], [answer()]);
  const challenge = heldRequests(server.fetchImpl);
  await settingsPage(challenge.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  const pages = recordPages(titles);
  await remove(4);
  expect(server.sent).toEqual([]);
  await sendHeld();
  await expect.poll(challenge.held).toBe(1);
  expect(titles()).toEqual(AWAY);
  challenge.release();
  await deletesSent(server, 1);
  await expect.poll(() => ({ actions: actions(4), reads: server.paths.filter((path) => path === MEMORY).length }))
    .toEqual({ actions: end, reads });
  expect(pages.stop()).toEqual(end.length === 0 ? [ALL, AWAY] : [ALL, AWAY, ALL]);
});

// A read during the wait does not show the entry. At a failure, the entry shows again only when the newest read has it.
it.each([
  { name: "has the entry", later: ENTRIES, end: ALL },
  { name: "does not have the entry", later: ENTRIES.slice(1), end: AWAY },
])("keeps the entry away over a read during the wait that $name, and shows the newest read at a failure", async ({
  later, end }) => {
  const failure = held();
  const server = fakeServer([listed(ENTRIES), listed(later)],
    [failure.answer, deleted({ kind: "conflicted", reason: "entry_changed" })]);
  await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  const pages = recordPages(titles);
  await deleteAndSend(4);
  await deletesSent(server, 1);
  // The changed entry 2 starts a read of the list, which answers during the wait of entry 4.
  await deleteAndSend(2);
  await expect.poll(() => server.paths.filter((path) => path === MEMORY).length).toBe(2);
  await expect.poll(() => actions(2)).toEqual(["删除", "这条记忆已经改变，没有删除。"]);
  failure.give(new TypeError("Failed to fetch"));
  await expect.poll(titles).toEqual(end);
  // Entry 2 also leaves at its click, and it is there again with its sentence.
  const both = ["阿青", "旧事"];
  expect(pages.stop()).toEqual(end.length === ALL.length ? [ALL, AWAY, both, AWAY, ALL] : [ALL, AWAY, both, AWAY]);
});

it("shows the name of each type in the order of the query, and no group 人物", async () => {
  const types = ["writing_preference", "foreshadowing", "character", "relationship", "major_event", "other"] as const;
  await settingsPage(fakeServer([listed(types.map((entryType, index) => entry(index + 1, { entry_type: entryType })))])
    .fetchImpl);
  await expect.poll(() => [...document.querySelectorAll("[data-memory-group]")].map((name) => name.textContent))
    .toEqual(["写作偏好", "伏笔", "关系", "重大事件", "其他"]);
  expect(titles()).toEqual(["条目1", "条目2", "条目4", "条目5", "条目6"]);
});

it("shows one sentence in each section for a Project with no entry", async () => {
  await settingsPage(fakeServer([listed([])]).fetchImpl);
  await expect.poll(sectionText).toEqual(["助手还没有记住任何内容。"]);
  expect(document.querySelectorAll("[data-memory-group]").length).toBe(0);
  expect([...document.querySelectorAll("[data-character-section] :is(p:not([data-character-source], [data-memory-foot-status]), input, li)")]
    .map((element) => element.textContent)).toEqual(["助手还没有记住任何内容。"]);
});

it("reads again after a failed read, and the Project Instruction section stays usable", async () => {
  const foreign = { owner_user_id: OWNER, project_id: "018f0000-0000-7001-8000-0000000d2004" };
  const server = fakeServer([new TypeError("Failed to fetch"), listed(ENTRIES.slice(0, 1), foreign),
    listed(ENTRIES.slice(0, 1))]);
  await settingsPage(server.fetchImpl);
  await expect.poll(sectionText).toEqual(["无法读取记忆，请稍后再试。", "重新读取"]);
  // The section "人物" shows the same failure of the one read (#1793).
  expect([...document.querySelectorAll("[data-character-section] :is(p:not([data-character-source], [data-memory-foot-status]), button)")]
    .map((element) => element.textContent)).toEqual(["无法读取记忆，请稍后再试。", "重新读取"]);
  const field = document.querySelector<HTMLTextAreaElement>("[data-project-instruction]")!;
  expect([field.readOnly, document.querySelector<HTMLButtonElement>("[data-project-instruction-save]")?.disabled])
    .toEqual([false, false]);

  // A response of another Project Scope is a failed read too.
  document.querySelector<HTMLButtonElement>("[data-memory-read-again]")!.click();
  await expect.poll(() => server.paths.filter((path) => path === MEMORY).length).toBe(2);
  await expect.poll(sectionText).toEqual(["无法读取记忆，请稍后再试。", "重新读取"]);
  document.querySelector<HTMLButtonElement>("[data-memory-read-again]")!.click();
  await expect.poll(titles).toEqual(["语气"]);
  expect(server.paths.filter((path) => path === MEMORY).length).toBe(3);
});

// The section "人物" of the settings card (ADR 0101).
const characters = () => document.querySelector<HTMLElement>("[data-character-section]");
const names = () => [...document.querySelectorAll("[data-character-name]")].map((name) => name.textContent);
const chosenName = () => document.querySelector('[data-character-name][aria-current="true"]')?.textContent;
const fileEntries = () => [...document.querySelectorAll("[data-character-entry]")]
  .map((item) => item.getAttribute("data-character-entry"));
const searchFor = (text: string) => {
  const field = document.querySelector<HTMLInputElement>("[data-character-search]")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};
const pressInFile = (number: number, control: string) => document.querySelector<HTMLButtonElement>(
  `[data-character-entry="${number}"] [data-memory-${control}]`)!.click();
async function deleteAndSendInFile(number: number) {
  await sentAgain(number, async () => {
    pressInFile(number, "delete");
    await expect.poll(() => document.querySelector(`[data-character-entry="${number}"]`)).toBeNull();
    await sendHeld("characters");
  });
}
/** Opens the section "人物" with `entries`. `later` has the answers of the reads after the first read. */
async function openCharacters(entries: MemoryEntryInspect[], deletes: (Answer | Promise<Answer>)[] = [],
  later: (Answer | Promise<Answer>)[] = []) {
  const server = fakeServer([listed(entries), ...later], deletes);
  const events = await settingsPage(server.fetchImpl);
  document.querySelector<HTMLButtonElement>('[data-settings-item="characters"]')!.click();
  await expect.poll(() => characters()?.checkVisibility()).toBe(true);
  // The search field shows after the list read gives a character (character-section.tsx), and a test can then type
  // into it.
  if (entries.some((item) => item.entry_type === "character")) {
    await expect.poll(() => document.querySelector("[data-character-search]")).not.toBeNull();
  }
  return Object.assign(server, { events });
}

const character = (number: number, title: string, fields: Partial<MemoryEntryInspect> = {}) =>
  entry(number, { entry_type: "character", title, origin: "chapter",
    source: { kind: "chapter", chapter_id: CHAPTER, title: "渡口", availability: "available" }, ...fields });

it("lists each character one time, and the search 搜索人物 keeps the names that hold the text (ADR 0101)",
  async () => {
    await openCharacters([character(5, "林舟"), entry(1, {}), character(6, "阿青", { origin: "author_request" }),
      character(7, "林舟", { origin: "author_request" }), character(8, "青石")]);
    await expect.poll(names).toEqual(["林舟", "阿青", "青石"]);
    expect([chosenName(), document.querySelector("[data-character-search]")?.getAttribute("placeholder")])
      .toEqual(["林舟", "搜索人物"]);
    const shown: unknown[] = [];
    for (const text of ["青", " 林舟 ", "林青", ""]) {
      searchFor(text);
      await expect.poll(() => (document.querySelector<HTMLInputElement>("[data-character-search]")?.value)).toBe(text);
      shown.push([text, names(), chosenName() ?? null, document.querySelector("[data-character-file] h3")?.textContent
        ?? null, characters()!.querySelectorAll("p:not([data-character-source], [data-memory-foot-status])").length]);
    }
    expect(shown).toEqual([
      ["青", ["阿青", "青石"], "阿青", "阿青", 2],
      [" 林舟 ", ["林舟"], "林舟", "林舟", 4],
      ["林青", [], null, null, 0],
      ["", ["林舟", "阿青", "青石"], "林舟", "林舟", 4],
    ]);
    document.querySelector<HTMLButtonElement>('[data-character-name="青石"]')!.click();
    await expect.poll(chosenName).toBe("青石");
    expect([document.querySelector("[data-character-file] h3")?.textContent, fileEntries()]).toEqual(["青石", ["8"]]);
  });

it("shows the file 档案 with the entry of the author first, its flag, and only the delete controls (ADR 0101)",
  async () => {
    const flag = { reason: "第三章说他会说话。", flagged_at: "2026-11-17T09:00:00.000Z",
      source: { kind: "chapter" as const, chapter_id: CHAPTER, title: "渡口", availability: "available" as const } };
    await openCharacters([character(5, "林舟", { text: "他看灯。" }),
      character(7, "林舟", { origin: "author_request", text: "他怕水。", flag,
        source: { kind: "conversation", conversation_id: CONVERSATION, availability: "available" } })]);
    await expect.poll(fileEntries).toEqual(["7", "5"]);
    const file = document.querySelector<HTMLElement>("[data-character-file]")!;
    expect([...file.querySelectorAll("h3, h4")].map((heading) => heading.textContent)).toEqual(["林舟", "档案"]);
    expect([...file.querySelectorAll<HTMLElement>("[data-character-entry]")].map((item) => ({
      flag: [...item.querySelectorAll("[data-memory-entry-flag] p")].map((line) => line.textContent),
      text: item.querySelector(".memory-entry-text")?.textContent,
      origin: item.querySelector("[data-memory-entry-origin]")?.textContent,
      links: [...item.querySelectorAll("a")].map((link) => link.getAttribute("href")),
      time: item.querySelector("time")?.textContent,
    }))).toEqual([
      { flag: ["可能已过时 第三章说他会说话。", "来自章节《渡口》", "可以在对话中告诉助手哪个是对的，或删除这条记忆。"], text: "他怕水。",
        origin: "你让助手记住的", links: [`/projects/${PROJECT}?conversation=${CONVERSATION}`,
          `/projects/${PROJECT}?chapter=${CHAPTER}`], time: shortTime("2026-11-17T08:30:00.000Z") },
      { flag: [], text: "他看灯。", origin: "来自章节《渡口》", links: [`/projects/${PROJECT}?chapter=${CHAPTER}`],
        time: shortTime("2026-11-15T08:30:00.000Z") },
    ]);
    // The section has no control that edits an entry, that starts a pass, or that answers a question.
    expect([...characters()!.querySelectorAll("input, textarea, select, button")].map((control) =>
      control.getAttribute("data-character-search") === null ? control.textContent : "search"))
      .toEqual(["search", "林舟", "删除", "删除"]);
  });

it("keeps the file after the delete of its first part in the Memory Index, and then selects the next name",
  async () => {
    const [background, author] = [character(5, "林舟"), character(7, "林舟", { origin: "author_request" })];
    // The delete of the part of the author starts a new read.
    const server = await openCharacters([background, character(6, "阿青"), author, character(8, "青石")],
      [applied(background.memory_entry_id), applied(author.memory_entry_id)],
      [listed([character(6, "阿青"), character(8, "青石")])]);
    await expect.poll(fileEntries).toEqual(["7", "5"]);
    await deleteAndSendInFile(5);
    await expect.poll(fileEntries).toEqual(["7"]);
    // The name moves to the place of its other part in the Memory Index, and it stays selected.
    expect([names(), chosenName()]).toEqual([["阿青", "林舟", "青石"], "林舟"]);
    await deleteAndSendInFile(7);
    await expect.poll(names).toEqual(["阿青", "青石"]);
    await expect.poll(() => server.paths.filter((path) => path === MEMORY).length).toBe(2);
    expect([chosenName(), fileEntries()]).toEqual(["青石", ["8"]]);
    expect(server.sent.filter((item) => item.method === "DELETE").map((item) => item.path))
      .toEqual([`${MEMORY}/${background.memory_entry_id}`, `${MEMORY}/${author.memory_entry_id}`]);
  });

it("selects the next name when two deletes in progress remove each part of a character", async () => {
  const [background, author] = [character(5, "林舟"), character(7, "林舟", { origin: "author_request" })];
  const [first, second] = [held(), held()];
  // The delete of the part of the author starts a new read, which can end before the other delete.
  await openCharacters([character(6, "阿青"), background, author, character(8, "青石")],
    [first.answer, second.answer], [listed([character(6, "阿青"), background, character(8, "青石")])]);
  document.querySelector<HTMLButtonElement>('[data-character-name="林舟"]')!.click();
  await expect.poll(fileEntries).toEqual(["7", "5"]);
  await deleteAndSendInFile(7);
  await deleteAndSendInFile(5);
  first.give(applied(author.memory_entry_id));
  second.give(applied(background.memory_entry_id));
  await expect.poll(names).toEqual(["阿青", "青石"]);
  expect([chosenName(), fileEntries()]).toEqual(["青石", ["8"]]);
});

it("selects the next name of the search result after the delete of the last part of a character", async () => {
  const stone = character(7, "青石");
  const server = await openCharacters([character(5, "阿青"), stone, character(6, "林舟"), character(8, "小青")],
    [applied(stone.memory_entry_id)]);
  searchFor("青");
  await expect.poll(names).toEqual(["阿青", "青石", "小青"]);
  document.querySelector<HTMLButtonElement>('[data-character-name="青石"]')!.click();
  await expect.poll(fileEntries).toEqual(["7"]);
  await deleteAndSendInFile(7);
  // The entry leaves at the click (ADR 0123), so the test waits for the answer of the delete.
  await expect.poll(() => server.answered.deletes).toBe(1);
  await expect.poll(names).toEqual(["阿青", "小青"]);
  expect([chosenName(), fileEntries()]).toEqual(["小青", ["8"]]);
});

it("selects the next name of the current search when the search changes before the delete completes", async () => {
  const stone = character(7, "青石");
  const reply = held();
  await openCharacters([character(5, "阿青"), stone, character(6, "林舟"), character(8, "小青")], [reply.answer]);
  searchFor("青");
  await expect.poll(names).toEqual(["阿青", "青石", "小青"]);
  document.querySelector<HTMLButtonElement>('[data-character-name="青石"]')!.click();
  await expect.poll(fileEntries).toEqual(["7"]);
  await deleteAndSendInFile(7);
  // The entry of 青石 left the list at the click (ADR 0123).
  searchFor("");
  await expect.poll(names).toEqual(["阿青", "林舟", "小青"]);
  reply.give(applied(stone.memory_entry_id));
  await expect.poll(names).toEqual(["阿青", "林舟", "小青"]);
  expect([chosenName(), fileEntries()]).toEqual(["林舟", ["6"]]);
});

it("keeps the delete control inside the file column with a long Chapter title at the narrow width", async () => {
  // 920 px is the `min-width` of the workspace.
  const [width, height] = [innerWidth, innerHeight];
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  try {
    await loaded;
    await page.viewport(920, 700);
    await openCharacters([character(5, "林舟", { source: { kind: "chapter", chapter_id: CHAPTER,
      title: "Chapter".repeat(40), availability: "available" } }), character(7, "林舟", { origin: "author_request" })]);
    await expect.poll(fileEntries).toEqual(["7", "5"]);
    const file = document.querySelector("[data-character-file]")!.getBoundingClientRect();
    const boxes = [...document.querySelectorAll("[data-character-entry] :is([data-memory-delete], .memory-entry-origin)")]
      .map((element) => element.getBoundingClientRect());
    expect([boxes.length, boxes.every((box) => box.left >= file.left && box.right <= file.right)]).toEqual([4, true]);
  } finally {
    styles.remove();
    await page.viewport(width, height);
  }
});

// docs/design/ui-standards.md, "Settings card": 920 x 680 px, and less in a small window, so that 40 px stay free at each
// window edge. The navigation stays, and only the section scrolls; in 人物, the names and the file scroll alone, under a
// search field that stays. "Scroll": 8 px stay free, a soft edge shows only while more follows, and a scroll at the
// end does not move the page.
it("keeps the size rules of the settings card at 1440 x 860 and at 1000 x 600", async () => {
  const [width, height] = [innerWidth, innerHeight];
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  try {
    await loaded;
    const names = Array.from({ length: 30 }, (_, index) => `人物${index + 1}`);
    // The helper `entry` makes the time from the number, and a number above 9 gives no valid time. So these entries
    // have one time.
    const changedAt = "2026-11-17T08:30:00.000Z";
    await openCharacters([...names.map((name, index) => character(10 + index, name, { changed_at: changedAt })),
      character(90, "人物1", { origin: "author_request", text: "他看灯。\n".repeat(80), changed_at: changedAt })]);
    await expect.poll(fileEntries).toEqual(["90", "10"]);
    const measure = () => {
      const card = document.querySelector("[data-project-settings]")!.getBoundingClientRect();
      const scrolls = (selector: string) => {
        const element = document.querySelector<HTMLElement>(selector)!;
        return element.scrollHeight > element.clientHeight && getComputedStyle(element).overflowY === "auto";
      };
      return { card: [card.width, card.height], edges: [card.left, innerHeight - card.bottom],
        navigation: document.querySelector('[data-settings-item="characters"]')!.checkVisibility(),
        panel: getComputedStyle(document.querySelector('[data-settings-panel="characters"]')!).overflowY,
        list: scrolls("[data-character-names]"), file: scrolls(".character-file") };
    };
    await page.viewport(1440, 860);
    await expect.poll(measure).toEqual({ card: [920, 680], edges: [260, 90], navigation: true, panel: "hidden",
      list: true, file: true });
    await page.viewport(1000, 600);
    await expect.poll(measure).toEqual({ card: [920, 520], edges: [40, 40], navigation: true, panel: "hidden",
      list: true, file: true });
    const list = document.querySelector<HTMLElement>("[data-character-names]")!;
    const search = document.querySelector<HTMLElement>("[data-character-search]")!;
    const edge = (element: HTMLElement) => getComputedStyle(element, "::after").opacity;
    const searchTop = search.getBoundingClientRect().top;
    const start = { edge: edge(list), gap: list.getBoundingClientRect().top - search.getBoundingClientRect().bottom };
    list.scrollTop = list.scrollHeight;
    await expect.poll(() => edge(list)).toBe("0");
    const areas = ["[data-character-names]", ".character-file", '[data-settings-panel="characters"]']
      .map((selector) => getComputedStyle(document.querySelector(selector)!).overscrollBehaviorY);
    expect({ start, searchStays: search.getBoundingClientRect().top === searchTop, areas }).toEqual({
      start: { edge: "1", gap: 8 }, searchStays: true, areas: ["contain", "contain", "contain"] });
    document.querySelector<HTMLButtonElement>('[data-settings-item="instruction"]')!.click();
    const field = () => document.querySelector("[data-project-instruction]")!.getBoundingClientRect().height;
    await expect.poll(field).toBeGreaterThanOrEqual(120);
  } finally {
    styles.remove();
    await page.viewport(width, height);
  }
});

it("shows 助手还没有记住任何人物。 and no search and no list for a Project with entries and no character", async () => {
  await openCharacters([entry(1, {})]);
  await expect.poll(() => [...characters()!.querySelectorAll("p:not([data-character-source], [data-memory-foot-status]), input, li")]
    .map((element) => element.textContent))
    .toEqual(["助手还没有记住任何人物。"]);
});

it("shows 这里还没有人物以外的记忆。 and no group in the section 记忆 when each entry is a character", async () => {
  await openCharacters([character(5, "林舟")]);
  await expect.poll(names).toEqual(["林舟"]);
  expect([sectionText(), section()!.querySelectorAll("[data-memory-group]").length])
    .toEqual([["这里还没有人物以外的记忆。"], 0]);
});

// The intent result of a character on the settings card (ADR 0101).
const INTENT = "他想在涨水前把船修好，再去问母亲那封信的事。";
const QUESTIONS = ["母亲的信在谁手里？", "他知道阿青要走吗？"];
const result = (fields: Partial<NonNullable<MemoryEntryInspect["intent"]>> = {}) => ({ text: INTENT,
  questions: QUESTIONS, recorded_at: "2026-11-20T08:30:00.000Z",
  chapter: { chapter_id: CHAPTER, title: "渡口", availability: "available" as const },
  ...fields });
const blockLines = (selector: string) => [...document.querySelectorAll(`[data-character-file] ${selector} :is(h4, p, li)`)]
  .map((line) => line.textContent);

// Issue 2223: the pages stay read-only, and each page tells the author where its entries come from.
it("shows where the entries come from directly under the heading of 记忆 and 人物, with and without entries",
  async () => {
    const under = () => ["memory", "character"].map((name) => {
      const heading = document.getElementById(`${name}-heading`);
      return [heading?.textContent, heading?.nextElementSibling?.matches(`p[data-${name}-source]`),
        heading?.nextElementSibling?.textContent];
    });
    const shown = [];
    for (const entries of [[], [entry(1, {}), character(2, "林舟")]]) {
      for (const root of roots.splice(0)) root.unmount();
      document.body.replaceChildren();
      await settingsPage(fakeServer([listed(entries)]).fetchImpl);
      await expect.poll(() => document.querySelectorAll("[data-memory-empty], [data-memory-group]").length).toBe(1);
      shown.push([...under(), document.querySelectorAll("[data-memory-section] :is(input, textarea, select)").length]);
    }
    const sentence = "助手会在与你的对话和书稿中记下人物和事实；你也可以在对话中告诉助手要记住什么。";
    const page = [["记忆", true, sentence], ["人物", true, sentence], 0];
    expect(shown).toEqual([page, page]);
  });

it("shows 接下来想做什么 with the intent and its Chapter, and 助手还不清楚的事 with each question, with no control",
  async () => {
    const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
    const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
    document.head.append(styles);
    try {
      await loaded;
      await openCharacters([entry(1, {}), character(5, "林舟", { intent: result() }),
        character(7, "林舟", { origin: "author_request" })]);
      await expect.poll(() => blockLines("[data-character-intent]"))
        .toEqual(["接下来想做什么", INTENT, "写到《渡口》时的想法"]);
      const file = document.querySelector<HTMLElement>("[data-character-file]")!;
      expect([[...file.querySelectorAll("h3, h4")].map((heading) => heading.textContent), blockLines("[data-character-questions]"),
        [...file.children].map((child) => child.getAttribute("data-character-entry") ?? child.querySelector("h4")?.textContent)]).toEqual([
        ["林舟", "档案", "接下来想做什么", "助手还不清楚的事"], ["助手还不清楚的事", ...QUESTIONS],
        ["7", "5", "接下来想做什么", "助手还不清楚的事"]]);
      const block = getComputedStyle(file.querySelector("[data-character-intent]")!);
      const line = (selector: string) => getComputedStyle(file.querySelector(`[data-character-intent] ${selector}`)!);
      expect([block.marginTop, block.padding, block.borderRadius !== "0px", line("h4").fontSize, line("h4").fontWeight,
        line(".character-intent-text").fontSize, line(".character-intent-text").lineHeight,
        line(".character-intent-chapter").fontSize]).toEqual(["16px", "10px 12px", true, "13px", "500", "13px",
        "22.1px", "12px"]);
      expect([...characters()!.querySelectorAll("input, textarea, select, button")].map((control) =>
        control.getAttribute("data-character-search") === null ? control.textContent : "search"))
        .toEqual(["search", "林舟", "删除", "删除"]);
      // The section 记忆 shows no intent and no question.
      expect([INTENT, ...QUESTIONS].filter((text) => section()!.textContent!.includes(text))).toEqual([]);
    } finally {
      styles.remove();
    }
  });

it("shows no question block with no question, no Chapter line with no available Chapter, and no block with no result",
  async () => {
    await openCharacters([
      character(5, "林舟", { intent: result({ questions: [], chapter: { chapter_id: CHAPTER, title: null,
        availability: "unavailable" } }) }),
      character(6, "阿青"),
      character(8, "青石", { intent: result({ chapter: null }) }),
    ]);
    const shown: unknown[] = [];
    for (const name of ["林舟", "阿青", "青石"]) {
      document.querySelector<HTMLButtonElement>(`[data-character-name="${name}"]`)!.click();
      await expect.poll(() => document.querySelector("[data-character-file] h3")?.textContent).toBe(name);
      shown.push([name, blockLines("[data-character-intent]"), blockLines("[data-character-questions]")]);
    }
    expect(shown).toEqual([
      ["林舟", ["接下来想做什么", INTENT], []],
      ["阿青", [], []],
      ["青石", ["接下来想做什么", INTENT], ["助手还不清楚的事", ...QUESTIONS]],
    ]);
  });

it("shows no block after the author deleted the part of the background work of a character", async () => {
  const background = character(5, "林舟", { intent: result() });
  await openCharacters([background, character(7, "林舟", { origin: "author_request" })],
    [applied(background.memory_entry_id)]);
  await expect.poll(() => blockLines("[data-character-intent]").length).toBe(3);
  await deleteAndSendInFile(5);
  await expect.poll(fileEntries).toEqual(["7"]);
  expect([blockLines("[data-character-intent]"), blockLines("[data-character-questions]")]).toEqual([[], []]);
});

it("shows no block after the author deleted the part of the author that the result names", async () => {
  const background = character(5, "林舟", { intent: result() });
  const author = character(7, "林舟", { origin: "author_request" });
  // The read after the delete gives no result, because the result named the deleted part.
  const reread = held();
  const server = fakeServer([listed([background, author]), reread.answer], [applied(author.memory_entry_id)]);
  await settingsPage(server.fetchImpl);
  document.querySelector<HTMLButtonElement>('[data-settings-item="characters"]')!.click();
  await expect.poll(() => blockLines("[data-character-intent]").length).toBe(3);
  await deleteAndSendInFile(7);
  await expect.poll(fileEntries).toEqual(["5"]);
  // Until the read after the delete ends, the page shows no result for the character.
  await expect.poll(() => server.paths.filter((path) => path === MEMORY).length).toBe(2);
  expect([blockLines("[data-character-intent]"), blockLines("[data-character-questions]")]).toEqual([[], []]);
  // The read after the delete gives a changed text, so the page shows that it applied the read.
  reread.give(listed([character(5, "林舟", { version: "3", text: "林舟是船夫。" })]));
  await expect.poll(() => document.querySelector("[data-character-entry=\"5\"] .memory-entry-text")?.textContent)
    .toBe("林舟是船夫。");
  expect([fileEntries(), blockLines("[data-character-intent]"), blockLines("[data-character-questions]")])
    .toEqual([["5"], [], []]);
});

// ADR 0123: the delete of the part of the author ends the intent of the character at the click, as its answer does. A
// failure shows the intent again.
it("ends the intent of a character at the click of a delete of the part of the author, and shows it again at a failure",
  async () => {
    const background = character(5, "林舟", { intent: result() });
    const author = character(7, "林舟", { origin: "author_request" });
    const failure = held();
    const server = await openCharacters([background, author], [failure.answer]);
    await expect.poll(() => blockLines("[data-character-intent]").length).toBe(3);
    await deleteAndSendInFile(7);
    await deletesSent(server, 1);
    const waiting = [fileEntries(), blockLines("[data-character-intent]")];
    failure.give(new TypeError("Failed to fetch"));
    await expect.poll(() => server.answered.deletes).toBe(1);
    await expect.poll(fileEntries).toEqual(["7", "5"]);
    expect({ waiting, intent: blockLines("[data-character-intent]").length }).toEqual({ waiting: [["5"], []], intent: 3 });
  });

it("reads again after the delete of a part of the author, and shows a result that is current again", async () => {
  // The result names no part of the author. The author made a part after the pass, so the result is not current until
  // the author deletes that part (#1791 item 1).
  const background = character(5, "林舟");
  const author = character(7, "林舟", { origin: "author_request" });
  const server = fakeServer([listed([background, author]), listed([{ ...background, intent: result() }])],
    [applied(author.memory_entry_id)]);
  await settingsPage(server.fetchImpl);
  document.querySelector<HTMLButtonElement>('[data-settings-item="characters"]')!.click();
  await expect.poll(fileEntries).toEqual(["7", "5"]);
  expect(blockLines("[data-character-intent]")).toEqual([]);
  await deleteAndSendInFile(7);
  await expect.poll(() => blockLines("[data-character-intent]"))
    .toEqual(["接下来想做什么", INTENT, "写到《渡口》时的想法"]);
  expect([server.paths.filter((path) => path === MEMORY).length, fileEntries(),
    blockLines("[data-character-questions]")]).toEqual([2, ["5"], ["助手还不清楚的事", ...QUESTIONS]]);
});

it("does not show a read whose reply arrives after the delete of the part of the author applied, and shows the read after it",
  async () => {
    const background = character(5, "林舟", { intent: result() });
    const author = character(7, "林舟", { origin: "author_request" });
    // After the delete, a later intent pass gives a new result that names no part of the author.
    const later = { ...background, version: "3", intent: result({ text: "他想先去找阿青。", questions: [] }) };
    const [reread, after, answer] = [held(), held(), held()];
    const server = fakeServer([listed([background, author]), reread.answer, after.answer],
      [deleted({ kind: "conflicted", reason: "entry_changed" }), answer.answer]);
    await settingsPage(server.fetchImpl);
    document.querySelector<HTMLButtonElement>('[data-settings-item="characters"]')!.click();
    await expect.poll(() => blockLines("[data-character-intent]").length).toBe(3);
    // The changed part of the background work opens a read.
    await deleteAndSendInFile(5);
    await expect.poll(() => server.paths.filter((path) => path === MEMORY).length).toBe(2);
    // That read gives the ended result at the first change of the page after the delete applied, before the page
    // starts its next read. The observer records the blocks of each later change.
    // The part of the author leaves the file at the click (ADR 0123), so the observer starts at the answer.
    let answered = false;
    const shown: string[][] = [];
    const observer = new MutationObserver(() => {
      if (!answered) return;
      shown.push(blockLines("[data-character-intent]") as string[]);
      reread.give(listed([background, author]));
    });
    observer.observe(characters()!, { childList: true, subtree: true, characterData: true });
    try {
      await deleteAndSendInFile(7);
      await deletesSent(server, 2);
      answered = true;
      answer.give(applied(author.memory_entry_id));
      await expect.poll(() => server.paths.filter((path) => path === MEMORY).length).toBe(3);
      after.give(listed([later]));
      await expect.poll(() => blockLines("[data-character-intent]")).toEqual(["接下来想做什么", "他想先去找阿青。",
        "写到《渡口》时的想法"]);
    } finally {
      observer.disconnect();
    }
    expect([shown.filter((lines) => lines.includes(INTENT)), fileEntries(), blockLines("[data-character-questions]")])
      .toEqual([[], ["5"], []]);
  });

// docs/design/ui-standards.md, "Settings card": a close while a delete waits closes at the click, and the card stays
// mounted with the delete. An applied delete ends it with no question. A failure shows the card again with the sentence.
it.each([
  { name: "applied", answer: (): Answer => applied(ENTRIES[0]!.memory_entry_id), shown: [] as string[], failed: false },
  { name: "failed", answer: (): Answer => new TypeError("Failed to fetch"),
    shown: ["删除", "无法删除这条记忆，请稍后再试。"], failed: true },
])("closes at the click during a delete, and shows the card again only when the delete is $name", async ({
  answer, shown, failed }) => {
  const reply = held();
  const server = fakeServer([listed(ENTRIES)], [reply.answer]);
  const events = await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await remove(4);
  document.querySelector<HTMLElement>("[data-return-to-writing]")!.click();
  await expect.poll(cardShown).toBe(false);
  await deletesSent(server, 1);
  const waiting = { events: [...events], card: cardShown(), question: document.querySelector("[data-settings-leave-confirm]") };
  reply.give(answer());
  await expect.poll(() => server.answered.deletes).toBe(1);
  await expect.poll(() => ({ events, card: cardShown(), actions: actions(4) }))
    .toEqual({ events: failed ? ["close card", "show again"] : ["close card"], card: failed,
      actions: failed ? shown : [] });
  expect({ waiting, question: document.querySelector("[data-settings-leave-confirm]") })
    .toEqual({ waiting: { events: ["close card"], card: false, question: null }, question: null });
});

// 离开 drops the text that is not saved, also when the card stays mounted after the close for a delete that waits. The
// next open shows the saved text.
it("drops the text that is not saved at 离开 while a delete waits, and the next open shows the saved text", async () => {
  const reply = held();
  const server = fakeServer([listed(ENTRIES)], [reply.answer]);
  for (const earlier of roots.splice(0)) earlier.unmount();
  const { root, events, open: openAgain } = renderSettingsCard({ scope: SCOPE, fetchImpl: server.fetchImpl });
  roots.push(root);
  const field = () => document.querySelector<HTMLTextAreaElement>("[data-project-instruction]");
  await expect.poll(() => field()?.value).toBe("");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), "Unsaved rule.");
  field()!.dispatchEvent(new Event("input", { bubbles: true }));
  await expect.poll(leavePrompt).toBe(true);
  document.querySelector<HTMLButtonElement>('[data-settings-item="memory"]')!.click();
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await remove(4);
  // The question comes before the send: the hide after 离开 sends the held delete (ADR 0133).
  document.querySelector<HTMLElement>("[data-return-to-writing]")!.click();
  await expect.poll(leaveQuestion).not.toBeNull();
  const asked = server.sent.length;
  document.querySelector<HTMLButtonElement>("[data-settings-leave]")!.click();
  await expect.poll(cardShown).toBe(false);
  await deletesSent(server, 1);
  // The instruction section starts again: it reads the saved text.
  await expect.poll(leavePrompt).toBe(false);
  const closed = { mounted: document.querySelector("[data-project-settings]") !== null, value: field()?.value };
  openAgain();
  await expect.poll(cardShown).toBe(true);
  await expect.poll(() => field()?.value).toBe("");
  reply.give(applied(ENTRIES[0]!.memory_entry_id));
  await expect.poll(() => server.answered.deletes).toBe(1);
  expect({ asked, closed, events }).toEqual({ asked: 0, closed: { mounted: true, value: "" }, events: ["close card"] });
});

const shownPanel = () => document.querySelector("[data-settings-panel]:not([hidden])")?.getAttribute("data-settings-panel");
const leaveQuestion = () => document.querySelector("[data-settings-leave-confirm]");
/** True when a reload or a close of the tab shows the leave prompt of the browser. */
function leavePrompt(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  globalThis.dispatchEvent(event);
  return event.defaultPrevented;
}
/** Each request that the page sent, with the Challenge and the delete in their places. */
const pageRequests = (server: { paths: string[] }) => server.paths;
const DELETE_REQUESTS = (entryId: string) => [`/api/v1/projects/${PROJECT}/instruction`, MEMORY,
  `/api/v1/projects/${PROJECT}/anti-forgery-challenges`, `${MEMORY}/${entryId}`];

// When a close ends because a delete that it sent failed, the card shows again at the section of the delete, so that
// its sentence is visible. After a new open by the author, the section does not change.
it.each([
  { name: "记忆 after a close", section: "memory", reopen: false, panel: "memory" },
  { name: "人物 after a close", section: "characters", reopen: false, panel: "characters" },
  { name: "记忆 after a close and a new open", section: "memory", reopen: true, panel: "instruction" },
])("shows the section of a failed delete in $name", async ({ section, reopen, panel }) => {
  const reply = held();
  const entries = section === "memory" ? ENTRIES : [character(5, "林舟")];
  const server = section === "memory" ? fakeServer([listed(entries)], [reply.answer])
    : await openCharacters(entries, [reply.answer]);
  const events = "events" in server ? server.events : await settingsPage(server.fetchImpl);
  const deletedId = section === "memory" ? ENTRIES[0]!.memory_entry_id : entries[0]!.memory_entry_id;
  if (section === "memory") {
    await expect.poll(() => actions(4)).toEqual(["删除"]);
    await remove(4);
  } else {
    document.querySelector<HTMLButtonElement>('[data-character-name="林舟"]')!.click();
    await expect.poll(fileEntries).toEqual(["5"]);
    pressInFile(5, "delete");
    await expect.poll(() => document.querySelector('[data-character-entry="5"]')).toBeNull();
  }
  document.querySelector<HTMLButtonElement>('[data-settings-item="instruction"]')!.click();
  await expect.poll(shownPanel).toBe("instruction");
  document.querySelector<HTMLElement>("[data-return-to-writing]")!.click();
  await deletesSent(server, 1);
  if (reopen) {
    shownCard!.open();
    await expect.poll(cardShown).toBe(true);
  }
  reply.give(new TypeError("Failed to fetch"));
  await expect.poll(() => server.answered.deletes).toBe(1);
  const notice = () => document.querySelector(`[data-settings-panel="${section}"] [data-memory-delete-notice]`);
  await expect.poll(notice).not.toBeNull();
  await expect.poll(cardShown).toBe(true);
  expect({ events, panel: shownPanel(), visible: notice()!.checkVisibility(), text: notice()!.textContent,
    requests: pageRequests(server) }).toEqual({ events: reopen ? ["close card"] : ["close card", "show again"], panel,
    visible: panel === section,
    text: "无法删除这条记忆，请稍后再试。", requests: DELETE_REQUESTS(deletedId) });
});

// A failed delete in 人物 shows the file of its character with its sentence, also after the author selected another
// name and typed a search that hides the name.
it("shows the file of a failed delete in 人物 after another name and a search hid it", async () => {
  const reply = held();
  const server = await openCharacters([character(6, "林舟"), character(7, "青石")], [reply.answer]);
  document.querySelector<HTMLButtonElement>('[data-character-name="青石"]')!.click();
  await expect.poll(fileEntries).toEqual(["7"]);
  await deleteAndSendInFile(7);
  await deletesSent(server, 1);
  searchFor("林");
  await expect.poll(names).toEqual(["林舟"]);
  document.querySelector<HTMLButtonElement>('[data-character-name="林舟"]')!.click();
  await expect.poll(fileEntries).toEqual(["6"]);
  reply.give(new TypeError("Failed to fetch"));
  await expect.poll(() => server.answered.deletes).toBe(1);
  const notice = () => document.querySelector("[data-character-file] [data-memory-delete-notice]");
  await expect.poll(notice).not.toBeNull();
  expect({ chosen: chosenName(), file: fileEntries(), names: names(), visible: notice()!.checkVisibility(),
    text: notice()!.textContent }).toEqual({ chosen: "青石", file: ["7"], names: ["林舟", "青石"], visible: true,
    text: "无法删除这条记忆，请稍后再试。" });
});

// The leave question and a delete that waits do not show at the same time, so `离开` cannot stop the delete. A source
// link that the author clicks while a sent delete waits waits for the delete (ADR 0123). The text that is not saved
// then asks. When the section of the link does not show at that time, 留下 gives the focus to the selected item of the
// navigation.
it("holds a link that the author clicks during a delete, then asks, and 留下 focuses the shown section", async () => {
  const reply = held();
  const server = fakeServer([listed(ENTRIES)], [reply.answer]);
  const events = await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await deleteAndSend(4);
  await deletesSent(server, 1);
  const textarea = document.querySelector<HTMLTextAreaElement>("[data-project-instruction]")!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "Unsaved rule.");
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
  await expect.poll(leavePrompt).toBe(true);
  await choose(3);
  document.querySelector<HTMLElement>('[data-memory-entry="3"] a[data-memory-entry-origin]')!.click();
  const waiting = { events: [...events], question: leaveQuestion() };
  document.querySelector<HTMLButtonElement>('[data-settings-item="instruction"]')!.click();
  reply.give(applied(ENTRIES[0]!.memory_entry_id));
  await expect.poll(() => server.answered.deletes).toBe(1);
  await expect.poll(leaveQuestion).not.toBeNull();
  document.querySelector<HTMLButtonElement>("[data-settings-stay]")!.click();
  await expect.poll(leaveQuestion).toBeNull();
  expect({ waiting, events, titles: titles(), focused: document.activeElement?.getAttribute("data-settings-item"),
    requests: pageRequests(server) }).toEqual({
    waiting: { events: ["close card"], question: null }, events: ["close card"], titles: ["林舟", "阿青", "旧事"],
    focused: "instruction",
    requests: DELETE_REQUESTS(ENTRIES[0]!.memory_entry_id) });
});

// 编辑 of an entry (ADR 0132).
const updated = (effect: Record<string, unknown> & { kind: string }) =>
  memoryCommandAnswer("updateMemoryEntry", effect, PROJECT_ANSWER);
const changedTo = (version: string) => updated({ kind: "authoritative_applied",
  memory_entry_id: ENTRIES[0]!.memory_entry_id, version, memory_revision: "9", project_activity_position: "7" });
const refusal = (code: string, status = 422) => jsonResponse({ schema_id: "storyos.problem.v1", code,
  message: "Refused." }, status);
/** The fields of the change, its sentence, and the present entry below them. */
function fields() {
  const form = document.querySelector<HTMLElement>("[data-memory-edit-form]");
  if (form === null) return null;
  return { title: form.querySelector<HTMLInputElement>("[data-memory-edit-title]")!.value,
    text: form.querySelector<HTMLTextAreaElement>("[data-memory-edit-text]")!.value,
    save: form.querySelector<HTMLButtonElement>("[data-memory-save]")!.disabled ? "disabled" : "enabled",
    notice: form.querySelector("[data-memory-edit-notice]")?.textContent ?? null,
    current: form.querySelector("[data-memory-edit-current]")?.textContent ?? null };
}
function type(selector: string, value: string) {
  const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  const prototype = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}
/** Opens 编辑 of the entry `number`, and types `title` and `text`. */
async function change(number: number, title: string, text: string) {
  await press(number, "edit");
  await expect.poll(fields).not.toBeNull();
  type("[data-memory-edit-title]", title);
  type("[data-memory-edit-text]", text);
}
const save = () => document.querySelector<HTMLButtonElement>("[data-memory-save]")!.click();
/** The version, the title, the text, and the idempotency key of each change that the page sent. */
const changes = (server: { sent: Sent[] }) => server.sent.filter((item) => item.method === "PUT").map((item) => {
  const input = (item.body as { update_memory_entry_input: { expected_version: string; title: string; text: string } })
    .update_memory_entry_input;
  return [item.path, input.expected_version, input.title, input.text, item.key];
});

/**
 * The state of 编辑 and 删除 of the entry at the right: "on", "off" when they are disabled, or "absent" when the page
 * does not show them, so that a poll for "on" proves that the controls show (issue 2313).
 */
const controlState = () => ["edit", "delete"].map((control) => {
  const button = document.querySelector(`[data-memory-file] [data-memory-${control}]`);
  return button === null ? "absent" : button.getAttribute("aria-disabled") === "true" ? "off" : "on";
});
const focused = () => ["edit", "edit-text"].find((control) =>
  document.activeElement?.hasAttribute(`data-memory-${control}`)) ?? null;

it("shows a change at the click of 保存 as a change of the author, and the next 保存 goes against its version",
  async () => {
    const flag = { reason: "第三章说他很吵。", flagged_at: "2026-11-17T09:00:00.000Z",
      source: { kind: "chapter" as const, chapter_id: CHAPTER, title: "渡口", availability: "available" as const } };
    const answer = held();
    const server = fakeServer([listed([{ ...ENTRIES[0]!, flag }, ...ENTRIES.slice(1)])], [],
      [answer.answer, changedTo("3")]);
    await settingsPage(server.fetchImpl);
    await expect.poll(() => actions(4)).toEqual(["删除"]);
    await press(4, "edit");
    await expect.poll(fields).toEqual({ title: "语气", text: "克制。\n不用感叹号。", save: "enabled", notice: null,
      current: null });
    expect(focused()).toBe("edit-text");
    // 保存 is disabled while the title or the text is empty, also with only spaces.
    type("[data-memory-edit-title]", "  ");
    await expect.poll(() => fields()?.save).toBe("disabled");
    type("[data-memory-edit-title]", " 语调 ");
    type("[data-memory-edit-text]", "\n克制。 ");
    await expect.poll(() => fields()?.save).toBe("enabled");
    save();
    // At the click, the entry shows the change as a change of the author at the time of the click, with no flag and
    // no source link. The focus is on 编辑.
    await expect.poll(() => fields()).toBeNull();
    const shown = () => ({ ...shownEntry(), flag: document.querySelector("[data-memory-entry-flag=flagged]") !== null });
    await expect.poll(focused).toBe("edit");
    expect([titles(), shown()]).toEqual([["语调", "林舟", "阿青", "旧事"], { title: "语调", text: "克制。",
      origin: "你改过的", originKind: "author_edit", links: [], time: "刚刚", controls: ["编辑", "删除"], flag: false }]);
    answer.give(changedTo("2"));
    await expect.poll(controlState).toEqual(["on", "on"]);
    await change(4, "语调", "克制。\n短句。");
    save();
    await expect.poll(() => changes(server).length).toBe(2);
    await expect.poll(() => shownEntry().text).toBe("克制。\n短句。");
    const [first, second] = changes(server);
    expect([changes(server).map((item) => item.slice(0, 4)), first![4] === second![4], shown().origin, shown().time,
      server.paths.filter((path) => path === MEMORY).length]).toEqual([[
      [`${MEMORY}/${ENTRIES[0]!.memory_entry_id}`, "1", "语调", "克制。"],
      [`${MEMORY}/${ENTRIES[0]!.memory_entry_id}`, "2", "语调", "克制。\n短句。"],
    ], false, "你改过的", "刚刚", 1]);
  });

// Issue 2623: a change that applies ends an open read, because that read can have the version before the change. The new
// read gives the list, or its failure.
it.each([["gives the list", false], ["fails", true]] as const)(
  "reads the list again when 保存 applies while the read of 重新读取 is open, and the new read %s", async (_end, fails) => {
    const answer = held();
    const late = held();
    const readFailed = () => document.querySelector("[data-memory-read-failed]")?.textContent ?? null;
    const again = () => document.querySelector<HTMLButtonElement>("[data-memory-read-again]")!.click();
    const reads = () => server.paths.filter((path) => path === MEMORY).length;
    const saved = { ...ENTRIES[0]!, title: "语调", text: "克制。", version: "2", origin: "author_edit" as const };
    const list = () => listed([saved, ...ENTRIES.slice(1)]);
    const after = ["语调", "林舟", "阿青", "旧事"];
    // The delete of entry 3 finds a newer version, so the page reads again, and that read fails.
    const server = fakeServer([listed(ENTRIES), new TypeError("Failed to fetch"), late.answer,
      ...fails ? [new TypeError("Failed to fetch")] : [], list()],
    [deleted({ kind: "conflicted", reason: "entry_changed" })], [answer.answer]);
    await settingsPage(server.fetchImpl);
    await expect.poll(() => actions(4)).toEqual(["删除"]);
    await remove(3);
    await change(4, "语调", "克制。");
    save();
    await expect.poll(() => changes(server).length).toBe(1);
    await sendHeld();
    await expect.poll(readFailed).not.toBeNull();
    const sentence = readFailed();
    again();
    await expect.poll(() => [reads(), readFailed()]).toEqual([3, null]);
    answer.give(changedTo("2"));
    await expect.poll(() => [titles(), readFailed()]).toEqual(fails ? [[], sentence] : [after, null]);
    const old = listed(ENTRIES);
    late.give(old);
    await expect.poll(() => old.bodyUsed).toBe(true);
    await frames(2);
    expect([titles(), readFailed(), reads()]).toEqual(fails ? [[], sentence, 4] : [after, null, 4]);
    if (!fails) return;
    again();
    await expect.poll(() => [titles(), readFailed(), reads()]).toEqual([after, null, 5]);
  });

it("shows 你改过的 with no source link for a change of the author that the read gives", async () => {
  await settingsPage(fakeServer([listed([{ ...ENTRIES[2]!, origin: "author_edit" }])]).fetchImpl);
  await expect.poll(() => shownEntry().origin).toBe("你改过的");
  expect([shownEntry().originKind, shownEntry().links]).toEqual(["author_edit", []]);
});

it("gives the focus to 编辑 after 取消, and shows each entry in a node of its own", async () => {
  await settingsPage(fakeServer([listed(ENTRIES)]).fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await press(4, "edit");
  await expect.poll(focused).toBe("edit-text");
  document.querySelector<HTMLButtonElement>("[data-memory-edit-cancel]")!.click();
  await expect.poll(focused).toBe("edit");
  const node = document.querySelector("[data-memory-file] [data-memory-entry]");
  await choose(2);
  expect([fields(), node === document.querySelector("[data-memory-file] [data-memory-entry]")]).toEqual([null, false]);
});

const WITHOUT_FIRST = ENTRIES.slice(1);
const AS_CHARACTER = [{ ...ENTRIES[0]!, entry_type: "character" as const, version: "2" }, ...WITHOUT_FIRST];
// The coordinator decided each sentence on 2026-12-18 (#2371). The fields open again with the text of the author and
// the focus in 内容. An entry that is not there or that is a character now, and a change with no known result, read the
// list again. A read with no such entry, or with the entry as a character, disables 保存.
const UNKNOWN = "无法确认是否已保存，请再试一次。";
const GONE = "这条记忆已经删除，你的修改没有保存。";
it.each([
  { name: "memory_entry_invalid", answer: () => refusal("memory_entry_invalid"),
    sentence: "标题只能写一行，标题和内容都不能为空。" },
  { name: "memory_entry_too_long", answer: () => refusal("memory_entry_too_long"),
    sentence: "标题最多 30 个字，内容最多 600 个字。" },
  { name: "memory_entry_exists", answer: () => refusal("memory_entry_exists"),
    sentence: "这一类里已经有同名的记忆，请换一个标题。" },
  { name: "memory_index_full", answer: () => refusal("memory_index_full"), sentence: "记忆已经满了，请先删掉几条再保存。" },
  { name: "memory_entry_character", answer: () => refusal("memory_entry_character"), read: AS_CHARACTER,
    sentence: "这条记忆现在是人物档案，不能在这里编辑。", save: "disabled", titles: AWAY },
  { name: "entry_deleted", answer: () => updated({ kind: "conflicted", reason: "entry_deleted" }), read: WITHOUT_FIRST,
    sentence: GONE, save: "disabled", titles: AWAY },
  { name: "a 404 of the change", answer: () => refusal("resource_unavailable", 404), read: WITHOUT_FIRST,
    sentence: GONE, save: "disabled", titles: AWAY },
  { name: "a 404 of the Challenge", answer: undefined, read: ENTRIES, sentence: UNKNOWN,
    // The Server gives this 404 problem for the Challenge of a Project that is not there (`challenge_error`).
    challenge: () => refusal("resource_unavailable", 404) },
  { name: "a failed request", answer: (): Answer => new TypeError("Failed to fetch"), read: ENTRIES, sentence: UNKNOWN },
  { name: "a refused Challenge", answer: () => refusal("challenge_invalid"), read: ENTRIES, sentence: UNKNOWN },
])("opens the fields again with the text of the author and one sentence after $name",
  async ({ answer, read, sentence, save: saveState = "enabled", titles: listedTitles = ALL, challenge }) => {
    const server = fakeServer([listed(ENTRIES), ...read === undefined ? [] : [listed(read)]], [],
      answer === undefined ? [] : [answer()], { challenges: challenge === undefined ? [] : [challenge()] });
    await settingsPage(server.fetchImpl);
    await expect.poll(() => actions(4)).toEqual(["删除"]);
    await change(4, "语调", "克制。");
    save();
    await expect.poll(() => server.paths.filter((path) => path === MEMORY).length).toBe(read === undefined ? 1 : 2);
    // The sentence shows at the answer, before the list of the second read and the focus of the fields (issue 2313).
    await expect.poll(() => [fields(), titles(), focused(), changes(server).length])
      .toEqual([{ title: "语调", text: "克制。", save: saveState, notice: sentence, current: null }, listedTitles,
        "edit-text", answer === undefined ? 0 : 1]);
  });

it("sends the same idempotency key at the next 保存 after a failed request, and sends while that change is kept",
  async () => {
    const server = fakeServer([listed(ENTRIES), listed(ENTRIES), listed(ENTRIES)], [],
      [new TypeError("Failed to fetch"), new TypeError("Failed to fetch"), changedTo("2")]);
    await settingsPage(server.fetchImpl);
    await expect.poll(() => actions(4)).toEqual(["删除"]);
    await change(4, "语调", "克制。");
    save();
    await expect.poll(() => fields()?.notice).toBe(UNKNOWN);
    save();
    await expect.poll(() => changes(server).length).toBe(2);
    await expect.poll(() => fields()?.notice).toBe(UNKNOWN);
    // The text at the open with a change that is kept: 保存 sends it, with a new key.
    type("[data-memory-edit-title]", "语气");
    type("[data-memory-edit-text]", "克制。\n不用感叹号。");
    save();
    await expect.poll(() => changes(server).length).toBe(3);
    await expect.poll(fields).toBeNull();
    const [first, second, third] = changes(server);
    expect([typeof first![4], first![4] === second![4], second![4] === third![4], third!.slice(1, 4),
      server.sent.filter((item) => item.method === "POST").length]).toEqual(
      ["string", true, false, ["1", "语气", "克制。\n不用感叹号。"], 2]);
  });

it("disables 保存 after entry_changed until a read gives the entry, then shows it below the fields", async () => {
  const later = [{ ...ENTRIES[0]!, version: "2", text: "克制。" }, ...ENTRIES.slice(1)];
  const [first, reread] = [held(), held()];
  const server = fakeServer([listed(ENTRIES), first.answer, reread.answer], [],
    [updated({ kind: "conflicted", reason: "entry_changed" }), changedTo("3")]);
  await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await change(4, "语调", "克制，短句。");
  save();
  // The change does not wait for the read after the conflict: the fields open at once, and 保存 waits for the entry.
  const changedSentence = "这条记忆有了新的内容（见下方），你的修改没有保存。";
  await expect.poll(fields).toEqual({ title: "语调", text: "克制，短句。", save: "disabled", notice: changedSentence,
    current: null });
  expect(server.paths.filter((path) => path === MEMORY).length).toBe(2);
  // The read fails: the fields stay, also while 重新读取 waits.
  first.give(new TypeError("Failed to fetch"));
  await expect.poll(() => section()!.querySelector("[data-memory-read-again]")).not.toBeNull();
  expect(fields()?.save).toBe("disabled");
  section()!.querySelector<HTMLButtonElement>("[data-memory-read-again]")!.click();
  await expect.poll(() => server.paths.filter((path) => path === MEMORY).length).toBe(3);
  expect(fields()?.save).toBe("disabled");
  reread.give(listed(later));
  await expect.poll(fields).toEqual({ title: "语调", text: "克制，短句。", save: "enabled", notice: changedSentence,
    current: "语气克制。" });
  save();
  await expect.poll(() => changes(server).map((item) => item[1])).toEqual(["1", "2"]);
  await expect.poll(() => shownEntry().text).toBe("克制，短句。");
});

it("keeps the fields and the version at the open when a read gives a newer version of the entry", async () => {
  const reply = held();
  const newer = [{ ...ENTRIES[0]!, version: "2", text: "克制。\n短句。" }, ...ENTRIES.slice(1)];
  const server = fakeServer([listed(ENTRIES), listed(newer), listed(newer)], [reply.answer],
    [updated({ kind: "conflicted", reason: "entry_changed" })]);
  await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await deleteAndSend(2);
  await change(4, "语调", "克制。");
  reply.give(deleted({ kind: "conflicted", reason: "entry_changed" }));
  await expect.poll(() => server.paths.filter((path) => path === MEMORY).length).toBe(2);
  await nothingMore();
  const kept = [fields(), leavePrompt()];
  // The next 保存 goes against the version at the open, and the Server gives entry_changed.
  save();
  await expect.poll(() => fields()?.current).toBe("语气克制。\n短句。");
  expect([kept, changes(server).map((item) => item[1])]).toEqual([[{ title: "语调", text: "克制。", save: "enabled",
    notice: null, current: null }, true], ["1"]]);
});

// A change whose send throws ends as a change that did not apply, and the card tells the failure to its owner.
it("ends the change and keeps 编辑 usable when the send of 保存 throws", async () => {
  const server = fakeServer([listed(ENTRIES)]);
  const random = failingRandom();
  await settingsPage(server.fetchImpl, random.cryptoImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await change(4, "语调", "克制。");
  // The identity of the change needs random values, before each request.
  random.gate.fails = true;
  save();
  await expect.poll(fields).toEqual({ title: "语调", text: "克制。", save: "enabled", notice: UNKNOWN, current: null });
  random.gate.fails = false;
  document.querySelector<HTMLButtonElement>("[data-memory-edit-cancel]")!.click();
  await expect.poll(controlState).toEqual(["on", "on"]);
  expect([shownEntry().title, changes(server).length, shownCard!.failures.count]).toEqual(["语气", 0, 1]);
});

it("starts the column at the top for each chosen entry", async () => {
  const [width, height] = [innerWidth, innerHeight];
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  try {
    await loaded;
    await page.viewport(1440, 860);
    const long = "他看灯。\n".repeat(80);
    await settingsPage(fakeServer([listed([{ ...ENTRIES[0]!, text: long }, { ...ENTRIES[1]!, text: long }])]).fetchImpl);
    await expect.poll(() => actions(4)).toEqual(["删除"]);
    const file = () => document.querySelector<HTMLElement>("[data-memory-file]")!;
    file().scrollTop = 200;
    const scrolled = file().scrollTop;
    await choose(2);
    expect([scrolled > 0, file().scrollTop]).toEqual([true, 0]);
  } finally {
    styles.remove();
    await page.viewport(width, height);
  }
});

it("shows the present entry after entry_changed with a read that succeeds, and the next 保存 applies at its version",
  async () => {
    const later = [{ ...ENTRIES[0]!, version: "2", text: "克制。" }, ...ENTRIES.slice(1)];
    const server = fakeServer([listed(ENTRIES), listed(later)], [],
      [updated({ kind: "conflicted", reason: "entry_changed" }), changedTo("3")]);
    await settingsPage(server.fetchImpl);
    await expect.poll(() => actions(4)).toEqual(["删除"]);
    await change(4, "语调", "克制，短句。");
    save();
    await expect.poll(fields).toEqual({ title: "语调", text: "克制，短句。", save: "enabled",
      notice: "这条记忆有了新的内容（见下方），你的修改没有保存。", current: "语气克制。" });
    save();
    await expect.poll(() => changes(server).map((item) => item[1])).toEqual(["1", "2"]);
    await expect.poll(controlState).toEqual(["on", "on"]);
    expect([fields(), shownEntry().text, shownEntry().origin]).toEqual([null, "克制，短句。", "你改过的"]);
  });

/** The start and the end of the selection in 内容, and the length of its text. */
const caret = () => {
  const field = document.querySelector<HTMLTextAreaElement>("[data-memory-edit-text]");
  return field === null ? null : [field.selectionStart, field.selectionEnd, field.value.length];
};
/** The settings item that has the focus. */
const focusedItem = () => document.activeElement?.getAttribute("data-settings-item") ?? null;
/** Shows the card at 记忆, and starts a change of the entry 4 whose 保存 waits. */
async function saveWaits(fetchImpl: typeof fetch) {
  for (const earlier of roots.splice(0)) earlier.unmount();
  const card = renderSettingsCard({ scope: SCOPE, fetchImpl });
  roots.push(card.root);
  await expect.poll(() => document.querySelector("[data-project-instruction]")).not.toBeNull();
  document.querySelector<HTMLButtonElement>('[data-settings-item="memory"]')!.click();
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await change(4, "语调", "克制。");
  save();
  await expect.poll(controlState).toEqual(["off", "off"]);
  await expect.poll(leavePrompt).toBe(false);
  return card;
}
/** Closes the card, and waits until its dialog is closed. */
async function closeAndWait(card: { close: (via: "card") => void; events: string[] }) {
  card.close("card");
  await expect.poll(cardShown).toBe(false);
  expect(card.events).toEqual(["close card"]);
}

it("shows the card again at 记忆 with the fields after a close while a 保存 that fails waits", async () => {
  const answer = held();
  try {
    const card = await saveWaits(fakeServer([listed(ENTRIES), listed(ENTRIES)], [], [answer.answer]).fetchImpl);
    await closeAndWait(card);
    answer.give(new TypeError("Failed to fetch"));
    await expect.poll(() => card.events).toEqual(["close card", "show again"]);
    // The dialog opens a render after "show again" (issue 2313). The focus is in 内容 at the end of the text.
    await expect.poll(() => [fields(), cardShown(), shownPanel(), focused(), caret()])
      .toEqual([{ title: "语调", text: "克制。", save: "enabled", notice: UNKNOWN, current: null }, true, "memory",
        "edit-text", [3, 3, 3]]);
  } finally {
    answer.give(new TypeError("Failed to fetch"));
  }
});

// A 保存 that fails while a sent delete waits does not show the card. The next open shows 记忆 with the fields, and the
// focus is in 内容, as at a show after the failure.
it("gives the focus to 内容 at an open after a 保存 that failed while a delete waits", async () => {
  const answer = held();
  const reply = held();
  try {
    const server = fakeServer([listed(ENTRIES), listed(ENTRIES)], [reply.answer], [answer.answer]);
    const card = await saveWaits(server.fetchImpl);
    await remove(3);
    await closeAndWait(card);
    await deletesSent(server, 1);
    answer.give(new TypeError("Failed to fetch"));
    await expect.poll(() => [fields()?.notice, cardShown(), card.events]).toEqual([UNKNOWN, false, ["close card"]]);
    card.open();
    await expect.poll(() => [cardShown(), shownPanel(), focused(), caret(), card.events])
      .toEqual([true, "memory", "edit-text", [3, 3, 3], ["close card"]]);
  } finally {
    answer.give(new TypeError("Failed to fetch"));
    reply.give(applied(idOf(3)));
  }
});

// An open while 保存 waits shows 记忆 with no fields, and the focus is on its item. The fields of the failure then mount
// in the shown card, and take the focus at their mount.
it("gives the focus to 内容 at a 保存 that fails after a close and a new open of the card", async () => {
  const answer = held();
  try {
    const card = await saveWaits(fakeServer([listed(ENTRIES), listed(ENTRIES)], [], [answer.answer]).fetchImpl);
    await closeAndWait(card);
    card.open();
    await expect.poll(() => [cardShown(), shownPanel(), focusedItem(), fields()]).toEqual([true, "memory", "memory", null]);
    answer.give(new TypeError("Failed to fetch"));
    await expect.poll(() => [fields()?.notice, shownPanel(), focused(), card.events])
      .toEqual([UNKNOWN, "memory", "edit-text", ["close card"]]);
  } finally {
    answer.give(new TypeError("Failed to fetch"));
  }
});

// The fields of a failure in the hidden section 记忆 take no focus: the author types on in 项目指令.
it("keeps the focus and the text in 项目指令 at a 保存 of 记忆 that fails", async () => {
  const answer = held();
  try {
    await saveWaits(fakeServer([listed(ENTRIES), listed(ENTRIES)], [], [answer.answer]).fetchImpl);
    document.querySelector<HTMLButtonElement>('[data-settings-item="instruction"]')!.click();
    await expect.poll(shownPanel).toBe("instruction");
    const field = document.querySelector<HTMLTextAreaElement>("[data-project-instruction]")!;
    await userEvent.click(field);
    await userEvent.keyboard("Rule");
    answer.give(new TypeError("Failed to fetch"));
    await expect.poll(() => [fields()?.notice, shownPanel(), document.activeElement === field, field.value])
      .toEqual([UNKNOWN, "instruction", true, "Rule"]);
  } finally {
    answer.give(new TypeError("Failed to fetch"));
  }
});

it("gives the first focus of an open with no failure to the selected item", async () => {
  for (const earlier of roots.splice(0)) earlier.unmount();
  shownCard = renderSettingsCard({ scope: SCOPE, fetchImpl: fakeServer([listed(ENTRIES)]).fetchImpl });
  roots.push(shownCard.root);
  await expect.poll(() => [cardShown(), shownPanel(), focusedItem()]).toEqual([true, "instruction", "instruction"]);
});

const WITH_CHARACTER = [...ENTRIES, character(5, "林舟")];
/** Shows 人物, selects 林舟, and clicks the source link of the part 5 with the pointer: the link has the focus. */
async function clickCharacterSource() {
  await showSection("characters");
  await expect.poll(() => document.querySelector('[data-character-name="林舟"]')).not.toBeNull();
  document.querySelector<HTMLButtonElement>('[data-character-name="林舟"]')!.click();
  const link = () => document.querySelector<HTMLElement>('[data-character-entry="5"] a[data-memory-entry-origin]');
  await expect.poll(() => link()?.checkVisibility()).toBe(true);
  await userEvent.click(link()!);
  await expect.poll(() => document.activeElement === link()).toBe(true);
}

it("gives the focus to 内容 when a failed 保存 changes the open card from 人物 to 记忆", async () => {
  const answer = held();
  try {
    const card = await saveWaits(fakeServer([listed(WITH_CHARACTER), listed(WITH_CHARACTER)], [], [answer.answer])
      .fetchImpl);
    await clickCharacterSource();
    answer.give(new TypeError("Failed to fetch"));
    await expect.poll(() => [shownPanel(), fields()?.notice, focused(), caret(), card.events])
      .toEqual(["memory", UNKNOWN, "edit-text", [3, 3, 3], []]);
  } finally {
    answer.give(new TypeError("Failed to fetch"));
  }
});

it("gives the focus to 内容 when the 保存 fails while the author types in 项目指令 after a link in 人物", async () => {
  const answer = held();
  try {
    await saveWaits(fakeServer([listed(WITH_CHARACTER), listed(WITH_CHARACTER)], [], [answer.answer]).fetchImpl);
    await clickCharacterSource();
    await showSection("instruction");
    const field = document.querySelector<HTMLTextAreaElement>("[data-project-instruction]")!;
    await userEvent.click(field);
    await userEvent.keyboard("Rule");
    answer.give(new TypeError("Failed to fetch"));
    await expect.poll(() => [shownPanel(), fields()?.notice, focused(), field.value])
      .toEqual(["memory", UNKNOWN, "edit-text", "Rule"]);
  } finally {
    answer.give(new TypeError("Failed to fetch"));
  }
});

it("gives the focus to the item 记忆 when a failed delete removes the entry of the source link that the author clicked",
  async () => {
    const reply = held();
    try {
      const server = fakeServer([listed(ENTRIES)], [reply.answer]);
      const events = await settingsPage(server.fetchImpl);
      await expect.poll(() => actions(4)).toEqual(["删除"]);
      await remove(4);
      await closeAndWait(shownCard!);
      await deletesSent(server, 1);
      shownCard!.open();
      await expect.poll(cardShown).toBe(true);
      await choose(3);
      const link = document.querySelector<HTMLElement>('[data-memory-entry="3"] a[data-memory-entry-origin]')!;
      await userEvent.click(link);
      await expect.poll(() => document.activeElement === link).toBe(true);
      reply.give(new TypeError("Failed to fetch"));
      await expect.poll(() => [shownPanel(), actions(4), link.isConnected, focusedItem(), events])
        .toEqual(["memory", ["删除", "无法删除这条记忆，请稍后再试。"], false, "memory", ["close card"]]);
    } finally {
      reply.give(new TypeError("Failed to fetch"));
    }
  });

it("gives the focus to 内容 at 留下 when the 保存 fails below the question after a link in 人物", async () => {
  const answer = held();
  try {
    await saveWaits(fakeServer([listed(WITH_CHARACTER), listed(WITH_CHARACTER)], [], [answer.answer]).fetchImpl);
    type("[data-project-instruction]", "Unsaved rule.");
    await expect.poll(leavePrompt).toBe(true);
    await clickCharacterSource();
    await userEvent.keyboard("{Escape}");
    await expect.poll(leaveQuestion).not.toBeNull();
    answer.give(new TypeError("Failed to fetch"));
    await expect.poll(() => [shownPanel(), fields()?.notice]).toEqual(["memory", UNKNOWN]);
    document.querySelector<HTMLButtonElement>("[data-settings-stay]")!.click();
    await expect.poll(() => [leaveQuestion(), cardShown(), shownPanel(), focused()])
      .toEqual([null, true, "memory", "edit-text"]);
  } finally {
    answer.give(new TypeError("Failed to fetch"));
  }
});

it("keeps the focus on the item that the author clicked after the source link when the 保存 fails", async () => {
  const answer = held();
  try {
    const card = await saveWaits(fakeServer([listed(WITH_CHARACTER), listed(WITH_CHARACTER)], [], [answer.answer])
      .fetchImpl);
    await clickCharacterSource();
    await userEvent.click(document.querySelector<HTMLButtonElement>('[data-settings-item="instruction"]')!);
    await expect.poll(() => [shownPanel(), focusedItem()]).toEqual(["instruction", "instruction"]);
    answer.give(new TypeError("Failed to fetch"));
    await expect.poll(() => [shownPanel(), fields()?.notice, focusedItem(), card.events])
      .toEqual(["memory", UNKNOWN, "instruction", []]);
  } finally {
    answer.give(new TypeError("Failed to fetch"));
  }
});

it("gives the focus to the item 项目指令 when its failed save changes the open card from 记忆", async () => {
  const save = held();
  try {
    const server = fakeServer([listed(ENTRIES)], [], [], { instructionSaves: [save.answer] });
    const events = await settingsPage(server.fetchImpl);
    await showSection("instruction");
    type("[data-project-instruction]", "Rule.");
    document.querySelector<HTMLButtonElement>("[data-project-instruction-save]")!.click();
    await expect.poll(() => server.sent.filter((item) => item.path.endsWith("/instruction")).length).toBe(1);
    await showSection("memory");
    await choose(3);
    await userEvent.click(document.querySelector<HTMLElement>('[data-memory-entry="3"] a[data-memory-entry-origin]')!);
    save.give(new TypeError("Failed to fetch"));
    await expect.poll(() => [shownPanel(), document.querySelector("[data-project-instruction-outcome]")?.textContent,
      focusedItem(), events]).toEqual(["instruction", UNKNOWN, "instruction", []]);
  } finally {
    save.give(new TypeError("Failed to fetch"));
  }
});

it("gives the focus to the item 记忆 when a failed delete changes the open card from 人物", async () => {
  const reply = held();
  try {
    const server = fakeServer([listed(WITH_CHARACTER)], [reply.answer]);
    const events = await settingsPage(server.fetchImpl);
    await expect.poll(() => actions(4)).toEqual(["删除"]);
    await remove(4);
    await closeAndWait(shownCard!);
    await deletesSent(server, 1);
    shownCard!.open();
    await expect.poll(cardShown).toBe(true);
    await clickCharacterSource();
    reply.give(new TypeError("Failed to fetch"));
    await expect.poll(() => [shownPanel(), actions(4), focusedItem(), events])
      .toEqual(["memory", ["删除", "无法删除这条记忆，请稍后再试。"], "memory", ["close card"]]);
  } finally {
    reply.give(new TypeError("Failed to fetch"));
  }
});

it("keeps one change at a time: while 保存 waits, 编辑 of each entry and 删除 of its entry are disabled", async () => {
  const answer = held();
  const server = fakeServer([listed(ENTRIES)], [], [answer.answer]);
  await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await change(4, "语调", "克制。");
  save();
  await expect.poll(controlState).toEqual(["off", "off"]);
  await press(4, "delete");
  await press(4, "edit");
  const waiting = [actions(4), fields()];
  // The author can read another entry, and delete it.
  await choose(2);
  const other = controlState();
  await press(2, "edit");
  const opened = fields();
  answer.give(changedTo("2"));
  await expect.poll(controlState).toEqual(["on", "on"]);
  expect([waiting, other, opened, shownEntry().title, server.sent.filter((item) => item.method === "DELETE").length])
    .toEqual([[["删除"], null], ["off", "on"], null, "林舟", 0]);
});

it("keeps the fields when a read has no such entry, and compares the text with the text at the open", async () => {
  const reply = held();
  const server = fakeServer([listed(ENTRIES), listed(WITHOUT_FIRST)], [reply.answer]);
  await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await deleteAndSend(2);
  await change(4, "语调", "克制。");
  reply.give(deleted({ kind: "conflicted", reason: "entry_changed" }));
  await expect.poll(fields).toEqual({ title: "语调", text: "克制。", save: "disabled", notice: GONE, current: null });
  expect(leavePrompt()).toBe(true);
  type("[data-memory-edit-title]", "语气");
  type("[data-memory-edit-text]", "克制。\n不用感叹号。");
  await expect.poll(leavePrompt).toBe(false);
  expect(fields()?.notice).toBe(GONE);
});

it("does nothing at a press on the selected entry, with and without a change", async () => {
  await settingsPage(fakeServer([listed(ENTRIES)]).fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  const node = () => document.querySelector("[data-memory-file] [data-memory-entry]");
  const shown = node();
  document.querySelector<HTMLButtonElement>('[data-memory-item="4"]')!.click();
  await nothingMore();
  const same = node() === shown;
  await change(4, "语调", "克制。");
  await expect.poll(leavePrompt).toBe(true);
  const form = node();
  document.querySelector<HTMLButtonElement>('[data-memory-item="4"]')!.click();
  await nothingMore();
  expect([same, leaveQuestion(), fields()?.text, node() === form]).toEqual([true, null, "克制。", true]);
});

it("closes at the click while 保存 waits, and asks for each section with a text that is not saved", async () => {
  for (const earlier of roots.splice(0)) earlier.unmount();
  const answer = held();
  const instruction = held();
  const server = fakeServer([listed(ENTRIES), listed(ENTRIES)], [], [answer.answer],
    { instructionSaves: [instruction.answer] });
  const card = renderSettingsCard({ scope: SCOPE, fetchImpl: server.fetchImpl });
  roots.push(card.root);
  await expect.poll(() => document.querySelector("[data-project-instruction]")).not.toBeNull();
  const question = () => leaveQuestion()?.querySelector("h2")?.textContent ?? null;
  const instructionText = (text: string) => type("[data-project-instruction]", text);
  // A close while 保存 of 记忆 waits.
  document.querySelector<HTMLButtonElement>('[data-settings-item="memory"]')!.click();
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await change(4, "语调", "克制。");
  save();
  await expect.poll(controlState).toEqual(["off", "off"]);
  await expect.poll(leavePrompt).toBe(false);
  card.close("card");
  await expect.poll(() => card.events).toEqual(["close card"]);
  answer.give(changedTo("2"));
  // With no command that waits, the owner removes the card. The next open reads the list again.
  await expect.poll(() => section()).toBeNull();
  card.open();
  await expect.poll(cardShown).toBe(true);
  document.querySelector<HTMLButtonElement>('[data-settings-item="memory"]')!.click();
  await expect.poll(controlState).toEqual(["on", "on"]);
  await change(2, "林舟", "他怕水。");
  await expect.poll(leavePrompt).toBe(true);
  document.querySelector<HTMLButtonElement>('[data-settings-item="instruction"]')!.click();
  await expect.poll(question).toBe("这条记忆有未保存的修改");
  document.querySelector<HTMLButtonElement>("[data-settings-stay]")!.click();
  await expect.poll(question).toBeNull();
  expect(card.events).toEqual(["close card"]);
  const both = [];
  // The section 项目指令 stays mounted while 记忆 shows, so its text goes in with no question.
  instructionText("只写短句。");
  card.close("card");
  await expect.poll(question).not.toBeNull();
  both.push(question());
  document.querySelector<HTMLButtonElement>("[data-settings-stay]")!.click();
  // The wait of the save of 项目指令 does not skip the question of 记忆.
  document.querySelector<HTMLButtonElement>("[data-project-instruction-save]")!.click();
  await expect.poll(() => server.sent.filter((item) => item.method === "PUT").length).toBe(2);
  card.close("card");
  await expect.poll(question).not.toBeNull();
  both.push(question());
  document.querySelector<HTMLButtonElement>("[data-settings-leave]")!.click();
  await expect.poll(() => card.events).toEqual(["close card", "stay card", "close card"]);
  instruction.give(new TypeError("Failed to fetch"));
  expect(both).toEqual(["项目指令和这条记忆有未保存的修改", "这条记忆有未保存的修改"]);
});

it("asks with 这条记忆有未保存的修改 before another entry, another section, and a close drop a change", async () => {
  for (const earlier of roots.splice(0)) earlier.unmount();
  const card = renderSettingsCard({ scope: SCOPE, fetchImpl: fakeServer([listed(ENTRIES)]).fetchImpl });
  roots.push(card.root);
  await expect.poll(() => document.querySelector("[data-project-instruction]")).not.toBeNull();
  document.querySelector<HTMLButtonElement>('[data-settings-item="memory"]')!.click();
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  const question = () => leaveQuestion()?.querySelector("h2")?.textContent ?? null;
  const item = (number: number) => document.querySelector<HTMLButtonElement>(`[data-memory-item="${number}"]`)!;
  // 编辑 with no change does not ask.
  await press(4, "edit");
  await expect.poll(fields).not.toBeNull();
  item(2).click();
  await expect.poll(() => shownEntry().title).toBe("林舟");
  expect([fields(), question()]).toEqual([null, null]);
  // Another entry: 留下 keeps the change, and 离开 drops it.
  await change(4, "语调", "克制。");
  await expect.poll(leavePrompt).toBe(true);
  item(2).click();
  await expect.poll(question).toBe("这条记忆有未保存的修改");
  document.querySelector<HTMLButtonElement>("[data-settings-stay]")!.click();
  await expect.poll(question).toBeNull();
  expect(fields()).toEqual({ title: "语调", text: "克制。", save: "enabled", notice: null, current: null });
  item(2).click();
  await expect.poll(question).toBe("这条记忆有未保存的修改");
  document.querySelector<HTMLButtonElement>("[data-settings-leave]")!.click();
  await expect.poll(() => shownEntry().title).toBe("林舟");
  await expect.poll(leavePrompt).toBe(false);
  expect(fields()).toBeNull();
  // Another section.
  await change(2, "林舟", "他怕水。");
  await expect.poll(leavePrompt).toBe(true);
  document.querySelector<HTMLButtonElement>('[data-settings-item="characters"]')!.click();
  await expect.poll(question).toBe("这条记忆有未保存的修改");
  expect(shownPanel()).toBe("memory");
  document.querySelector<HTMLButtonElement>("[data-settings-leave]")!.click();
  await expect.poll(shownPanel).toBe("characters");
  document.querySelector<HTMLButtonElement>('[data-settings-item="memory"]')!.click();
  await expect.poll(shownPanel).toBe("memory");
  expect([fields(), shownEntry().text]).toEqual([null, MARKUP]);
  // A close.
  await change(2, "林舟", "他怕水。");
  await expect.poll(leavePrompt).toBe(true);
  card.close("card");
  await expect.poll(question).toBe("这条记忆有未保存的修改");
  document.querySelector<HTMLButtonElement>("[data-settings-leave]")!.click();
  await expect.poll(() => card.events).toEqual(["close card"]);
});

/** The entries of the deletes that the fake Servers of the test got, in their order. */
const deletedNumbers = () => deletePaths().map((path) => Number(path.slice(-2)));
const closeCard = () => document.querySelector<HTMLElement>("[data-return-to-writing]")!.click();
/** Shows the card again, as the gear control does, and waits until it shows. */
async function openAgain() {
  shownCard!.open();
  await expect.poll(cardShown).toBe(true);
}

// The invariant of #2362: a delete that waits is not lost and does not go two times. The one moment that sends the held
// deletes is the hide of the card: a close, or a source link that the workspace opens. A second close after a new open
// sends nothing more. The deletes run together, so the order of their arrival at the Server is not a promise. The
// composer and a Project switch are in the workspace tests.
it.each([
  { name: "the cross", events: ["close card"], go: closeCard },
  { name: "Esc", events: ["close card"], go: () => userEvent.keyboard("{Escape}") },
  { name: "a press beside the card", events: ["close card"], go: () => {
    const layer = document.querySelector("[data-project-settings]")!.closest("dialog")!;
    layer.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    layer.click();
  } },
  { name: "Back", events: ["close back"], go: () => shownCard!.close("back") },
  { name: "离开 of the question of a close", events: ["close card"], go: async () => {
    await change(2, "林舟和阿青", "同乡。");
    closeCard();
    await expect.poll(leaveQuestion).not.toBeNull();
    document.querySelector<HTMLButtonElement>("[data-settings-leave]")!.click();
  } },
  { name: "a source link", events: [`chapter ${CHAPTER}`], go: () => {
    document.querySelector<HTMLElement>('[data-memory-entry="3"] a[data-memory-entry-origin]')!.click();
  } },
])("sends each held delete one time at $name, and nothing before it", async ({ events: wanted, go }) => {
  const server = fakeServer([listed(ENTRIES)], [applied(idOf(4)), applied(idOf(1))]);
  const events = await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await remove(4);
  await remove(1);
  await choose(3);
  await nothingMore();
  const before = [...server.sent];
  await go();
  await expect.poll(() => [new Set(deletedNumbers()), server.answered.deletes]).toEqual([new Set([1, 4]), 2]);
  await expect.poll(() => events).toEqual(wanted);
  await openAgain();
  closeCard();
  await expect.poll(cardShown).toBe(false);
  await nothingMore();
  expect([before, deletedNumbers().length, events.length]).toEqual([[], 2, wanted.length + 1]);
});

// A change of the section sends nothing: each foot stays in its section while the card is open, and 撤销 takes back
// the last held delete of its own section (ADR 0133). The close sends what is held.
it("keeps the held deletes of each section at a change of the section, and 撤销 takes back only its own", async () => {
  const server = await openCharacters([ENTRIES[0]!, character(5, "林舟"), character(7, "林舟",
    { origin: "author_request" }), character(8, "青石")], [applied(idOf(4)), applied(idOf(7))],
    [listed([character(5, "林舟"), character(8, "青石")])]);
  const people = characters()!;
  document.querySelector<HTMLButtonElement>('[data-character-name="林舟"]')!.click();
  await expect.poll(fileEntries).toEqual(["7", "5"]);
  pressInFile(7, "delete");
  await expect.poll(() => [fileEntries(), focusedRow(), foot(people)]).toEqual([["5"], "林舟", "已删除。撤销"]);
  pressInFile(5, "delete");
  await expect.poll(() => [names(), chosenName(), focusedRow(), foot(people)])
    .toEqual([["青石"], "青石", "青石", "已删除 2 条。撤销"]);
  await showSection("memory");
  await remove(4);
  await expect.poll(() => [foot(section()), foot(people)]).toEqual(["已删除。撤销", "已删除 2 条。撤销"]);
  await showSection("characters");
  // The last press is in 记忆, and 撤销 of 人物 takes back the last press of 人物.
  pressUndo(people);
  await expect.poll(() => [names(), fileEntries(), foot(people), foot(section()), marks("林舟")])
    .toEqual([["林舟", "青石"], ["5"], "已删除。撤销", "已删除。撤销", "1"]);
  await nothingMore();
  const held = server.sent.length;
  closeCard();
  await expect.poll(() => new Set(deletedNumbers())).toEqual(new Set([4, 7]));
  expect([held, deletedNumbers().length]).toEqual([0, 2]);
});

// 已恢复。 ends at the hide of the card. A delete of 人物 waits after the hide, so the card stays mounted, and the next
// open shows 记忆 with no foot.
it("ends 已恢复。 at the hide of the card", async () => {
  const reply = held();
  const server = fakeServer([listed([...ENTRIES, character(5, "林舟")])], [reply.answer]);
  const events = await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await showSection("characters");
  document.querySelector<HTMLButtonElement>('[data-character-name="林舟"]')!.click();
  await expect.poll(fileEntries).toEqual(["5"]);
  pressInFile(5, "delete");
  await expect.poll(() => foot(characters())).toBe("已删除。撤销");
  await showSection("memory");
  await remove(4);
  pressUndo();
  await expect.poll(foot).toBe("已恢复。");
  closeCard();
  await expect.poll(deletedNumbers).toEqual([5]);
  await openAgain();
  const shown = [shownPanel(), foot(), foot(characters())];
  reply.give(applied(idOf(5)));
  await expect.poll(() => server.answered.deletes).toBe(1);
  expect([shown, events]).toEqual([["memory", null, null], ["close card"]]);
});

// 撤销 in 人物 selects and marks the entry by its identity: a read during the hold can give it a new title.
it("selects and marks the entry of 撤销 in 人物 by its identity after a read gives it a new title", async () => {
  const people = [ENTRIES[0]!, character(5, "林舟"), character(8, "青石")];
  const renamed = [ENTRIES[0]!, character(5, "林舟舟"), character(8, "青石")];
  const server = fakeServer([listed(people), listed(renamed)], [], [updated({ kind: "conflicted", reason: "entry_deleted" })]);
  await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await showSection("characters");
  document.querySelector<HTMLButtonElement>('[data-character-name="林舟"]')!.click();
  await expect.poll(fileEntries).toEqual(["5"]);
  pressInFile(5, "delete");
  await expect.poll(names).toEqual(["青石"]);
  // A change in 记忆 that finds no entry reads the list again, during the hold.
  await showSection("memory");
  await change(4, "语调", "克制。");
  save();
  await expect.poll(() => server.paths.filter((path) => path === MEMORY).length).toBe(2);
  document.querySelector<HTMLButtonElement>("[data-memory-edit-cancel]")!.click();
  await expect.poll(() => [fields(), leavePrompt()]).toEqual([null, false]);
  await showSection("characters");
  await expect.poll(names).toEqual(["青石"]);
  pressUndo(characters());
  await expect.poll(() => [new Set(names()), chosenName(), fileEntries(), marks("林舟舟")])
    .toEqual([new Set(["林舟舟", "青石"]), "林舟舟", ["5"], "1"]);
  expect(server.sent.filter((item) => item.method === "DELETE")).toEqual([]);
});

// The words of the foot have one live region for each section. It stays in the page while the list becomes empty and
// comes back, and only its words change; 撤销 is not in it.
it("says each change of the foot in one status element that stays in its section", async () => {
  const server = fakeServer([listed([ENTRIES[0]!])]);
  await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  const status = section()!.querySelector<HTMLElement>("[data-memory-foot-status]")!;
  const words = [status.textContent];
  await remove(4);
  await expect.poll(() => status.textContent).toBe("已删除。");
  words.push(status.textContent);
  pressUndo();
  await expect.poll(() => status.textContent).toBe("已恢复。");
  words.push(status.textContent);
  expect([words, status.isConnected, status.getAttribute("role"), status.querySelector("button"),
    section()!.querySelectorAll("[role=status]").length, server.sent]).toEqual([["", "已删除。", "已恢复。"], true,
    "status", null, 1, []]);
});

it("deletes nothing at a reload with held deletes, and the browser does not ask", async () => {
  const server = fakeServer([listed(ENTRIES)]);
  await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await remove(4);
  const asks = leavePrompt();
  // A reload ends the page: the card unmounts with its held deletes.
  for (const root of roots.splice(0)) root.unmount();
  await nothingMore();
  expect([asks, server.sent]).toEqual([false, []]);
});

it("keeps the held deletes at 留下 of the question of a change, and sends them at 离开 with no change", async () => {
  const server = fakeServer([listed(ENTRIES)], [applied(idOf(4))]);
  const events = await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await remove(4);
  await change(2, "林舟和阿青", "同乡。");
  closeCard();
  await expect.poll(leaveQuestion).not.toBeNull();
  document.querySelector<HTMLButtonElement>("[data-settings-stay]")!.click();
  await expect.poll(leaveQuestion).toBeNull();
  await nothingMore();
  const stayed = [server.sent.length, foot(), fields()?.title];
  closeCard();
  await expect.poll(leaveQuestion).not.toBeNull();
  document.querySelector<HTMLButtonElement>("[data-settings-leave]")!.click();
  await expect.poll(() => [deletedNumbers(), server.answered.deletes]).toEqual([[4], 1]);
  expect([stayed, events, changes(server)]).toEqual([[0, "已删除。撤销", "林舟和阿青"], ["stay card", "close card"], []]);
});

// A source link asks first when a text is not saved: 留下 sends nothing. A source that the workspace refuses keeps the
// card, sends nothing, and keeps 撤销.
it.each([
  { name: "留下 of the question", refuse: false },
  { name: "a refusal of the workspace", refuse: true },
])("sends nothing at a source link that ends with $name, and keeps 撤销", async ({ refuse }) => {
  for (const earlier of roots.splice(0)) earlier.unmount();
  const server = fakeServer([listed(ENTRIES)]);
  shownCard = renderSettingsCard({ scope: SCOPE, fetchImpl: server.fetchImpl,
    refuse: () => refuse ? "这个章节已经不在了。" : undefined });
  roots.push(shownCard.root);
  await expect.poll(() => document.querySelector("[data-project-instruction]")).not.toBeNull();
  if (!refuse) type("[data-project-instruction]", "Unsaved rule.");
  await showSection("memory");
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await remove(4);
  await choose(3);
  document.querySelector<HTMLElement>('[data-memory-entry="3"] a[data-memory-entry-origin]')!.click();
  if (refuse) {
    await expect.poll(() => document.querySelector("[data-settings-source-refused]")?.textContent)
      .toBe("这个章节已经不在了。");
  } else {
    await expect.poll(leaveQuestion).not.toBeNull();
    const asked = server.sent.length;
    document.querySelector<HTMLButtonElement>("[data-settings-stay]")!.click();
    await expect.poll(leaveQuestion).toBeNull();
    expect(asked).toBe(0);
  }
  await nothingMore();
  expect([server.sent, foot(), cardShown(), shownCard.events]).toEqual([[], "已删除。撤销", true, []]);
});

// A 删除 while a source link waits for a save of the instruction is held. The open of the source hides the card, and
// that hide sends it.
it("sends a delete that the author pressed while a source link waits, at the open of the source", async () => {
  const save = held();
  const server = fakeServer([listed(ENTRIES)], [applied(idOf(4))], [],
    { instructionSaves: [save.answer] });
  const events = await settingsPage(server.fetchImpl);
  await showSection("instruction");
  type("[data-project-instruction]", "New rule.");
  document.querySelector<HTMLButtonElement>("[data-project-instruction-save]")!.click();
  await expect.poll(() => server.sent.some((item) => item.path.endsWith("/instruction"))).toBe(true);
  await showSection("memory");
  await choose(3);
  document.querySelector<HTMLElement>('[data-memory-entry="3"] a[data-memory-entry-origin]')!.click();
  await remove(4);
  await nothingMore();
  const waiting = [events.length, deletedNumbers()];
  save.give(jsonResponse({ schema_id: "storyos.command.save-project-instruction.response.v1",
    correlation_id: "018f0000-0000-7001-8000-0000000d2014", project_scope: SCOPE,
    instruction: { instruction_revision_id: "018f0000-0000-7001-8000-0000000d2015", revision: "1", text: "New rule." },
    effect: { kind: "authoritative_applied" } }));
  await expect.poll(() => events).toEqual([`chapter ${CHAPTER}`]);
  await expect.poll(deletedNumbers).toEqual([4]);
  expect(waiting).toEqual([0, []]);
});

// Each delete has its own answer: an applied delete stays applied. When none waits, the card shows again at the section
// of the failure, with the failed entry in its place and its sentence.
it("shows the card again with the failed entry after a close when one of two deletes fails", async () => {
  const server = fakeServer([listed(ENTRIES)], [applied(idOf(4)), new TypeError("Failed to fetch")]);
  const events = await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await remove(4);
  await remove(3);
  closeCard();
  await expect.poll(() => events).toEqual(["close card", "show again"]);
  // The dialog opens a render after "show again" (issue 2313).
  await expect.poll(() => [actions(deletedNumbers()[1]!), cardShown(), shownPanel(), titles().length, foot(),
    deletedNumbers().length]).toEqual([["删除", "无法删除这条记忆，请稍后再试。"], true, "memory", 3, null, 2]);
  const failed = deletedNumbers()[1];
  expect(titles()).toContain(ENTRIES.find((item) => item.entry_number === String(failed))!.title);
});

// A held delete goes with the version of its press. A read during the hold that gives a newer version keeps the entry
// held, and the send gets the present `changed` sentence. A read that fails keeps the held deletes and the foot.
it("keeps a held delete through a failed read and a read with a newer version, and sends the version of its press",
  async () => {
    const newer = [{ ...ENTRIES[0]!, version: "2", text: "克制。" }, ...WITHOUT_FIRST.slice(1)];
    const server = fakeServer([listed(ENTRIES), new TypeError("Failed to fetch"), listed(newer), listed(newer)],
      [deleted({ kind: "conflicted", reason: "entry_changed" })],
      [updated({ kind: "conflicted", reason: "entry_deleted" })]);
    await settingsPage(server.fetchImpl);
    await expect.poll(() => actions(4)).toEqual(["删除"]);
    await remove(4);
    // The change of entry 2 finds no such entry, so the page reads again, and that read fails.
    await change(2, "林舟和阿青", "同乡。");
    save();
    await expect.poll(() => document.querySelector("[data-memory-read-failed]")).not.toBeNull();
    const failedRead = foot();
    document.querySelector<HTMLButtonElement>("[data-memory-read-again]")!.click();
    await expect.poll(() => server.paths.filter((path) => path === MEMORY).length).toBe(3);
    await expect.poll(titles).toEqual(["阿青", "旧事"]);
    const newerRead = foot();
    closeCard();
    await expect.poll(leaveQuestion).not.toBeNull();
    document.querySelector<HTMLButtonElement>("[data-settings-leave]")!.click();
    await expect.poll(() => actions(4)).toEqual(["删除", "这条记忆已经改变，没有删除。"]);
    const sentVersion = server.sent.filter((item) => item.method === "DELETE")
      .map((item) => (item.body as { delete_memory_entry_input: { expected_version: string } })
        .delete_memory_entry_input.expected_version);
    // The dialog opens a render after the sentence (issue 2313).
    await expect.poll(cardShown).toBe(true);
    expect([failedRead, newerRead, sentVersion]).toEqual(["已删除。撤销", "已删除。撤销", ["1"]]);
  });

// A delete whose send throws (a rejected promise) ends its wait as a failure: the card shows again with its sentence.
it("ends a delete whose send throws as a failure, and shows the card again with its sentence", async () => {
  const server = fakeServer([listed(ENTRIES)]);
  const random = failingRandom();
  const events = await settingsPage(server.fetchImpl, random.cryptoImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await remove(4);
  // The identity of the delete needs random values, before each request.
  random.gate.fails = true;
  closeCard();
  await expect.poll(() => events).toEqual(["close card", "show again"]);
  random.gate.fails = false;
  await expect.poll(() => actions(4)).toEqual(["删除", "无法删除这条记忆，请稍后再试。"]);
  expect([shownCard!.failures.count, server.sent]).toEqual([1, []]);
});

// `404 resource_unavailable` of the delete itself: the Server does not have the entry, so the page shows no sentence and
// reads the list again. A 404 of the Challenge is not about the entry, and stays a failure.
it.each([
  { name: "the delete", failure: false },
  { name: "the Challenge", failure: true },
])("takes a 404 of $name", async ({ failure }) => {
  const missing = jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." },
    404);
  // The new open after the close reads the list again when the card unmounted in the meantime.
  const server = fakeServer([listed(ENTRIES), ...failure ? [] : [listed(WITHOUT_FIRST), listed(WITHOUT_FIRST)]],
    failure ? [] : [missing],
    [], { challenges: failure ? [missing] : [] });
  const events = await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await remove(4);
  closeCard();
  if (failure) {
    await expect.poll(() => events).toEqual(["close card", "show again"]);
    await expect.poll(() => actions(4)).toEqual(["删除", "无法删除这条记忆，请稍后再试。"]);
  } else {
    await expect.poll(() => server.paths.filter((path) => path === MEMORY).length).toBe(2);
    await openAgain();
    await showSection("memory");
    await expect.poll(titles).toEqual(["林舟", "阿青", "旧事"]);
    expect([events, section()!.querySelector("[role=alert]"), shownCard!.failures.count])
      .toEqual([["close card"], null, 0]);
  }
});

// 撤销 goes by the identity of the entry. With the fields of another entry open, the entry comes back at its place with
// the landing mark, and the selection and the focus stay with the fields. A press of the mouse puts the focus on 撤销,
// and the last 撤销 removes it: the focus goes back to 内容.
it("brings an entry back with the landing mark at 撤销, and the selection and the focus stay with open fields", async () => {
  const server = fakeServer([listed(ENTRIES)]);
  await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await remove(4);
  await press(2, "edit");
  await expect.poll(focused).toBe("edit-text");
  await userEvent.click(section()!.querySelector<HTMLButtonElement>("[data-memory-undo]")!);
  await expect.poll(() => [titles(), marks(4), marks(2), focused(), fields()?.title,
    document.querySelector('[data-memory-item][aria-current="true"]')?.textContent])
    .toEqual([["语气", "林舟", "阿青", "旧事"], "1", null, "edit-text", "林舟", "林舟"]);
  // After 取消 the entry of the fields stays selected.
  document.querySelector<HTMLButtonElement>("[data-memory-edit-cancel]")!.click();
  await expect.poll(fields).toBeNull();
  expect([document.querySelector('[data-memory-item][aria-current="true"]')?.textContent, shownEntry().title, foot(),
    server.sent]).toEqual(["林舟", "林舟", "已恢复。", []]);
});

// A read that succeeds and does not have a held entry removes it from the held list; a read that gives it as a
// character moves it to 人物.
it.each([
  { name: "does not have the entry", read: WITHOUT_FIRST, people: null },
  { name: "has the entry as a character", read: [character(4, "语气"), ...WITHOUT_FIRST], people: "已删除。撤销" },
])("ends a held delete in 记忆 at a read that $name", async ({ read, people }) => {
  const server = fakeServer([listed(ENTRIES), listed(read)], [], [updated({ kind: "conflicted", reason: "entry_deleted" })]);
  await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await remove(4);
  // The change of entry 2 finds no such entry, so the page reads the list again.
  await change(2, "林舟和阿青", "同乡。");
  save();
  await expect.poll(() => server.paths.filter((path) => path === MEMORY).length).toBe(2);
  await expect.poll(foot).toBe(null);
  expect([foot(characters()), server.sent.filter((item) => item.method === "DELETE")]).toEqual([people, []]);
});

// A close of the card ends the fields of an entry with no change. A failed delete of another entry then shows that
// entry with its sentence.
it("ends the fields with no change at a close, and a failed delete then shows its entry with its sentence", async () => {
  const server = fakeServer([listed(ENTRIES)], [new TypeError("Failed to fetch")]);
  const events = await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await remove(4);
  await press(2, "edit");
  await expect.poll(fields).not.toBeNull();
  closeCard();
  await expect.poll(() => events).toEqual(["close card", "show again"]);
  await expect.poll(() => actions(4)).toEqual(["删除", "无法删除这条记忆，请稍后再试。"]);
  expect([fields(), shownEntry().title]).toEqual([null, "语气"]);
});

// 删除 of an entry is disabled while a change of the same entry waits, also in 人物 when a read gives the entry as a
// character during the wait.
it("disables 删除 of an entry in 人物 while a change of the same entry waits", async () => {
  const saving = held();
  const asCharacter = [character(4, "语气"), ...ENTRIES.slice(2)];
  const server = fakeServer([listed(ENTRIES), listed(asCharacter)],
    [deleted({ kind: "conflicted", reason: "entry_changed" })], [saving.answer]);
  await settingsPage(server.fetchImpl);
  await expect.poll(() => actions(4)).toEqual(["删除"]);
  await change(4, "语调", "克制。");
  save();
  await expect.poll(controlState).toEqual(["off", "off"]);
  // A delete with the answer `changed` makes the page read the list again.
  await remove(2);
  await sendHeld("characters");
  await expect.poll(() => document.querySelector('[data-character-entry="4"] [data-memory-delete]')
    ?.getAttribute("aria-disabled")).toBe("true");
  pressInFile(4, "delete");
  await nothingMore();
  const kept = [fileEntries(), foot(characters())];
  saving.give(changedTo("2"));
  await expect.poll(() => document.querySelector('[data-character-entry="4"] [data-memory-delete]')
    ?.getAttribute("aria-disabled")).toBe(null);
  expect(kept).toEqual([["4"], null]);
});

// A hide of the card stops the fade of a landing mark. The mark goes then too, so it does not play again at the next
// show of the card.
it("removes the landing mark of a row when a hide of the card stops its fade", async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  try {
    await loaded;
    const reply = held();
    const server = fakeServer([listed(ENTRIES)], [reply.answer]);
    const events = await settingsPage(server.fetchImpl);
    await expect.poll(() => actions(4)).toEqual(["删除"]);
    await remove(4);
    await remove(2);
    pressUndo();
    const row = () => document.querySelector('[data-memory-item="2"]')!;
    await expect.poll(() => row().classList.contains("landing-mark")).toBe(true);
    closeCard();
    await expect.poll(() => row().classList.contains("landing-mark")).toBe(false);
    reply.give(new TypeError("Failed to fetch"));
    await expect.poll(() => events).toEqual(["close card", "show again"]);
    expect(row().classList.contains("landing-mark")).toBe(false);
  } finally {
    styles.remove();
  }
});
