import type { Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import "../support/short-poll.ts";

import type { MemoryEntryInspect } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { frames } from "./frames.ts";
import { memoryCommandAnswer, type MemoryCommandReply } from "./memory-command-answer.ts";
import { OWNER, jsonResponse } from "./scenario.ts";
import { cardShown, renderSettingsCard } from "./settings-card-host.ts";

// 编辑 of a part of a character in the section 人物 of the settings card (ADR 0171, #2642).
const PROJECT = "018f0000-0000-7001-8000-0000000d4001";
const SCOPE = { owner_user_id: OWNER, project_id: PROJECT };
const MEMORY = `/api/v1/projects/${PROJECT}/memory-entries`;
const INSTRUCTION = `/api/v1/projects/${PROJECT}/instruction`;
const CHAPTER = "018f0000-0000-7001-8000-0000000d4003";
const source = { kind: "chapter" as const, chapter_id: CHAPTER, title: "渡口", availability: "available" as const };

const idOf = (number: number) => `018f0000-0000-7001-8000-0000000d410${number}`;
/** The part of the background work of a character. */
const part = (number: number, title: string, fields: Partial<MemoryEntryInspect> = {}): MemoryEntryInspect => ({
  memory_entry_id: idOf(number), entry_number: String(number), version: "1", entry_type: "character", title,
  description: `描述${number}。`, text: `内容${number}。`, origin: "chapter", source,
  changed_at: "2026-11-15T08:30:00.000Z", ...fields });
/** The part of the author of a character. */
const authorPart = (number: number, title: string, fields: Partial<MemoryEntryInspect> = {}) =>
  part(number, title, { origin: "author_request", author_part: true,
    source: { kind: "conversation", conversation_id: CHAPTER, availability: "available" }, ...fields });
const INTENT = { text: "他想先把船修好。", questions: ["母亲的信在谁手里？"], chapter: null,
  recorded_at: "2026-11-16T08:30:00.000Z" };
const FLAG = { reason: "第三章说他会说话。", flagged_at: "2026-11-17T09:00:00.000Z", source };
/** 林舟 with its two parts, and 青石 with one. */
const LIN = [part(5, "林舟", { text: "他看灯。", intent: INTENT }),
  authorPart(7, "林舟", { text: "他怕水。" }), part(8, "青石")];

type Answer = Response | Error | MemoryCommandReply;
function held() {
  let give: (answer: Answer) => void = () => {};
  const answer = new Promise<Answer>((resolve) => { give = resolve; });
  return { answer, give };
}
const listed = (entries: MemoryEntryInspect[]) => jsonResponse({ schema_id: "storyos.query.memory-entries.response.v1",
  correlation_id: "018f0000-0000-7001-8000-0000000d4012", project_scope: SCOPE, entries });
const answered = (command: "updateMemoryEntry" | "deleteMemoryEntry") => (effect: Record<string, unknown>
  & { kind: string }) => memoryCommandAnswer(command, effect, { scope: SCOPE, title: "渡口" });
const [updated, deleted] = [answered("updateMemoryEntry"), answered("deleteMemoryEntry")];
const applied = (number: number, version: string) => ({ kind: "authoritative_applied", memory_entry_id: idOf(number),
  version, memory_revision: "9", project_activity_position: "7" });
const refusal = (code: string) => jsonResponse({ schema_id: "storyos.problem.v1", code, message: "Refused." }, 422);

type Queue = (Answer | Promise<Answer>)[];
/** The answers of the test: of each read of the list, and of each change and each delete of an entry by its number. */
type Queues = { reads: Queue; updates?: Record<number, Queue>; deletes?: Record<number, Queue> };
let unexpected: string[] = [];
const roots: Root[] = [];

/** Opens the card at 人物. `sent` gets each change and delete: the entry, its version, its title, and its text. */
async function openCard({ reads, updates = {}, deletes = {} }: Queues) {
  const sent: unknown[][] = [];
  const count = { reads: 0 };
  // The exact requests of the test: the method and the path with the Project and the entry.
  const commands = new Map<string, { number: number; queue: Queue }>([["PUT", updates] as const, ["DELETE", deletes] as const].flatMap(([method, queues]) =>
    Object.entries(queues).map(([number, queue]) =>
      [`${method} ${MEMORY}/${idOf(Number(number))}`, { number: Number(number), queue }] as const)));
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    if (request === `GET ${INSTRUCTION}`) {
      return jsonResponse({ schema_id: "storyos.query.project-instruction.response.v1",
        correlation_id: "018f0000-0000-7001-8000-0000000d4011", project_scope: SCOPE, instruction: null });
    }
    const command = commands.get(request);
    const queue = request === `GET ${MEMORY}` ? reads : command?.queue ?? [];
    if (request === `GET ${MEMORY}`) count.reads += 1;
    if (command !== undefined) {
      const body = JSON.parse(init?.body as string) as Record<string, Record<string, string>>;
      const change = body["update_memory_entry_input"];
      sent.push(change === undefined
        ? ["delete", command.number, body["delete_memory_entry_input"]!["expected_version"]]
        : ["change", command.number, change["expected_version"], change["title"], change["text"]]);
    }
    const answer = await queue.shift();
    if (answer === undefined) {
      unexpected.push(request);
      throw new Error(`unexpected request ${request}`);
    }
    if (answer instanceof Error) throw answer;
    return typeof answer === "function" ? answer(new Headers(init?.headers).get("idempotency-key") ?? "") : answer;
  };
  const card = renderSettingsCard({ scope: SCOPE, fetchImpl });
  roots.push(card.root);
  await expect.poll(() => document.querySelector("[data-project-instruction]")).not.toBeNull();
  item("characters").click();
  await expect.poll(names).not.toEqual([]);
  return { ...card, sent, count };
}
afterEach(() => {
  for (const root of roots.splice(0)) root.unmount();
  document.body.replaceChildren();
  const requests = unexpected;
  unexpected = [];
  expect(requests).toEqual([]);
});

const place = () => document.querySelector<HTMLElement>("[data-character-section]")!;
const one = <T extends HTMLElement = HTMLElement>(selector: string) => place().querySelector<T>(selector);
const item = (key: string) => document.querySelector<HTMLElement>(`[data-settings-item="${key}"]`)!;
const names = () => [...document.querySelectorAll("[data-character-name]")].map((name) => name.textContent);
const chosenName = () => one('[data-character-name][aria-current="true"]')?.textContent ?? null;
const shownPanel = () => document.querySelector("[data-settings-panel]:not([hidden])")?.getAttribute("data-settings-panel");
const press = (number: number, control: string) =>
  one(`[data-character-entry="${number}"] [data-memory-${control}]`)!.click();
const click = (selector: string) => document.querySelector<HTMLElement>(selector)!.click();
const question = () => document.querySelector("[data-settings-leave-confirm] h2")?.textContent ?? null;
const inText = () => document.activeElement === one("[data-memory-edit-text]");
/** Each part of the file: its number, its origin line, its text or "fields", its controls that work, and its flag. */
const file = () => [...place().querySelectorAll("[data-character-file] .character-part")].map((item) => [
  item.getAttribute("data-character-entry"),
  item.querySelector(".memory-entry-origin")?.textContent?.replace(/ .*前$/u, "") ?? null,
  item.querySelector("form") === null ? item.querySelector(".memory-entry-text")?.textContent : "fields",
  [...item.querySelectorAll(".memory-entry-buttons button:not([aria-disabled])")].map((button) => button.textContent)
    .join(" "),
  item.querySelector("[data-memory-entry-flag] p:last-child")?.textContent ?? null]);
function fields() {
  const form = one("[data-memory-edit-form]");
  return form === null ? null : { labels: [...form.querySelectorAll("label")].map((label) => label.firstChild?.textContent),
    values: [...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")].map((field) => field.value),
    save: !form.querySelector<HTMLButtonElement>("[data-memory-save]")!.disabled,
    notice: form.querySelector("[data-memory-edit-notice]")?.textContent ?? null,
    current: form.querySelector("[data-memory-edit-current]")?.textContent ?? null };
}
function type(selector: string, value: string) {
  const field = one<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  const prototype = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}
/** Opens 编辑 of the part `number`, and types its new text, and its new name when `name` is there. */
async function change(number: number, text: string, name?: string) {
  press(number, "edit");
  await expect.poll(fields).not.toBeNull();
  if (name !== undefined) type("[data-memory-edit-title]", name);
  type("[data-memory-edit-text]", text);
  await expect.poll(() => fields()?.values).toEqual(name === undefined && fields()!.values.length === 1 ? [text]
    : [name ?? one<HTMLInputElement>("[data-memory-edit-title]")!.value, text]);
  await expect.poll(leavePrompt).toBe(true);
}
/** True when a reload shows the leave prompt of the browser: the card knows that a text is not saved. */
function leavePrompt(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  globalThis.dispatchEvent(event);
  return event.defaultPrevented;
}
const save = () => one("[data-memory-save]")!.click();
const intentShown = () => one("[data-character-intent]") !== null;
const PLAIN = "来自章节《渡口》";
const ASKED = "你让助手记住的";
const EDITED = "你改过的刚刚";
const FLAG_SENTENCE = "改成对的内容，或删除这一段。";
const origins = () => file().map((row) => String(row[1]).replace(/[\d ]+.*$/u, ""));

it("changes the later part in its place, and leaves the first part and the intent as they are", async () => {
  const answer = held();
  const card = await openCard({ reads: [listed([{ ...LIN[0]!, flag: FLAG }, ...LIN.slice(1)])],
    updates: { 5: [answer.answer] } });
  await expect.poll(() => file().map((row) => [row[0], row[2], row[3], row[4]])).toEqual([
    ["7", "他怕水。", "编辑 删除", null], ["5", "他看灯。", "编辑 删除", FLAG_SENTENCE]]);
  press(5, "edit");
  // The name has its field in the first part only. The focus is in the text.
  await expect.poll(fields).toEqual({ labels: ["档案"], values: ["他看灯。"], save: true, notice: null, current: null });
  expect([inText(), file().map((row) => [row[0], row[2], row[3]])]).toEqual([true,
    [["7", "他怕水。", "删除"], ["5", "fields", ""]]]);
  type("[data-memory-edit-text]", " ");
  await expect.poll(() => fields()?.save).toBe(false);
  type("[data-memory-edit-text]", "他不看灯。\n");
  await expect.poll(() => fields()?.save).toBe(true);
  save();
  // At the click: the text of the author with 你改过的 and 刚刚, no flag, the same order, and the intent.
  await expect.poll(fields).toBeNull();
  await expect.poll(() => document.activeElement === one('[data-character-entry="5"] [data-memory-edit]')).toBe(true);
  const waiting = [file().map((row) => [row[0], row[2], row[3], row[4]]), file()[1]![1], intentShown()];
  answer.give(updated(applied(5, "2")));
  await expect.poll(() => file().map((row) => row[3])).toEqual(["编辑 删除", "编辑 删除"]);
  expect({ waiting, after: [origins(), file()[1]![1], intentShown()], sent: card.sent, reads: card.count.reads }).toEqual({
    waiting: [[["7", "他怕水。", "删除", null], ["5", "他不看灯。", "", null]], EDITED, true],
    after: [[ASKED, "你改过的刚刚"], EDITED, true], sent: [["change", 5, "1", "林舟", "他不看灯。"]], reads: 1 });
});

it("keeps the part of the author first after an edit of each part", async () => {
  await openCard({ reads: [listed([part(5, "林舟", { origin: "author_edit", source: null }),
    authorPart(7, "林舟", { origin: "author_edit", source: null })])] });
  await expect.poll(() => file().map((row) => row[0])).toEqual(["7", "5"]);
});

it("gives a new name to each part at the click, keeps it selected, and empties a search that hides it", async () => {
  const answer = held();
  const card = await openCard({ reads: [listed(LIN)],
    updates: { 7: [answer.answer], 5: [updated(applied(5, "3"))] } });
  type("[data-character-search]", "舟");
  await expect.poll(names).toEqual(["林舟"]);
  const before = origins();
  press(7, "edit");
  await expect.poll(fields).toEqual({ labels: ["名字", "档案"], values: ["林舟", "他怕水。"], save: true, notice: null,
    current: null });
  type("[data-memory-edit-title]", " 沈渡 ");
  await expect.poll(() => fields()?.values[0]).toBe(" 沈渡 ");
  save();
  await expect.poll(names).toEqual(["沈渡", "青石"]);
  // A change of only the name keeps the origin line and the time of each part.
  const waiting = [chosenName(), one<HTMLInputElement>("[data-character-search]")!.value,
    one("[data-character-file] h3")?.textContent, file().map((row) => row[2]), origins(), intentShown()];
  answer.give(updated(applied(7, "2")));
  // The answer gives the other part its new version with no read.
  await expect.poll(() => file().map((row) => row[3])).toEqual(["编辑 删除", "编辑 删除"]);
  expect([names(), chosenName()]).toEqual([["沈渡", "青石"], "沈渡"]);
  await change(5, "他不看灯。");
  save();
  await expect.poll(() => card.sent.length).toBe(2);
  await expect.poll(() => file().map((row) => row[3])).toEqual(["编辑 删除", "编辑 删除"]);
  expect({ waiting, reads: card.count.reads, sent: card.sent }).toEqual({
    waiting: ["沈渡", "", "沈渡", ["他怕水。", "他看灯。"], before, true], reads: 1,
    sent: [["change", 7, "1", "沈渡", "他怕水。"], ["change", 5, "2", "沈渡", "他不看灯。"]] });
});

const UNKNOWN = "无法确认是否已保存，请再试一次。";
const gone = (number: number, version: string) => deleted({ kind: "authoritative_applied",
  memory_entry_id: idOf(number), version, memory_revision: "9", project_activity_position: "7" });

it("sends a delete that goes during a new name at the version after the edits of the author", async () => {
  const answer = held();
  const card = await openCard({ reads: [listed(LIN)],
    updates: { 5: [updated(applied(5, "2"))], 7: [answer.answer] }, deletes: { 5: [gone(5, "4")] } });
  await change(5, "他不看灯。");
  save();
  await expect.poll(() => file().map((row) => row[3])).toEqual(["编辑 删除", "编辑 删除"]);
  press(5, "delete");
  await expect.poll(() => file().map((row) => row[0])).toEqual(["7"]);
  await change(7, "他怕水。", "沈渡");
  save();
  await expect.poll(() => card.sent.length).toBe(2);
  await expect.poll(leavePrompt).toBe(false);
  // The close sends the delete, which waits for the answer of the new name.
  click("[data-return-to-writing]");
  await expect.poll(cardShown).toBe(false);
  answer.give(updated(applied(7, "2")));
  await expect.poll(() => card.sent).toEqual([["change", 5, "1", "林舟", "他不看灯。"],
    ["change", 7, "1", "沈渡", "他怕水。"], ["delete", 5, "3"]]);
  await expect.poll(() => document.querySelector("[data-character-section]")).toBeNull();
  expect([card.events, card.failures.count]).toEqual([["close card"], 0]);
});

it("sends a held delete at the version of its press after a read with a new flag of the part", async () => {
  const card = await openCard({ updates: { 8: [updated({ kind: "conflicted", reason: "entry_changed" })] },
    reads: [listed(LIN), listed([{ ...LIN[0]!, version: "2", flag: FLAG }, ...LIN.slice(1)]), listed(LIN)],
    deletes: { 5: [deleted({ kind: "conflicted", reason: "entry_changed" })] } });
  press(5, "delete");
  await expect.poll(() => file().map((row) => row[0])).toEqual(["7"]);
  click('[data-character-name="青石"]');
  await expect.poll(chosenName).toBe("青石");
  await change(8, "他会撑船。");
  save();
  await expect.poll(() => fields()?.current).toBe("青石内容8。");
  one("[data-memory-edit-cancel]")!.click();
  await expect.poll(leavePrompt).toBe(false);
  click("[data-return-to-writing]");
  await expect.poll(() => card.sent.at(-1)).toEqual(["delete", 5, "1"]);
  await expect.poll(() => card.count.reads).toBe(3);
});

it("gives a part one new version when a read has the new name before the answer of the change", async () => {
  const named = LIN.slice(0, 2).map((entry) => ({ ...entry, title: "沈渡", version: "2" }));
  const card = await openCard({ reads: [listed(LIN), listed([...named, LIN[2]!])],
    updates: { 7: [new TypeError("Failed to fetch"), updated(applied(7, "2"))], 5: [updated(applied(5, "3"))] } });
  await change(7, "他怕水。", "沈渡");
  save();
  await expect.poll(() => fields()?.notice).toBe(UNKNOWN);
  await expect.poll(names).toEqual(["沈渡", "青石"]);
  save();
  await expect.poll(() => file().map((row) => row[3])).toEqual(["编辑 删除", "编辑 删除"]);
  await change(5, "他不看灯。");
  save();
  await expect.poll(() => card.sent.at(-1)).toEqual(["change", 5, "2", "沈渡", "他不看灯。"]);
  await expect.poll(fields).toBeNull();
});

it.each([
  { name: "applied", answer: () => updated(applied(7, "2")), version: "2" },
  { name: "refused", answer: () => refusal("memory_entry_exists"), version: "1" },
])("sends a delete that the author presses during a new name at the version after the answer: $name",
  async ({ answer, version }) => {
    const reply = held();
    const card = await openCard({ reads: [listed(LIN)], updates: { 7: [reply.answer] },
      deletes: { 5: [gone(5, "3")] } });
    await change(7, "他怕水。", "沈渡");
    save();
    await expect.poll(names).toEqual(["沈渡", "青石"]);
    press(5, "delete");
    await expect.poll(() => file().map((row) => row[0])).toEqual(["7"]);
    reply.give(answer());
    if (version === "1") {
      await expect.poll(fields).not.toBeNull();
      one("[data-memory-edit-cancel]")!.click();
    }
    await expect.poll(() => file()[0]![3]).toBe("编辑 删除");
    await expect.poll(leavePrompt).toBe(false);
    click("[data-return-to-writing]");
    await expect.poll(() => card.sent.at(-1)).toEqual(["delete", 5, version]);
  });

it("shows the sentence of a name in use at the press, and sends nothing", async () => {
  const card = await openCard({ reads: [listed(LIN)] });
  await change(7, "他怕水。", " 青石 ");
  save();
  await expect.poll(() => fields()?.notice).toBe("已经有同名的人物，请换一个名字。");
  expect([names(), chosenName(), fields()?.values, fields()?.save, card.sent]).toEqual([["林舟", "青石"], "林舟",
    [" 青石 ", "他怕水。"], true, []]);
});

it("sends the held delete of a character before a change that takes its name", async () => {
  const answer = held();
  const card = await openCard({ reads: [listed(LIN)], updates: { 7: [updated(applied(7, "2"))] },
    deletes: { 8: [answer.answer] } });
  click('[data-character-name="青石"]');
  await expect.poll(chosenName).toBe("青石");
  press(8, "delete");
  await expect.poll(names).toEqual(["林舟"]);
  click('[data-character-name="林舟"]');
  await expect.poll(chosenName).toBe("林舟");
  await change(7, "他怕水。", "青石");
  save();
  await expect.poll(names).toEqual(["青石"]);
  await expect.poll(() => card.sent).toEqual([["delete", 8, "1"]]);
  await frames(2);
  expect([card.sent.length, one("[data-memory-foot]")]).toEqual([1, null]);
  answer.give(gone(8, "2"));
  await expect.poll(() => card.sent.at(-1)).toEqual(["change", 7, "1", "青石", "他怕水。"]);
  await expect.poll(() => file().map((row) => [row[2], row[3]])).toEqual([["他怕水。", "编辑 删除"],
    ["他看灯。", "编辑 删除"]]);
});

it("sends a text that the author did not change as it is", async () => {
  const text = "\n他怕水。\n\n他去过对岸。\n";
  const card = await openCard({ reads: [listed([LIN[0]!, { ...LIN[1]!, text }, LIN[2]!])],
    updates: { 7: [updated(applied(7, "2"))] } });
  press(7, "edit");
  await expect.poll(fields).not.toBeNull();
  type("[data-memory-edit-title]", "沈渡");
  await expect.poll(() => fields()?.values[0]).toBe("沈渡");
  save();
  await expect.poll(() => card.sent).toEqual([["change", 7, "1", "沈渡", text]]);
  await expect.poll(fields).toBeNull();
});

const GONE = "这份档案已经删除，你的修改没有保存。";
it.each([
  { name: "memory_entry_invalid", answer: () => refusal("memory_entry_invalid"),
    notice: "名字只能写一行，名字和档案都不能为空。" },
  { name: "memory_entry_too_long", answer: () => refusal("memory_entry_too_long"),
    notice: "名字最多 30 个字，档案最多 4000 个字。" },
  { name: "memory_entry_exists", answer: () => refusal("memory_entry_exists"), notice: "已经有同名的人物，请换一个名字。" },
  { name: "memory_index_full", answer: () => refusal("memory_index_full"), notice: "记忆已经满了，请先删掉几条再保存。" },
  { name: "a failed request", answer: (): Answer => new TypeError("Failed to fetch"), read: LIN, notice: UNKNOWN },
  { name: "entry_deleted", answer: () => updated({ kind: "conflicted", reason: "entry_deleted" }),
    read: [LIN[0]!, LIN[2]!], notice: GONE, canSave: false },
  { name: "entry_deleted of the only part", answer: () => updated({ kind: "conflicted", reason: "entry_deleted" }),
    read: [LIN[2]!], notice: GONE, canSave: false },
  { name: "entry_changed", answer: () => updated({ kind: "conflicted", reason: "entry_changed" }),
    read: [LIN[0]!, { ...LIN[1]!, version: "2", text: "他不怕水。" }, LIN[2]!],
    notice: "这份档案有了新的内容（见下方），你的修改没有保存。", current: "林舟他不怕水。" },
])("opens the fields again with the text and the name of the author after $name",
  async ({ answer, read, notice, canSave = true, current = null }) => {
    const reply = held();
    await openCard({ reads: [listed(LIN), ...read === undefined ? [] : [listed(read)]],
      updates: { 7: [reply.answer] } });
    await change(7, "他怕火。", "沈渡");
    save();
    await expect.poll(names).toEqual(["沈渡", "青石"]);
    // The author reads another character while the change waits. The failure shows the character of the change again.
    click('[data-character-name="青石"]');
    await expect.poll(chosenName).toBe("青石");
    reply.give(answer());
    await expect.poll(fields).toEqual({ labels: ["名字", "档案"], values: ["沈渡", "他怕火。"], save: canSave, notice,
      current });
    expect([one("[data-character-file] h3")?.textContent, inText(), file()[0]![2]]).toEqual(["林舟", true, "fields"]);
  });

it.each([
  { number: 7, values: ["林舟", "他怕火。"], other: "5" },
  { number: 5, values: ["他怕火。"], other: "7" },
])("keeps the file of the character when the part $number becomes an entry of another type",
  async ({ number, values, other }) => {
    const read = LIN.map((entry): MemoryEntryInspect => entry.memory_entry_id !== idOf(number) ? entry
      : { ...part(number, "渡口的旧事"), entry_type: "other", version: "2" });
    await openCard({ reads: [listed(LIN), listed(read)],
      updates: { [number]: [updated({ kind: "conflicted", reason: "entry_changed" })] } });
    await change(number, "他怕火。");
    save();
    await expect.poll(fields).toEqual({ labels: values.length === 2 ? ["名字", "档案"] : ["档案"], values, save: false,
      notice: "这份档案现在是一条记忆，不能在这里编辑。", current: `渡口的旧事内容${number}。` });
    expect([one("[data-character-file] h3")?.textContent, chosenName(), names(), inText(),
      [...place().querySelectorAll("[data-character-file] .character-part")].map((item) =>
        item.querySelector("form") === null ? item.getAttribute("data-character-entry") : String(number))])
      .toEqual(["林舟", "林舟", ["林舟", "青石"], true, ["7", "5"]]);
    one("[data-memory-edit-cancel]")!.click();
    await expect.poll(fields).toBeNull();
    expect([chosenName(), file().map((row) => row[0])]).toEqual(["林舟", [other]]);
  });

it("gives the focus of the card to the fields of the section that shows, and not to fields in a hidden section",
  async () => {
    const note: MemoryEntryInspect = { ...part(1, "语气"), entry_type: "other" };
    await openCard({ reads: [listed([note, ...LIN])] });
    item("memory").click();
    await expect.poll(shownPanel).toBe("memory");
    // Open fields with no change ask nothing, so they stay in the hidden section.
    click("[data-memory-section] [data-memory-edit]");
    await expect.poll(() => document.querySelector("[data-memory-section] [data-memory-edit-text]")).not.toBeNull();
    item("characters").click();
    await expect.poll(shownPanel).toBe("characters");
    press(7, "edit");
    // The fields take the focus one render before the card knows that its focus is for them.
    await expect.poll(() => [inText(), one("[data-memory-edit-text]")?.hasAttribute("data-card-focus")]).toEqual([true, true]);
    // The browser closes the dialog after a second Esc, and the card shows again.
    const dialog = document.querySelector("[data-project-settings]")!.closest("dialog")!;
    let shownAgain = false;
    dialog.addEventListener("close", () => { shownAgain = true; });
    dialog.close();
    await expect.poll(() => [shownAgain, cardShown()]).toEqual([true, true]);
    expect(inText()).toBe(true);
  });

it("keeps a new name of the other part in the fields of a later part after entry_changed", async () => {
  const named = LIN.slice(0, 2).map((entry) => ({ ...entry, title: "沈渡", version: "2" }));
  const card = await openCard({ reads: [listed(LIN), listed([...named, LIN[2]!])],
    updates: { 5: [updated({ kind: "conflicted", reason: "entry_changed" }), updated(applied(5, "3"))] } });
  await change(5, "他不看灯。");
  save();
  await expect.poll(() => fields()?.current).toBe("沈渡他看灯。");
  save();
  await expect.poll(() => card.sent.at(-1)).toEqual(["change", 5, "2", "沈渡", "他不看灯。"]);
  await expect.poll(fields).toBeNull();
});

it("keeps the fields and their focus at 删除 of the other part and at 撤销", async () => {
  await openCard({ reads: [listed(LIN)] });
  await change(7, "他怕火。");
  press(5, "delete");
  await expect.poll(() => file().map((row) => row[0])).toEqual(["7"]);
  const away = [fields()?.values, inText(), one("[data-memory-foot]")?.textContent];
  one("[data-memory-undo]")!.click();
  await expect.poll(() => file().map((row) => [row[0], row[2]])).toEqual([["7", "fields"], ["5", "他看灯。"]]);
  expect({ away, back: [fields()?.values, inText()] }).toEqual({
    away: [["林舟", "他怕火。"], true, "已删除。撤销"], back: [["林舟", "他怕火。"], true] });
});

it("asks with 这个人物有未保存的修改 before another character, another section, and a close drop a change", async () => {
  const card = await openCard({ reads: [listed(LIN)] });
  const leave = async (action: () => void, title = "这个人物有未保存的修改") => {
    action();
    await expect.poll(question).toBe(title);
  };
  // Open fields with no change ask nothing.
  press(7, "edit");
  await expect.poll(fields).not.toBeNull();
  click('[data-character-name="青石"]');
  await expect.poll(() => [chosenName(), fields(), question()]).toEqual(["青石", null, null]);
  click('[data-character-name="林舟"]');
  await expect.poll(chosenName).toBe("林舟");
  await change(7, "他怕火。");
  // A search that hides the character keeps the fields.
  type("[data-character-search]", "青");
  await expect.poll(names).toEqual(["青石"]);
  expect(fields()?.values).toEqual(["林舟", "他怕火。"]);
  await leave(() => click('[data-character-name="青石"]'));
  click("[data-settings-stay]");
  await expect.poll(question).toBeNull();
  expect(fields()?.values).toEqual(["林舟", "他怕火。"]);
  await leave(() => item("memory").click());
  click("[data-settings-leave]");
  await expect.poll(shownPanel).toBe("memory");
  item("characters").click();
  await expect.poll(shownPanel).toBe("characters");
  type("[data-character-search]", "");
  await expect.poll(names).toEqual(["林舟", "青石"]);
  click('[data-character-name="林舟"]');
  await expect.poll(() => file().map((row) => row[2])).toEqual(["他怕水。", "他看灯。"]);
  await change(7, "他怕火。");
  await leave(() => card.close("card"));
  click("[data-settings-stay]");
  await expect.poll(question).toBeNull();
  const instruction = document.querySelector<HTMLTextAreaElement>("[data-project-instruction]")!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(instruction, "只写短句。");
  instruction.dispatchEvent(new Event("input", { bubbles: true }));
  await frames(2);
  await leave(() => card.close("card"), "项目指令和这个人物有未保存的修改");
  click("[data-settings-leave]");
  await expect.poll(() => card.events).toEqual(["stay card", "close card"]);
});

it("shows the card again at 人物 with the fields after a close while a 保存 that fails waits", async () => {
  const answer = held();
  const card = await openCard({ reads: [listed(LIN), listed(LIN)], updates: { 5: [answer.answer] } });
  await change(5, "他不看灯。");
  save();
  await expect.poll(leavePrompt).toBe(false);
  item("instruction").click();
  await expect.poll(shownPanel).toBe("instruction");
  card.close("card");
  await expect.poll(cardShown).toBe(false);
  answer.give(new TypeError("Failed to fetch"));
  await expect.poll(() => [card.events, cardShown(), shownPanel(), fields()?.notice, inText()])
    .toEqual([["close card", "show again"], true, "characters", UNKNOWN, true]);
});

it("keeps one change at a time in 记忆 and 人物", async () => {
  const answer = held();
  const note: MemoryEntryInspect = { ...part(1, "语气"), entry_type: "other" };
  await openCard({ reads: [listed([note, ...LIN])], updates: { 7: [answer.answer] } });
  await change(7, "他怕火。");
  save();
  await expect.poll(fields).toBeNull();
  item("memory").click();
  const edit = () => document.querySelector("[data-memory-section] [data-memory-edit]")?.getAttribute("aria-disabled")
    ?? null;
  await expect.poll(edit).toBe("true");
  answer.give(updated(applied(7, "2")));
  await expect.poll(edit).toBeNull();
});
