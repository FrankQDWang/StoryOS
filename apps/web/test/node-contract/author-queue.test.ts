import { afterEach, describe, expect, it, vi } from "vitest";

import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import updateChapterFixture from "../../../../generated/golden-wire/storyos-public-release-1/update-chapter.json";
import {
  type GetManuscriptTreeResponse, StoryOSProtocolError, type UpdateChapterResponse,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { type ActEnd, createAuthorQueue, shownWith } from "../../src/author-queue.ts";
import { type ChapterUpdate, sendQueuedChapterUpdate } from "../../src/update-chapter.ts";

// The queue of the acts of the author (ADR 0164): each state of an entry against each answer of the Server.

type Titles = { a: string; b: string; c?: string };
const tree = ({ a, b, c }: Titles, revision: string): GetManuscriptTreeResponse => ({
  ...treeFixture, snapshot: { ...treeFixture.snapshot, snapshot_kind: "canonical" }, tree_revision: revision,
  volumes: [{ volume_id: "V", title: "V", order: "1", chapters: [
    { chapter_id: "a", title: a, order: "1" }, { chapter_id: "b", title: b, order: "2" },
    ...(c === undefined ? [] : [{ chapter_id: "c", title: c, order: "3" }])] }],
});
const titles = (shown: GetManuscriptTreeResponse) => shown.volumes[0]!.chapters.map((chapter) => chapter.title).join(" ");
const problem = (status: number, code: string) => Object.assign(new StoryOSProtocolError(), { code: "command_http_error",
  status, responseBody: JSON.stringify({ schema_id: "storyos.problem.v1", code }) });

type Answer = "applied" | "no_effect" | "refused" | "conflicted" | "4xx" | "no answer" | "historical";

/**
 * A page with the Chapters `a` and `b`, with their identities as titles, on a Server that gives `answers` in their order
 * and applies each rename after them. `other` changes the Server tree before the first answer. A read fails with
 * `readFails`. With `holds`, each send waits for `release`.
 */
function page({ answers = [], other, readFails = false, holds = false }: {
  answers?: Answer[]; other?: Partial<Titles>; readFails?: boolean; holds?: boolean;
} = {}) {
  let now: Titles = { a: "a", b: "b" };
  let revision = 3;
  let action = 40;
  let reads = 0;
  let keys = 0;
  const change = (next: Partial<Titles>) => { now = { ...now, ...next }; revision += 1; };
  const sent: string[] = [];
  const ends: Record<string, ActEnd["kind"] | string> = {};
  const gates: (() => void)[] = [];
  const send = async (request: ChapterUpdate, key: string): Promise<UpdateChapterResponse> => {
    sent.push(`${key} ${request.chapterId}=${request.title} at ${request.expectedTreeRevision}`);
    if (holds) await new Promise<void>((resolve) => { gates.push(resolve); });
    const answer = answers.shift() ?? (request.expectedTreeRevision === String(revision) ? "applied" : "conflicted");
    if (answer === "4xx") throw problem(400, "invalid_request");
    if (answer === "historical") throw problem(409, "historical_acknowledgement_unavailable");
    if (answer === "no answer") throw new TypeError("Failed to fetch");
    const response = updateChapterFixture as UpdateChapterResponse;
    if (answer === "no_effect") return { ...response, effect: { kind: answer, reason: "unchanged" } };
    if (answer === "refused") return { ...response, effect: { kind: answer, reason: "invalid_title" } };
    if (answer === "conflicted") return { ...response, effect: { kind: answer, reason: "stale_tree_revision" } };
    change({ [request.chapterId]: request.title });
    return { ...response, receipt: { ...response.receipt, author_action_sequence: String(action += 1) },
      effect: { kind: "authoritative_applied", chapter_id: request.chapterId, title: request.title, order: request.order,
        tree_revision: String(revision), project_activity_position: "4" } };
  };
  const queue = createAuthorQueue({ started: () => reads, send, newKey: () => `k${keys += 1}`,
    read: () => ({ sequence: reads += 1,
      tree: readFails ? Promise.reject(new TypeError("Failed to fetch")) : Promise.resolve(tree(now, String(revision))) }) });
  queue.take(reads += 1, tree(now, "3"));
  if (other !== undefined) change(other);
  const shown = () => {
    const { confirmed, entries } = queue.snapshot();
    return titles(shownWith(confirmed!, entries));
  };
  return {
    queue, sent, ends, shown, change,
    rename: (target: string, before: string, after: string) =>
      queue.add({ kind: "rename-chapter", target, before, after }, (end) => {
        ends[after] = end.kind === "applied" ? `applied ${end.action}` : end.kind;
      }),
    release: async () => { await vi.waitUntil(() => gates.length > 0); gates.shift()!(); },
    rest: () => vi.waitUntil(() => queue.snapshot().entries.length === 0),
  };
}

const GOES_AT = (revision: number) => ["k1 a=A at 3", `k2 b=B at ${revision}`];
const GOES_ON = (revision: number) => ["k1 a=A at 3", `k2 a=AA at ${revision}`];
/** The first entry renames `a` to `A`. The second one renames `a` to `AA`, which needs the first, or `b` to `B`. */
const ROWS: { name: string; setup: Parameters<typeof page>[0]; first: string;
  needs: { second: string; shown: string; sent: string[] }; free: { second: string; shown: string; sent: string[] } }[] = [
  { name: "applied", setup: {}, first: "applied 41",
    needs: { second: "applied 42", shown: "AA b", sent: GOES_ON(4) }, free: { second: "applied 42", shown: "A B", sent: GOES_AT(4) } },
  { name: "refused", setup: { answers: ["refused"] }, first: "refused",
    needs: { second: "refused", shown: "a b", sent: ["k1 a=A at 3"] }, free: { second: "applied 41", shown: "a B", sent: GOES_AT(3) } },
  { name: "refused with a status 4xx", setup: { answers: ["4xx"] }, first: "unconfirmed",
    needs: { second: "unconfirmed", shown: "a b", sent: ["k1 a=A at 3"] },
    free: { second: "applied 41", shown: "a B", sent: GOES_AT(3) } },
  { name: "conflicted with a later tree of another browser", setup: { other: { b: "b" } }, first: "conflicted",
    needs: { second: "conflicted", shown: "a b", sent: ["k1 a=A at 3"] }, free: { second: "applied 41", shown: "a B", sent: GOES_AT(4) } },
  { name: "conflicted, and the later tree has another title at the second target", setup: { other: { b: "X" } }, first: "conflicted",
    needs: { second: "conflicted", shown: "a X", sent: ["k1 a=A at 3"] },
    free: { second: "conflicted", shown: "a X", sent: ["k1 a=A at 3"] } },
  { name: "with no answer, and the Server does not have it", setup: { answers: ["no answer"] }, first: "unconfirmed",
    needs: { second: "unconfirmed", shown: "a b", sent: ["k1 a=A at 3"] }, free: { second: "applied 41", shown: "a B", sent: GOES_AT(3) } },
  { name: "with no answer, and the Server has it", setup: { answers: ["no answer"], other: { a: "A" } }, first: "applied null",
    needs: { second: "applied 41", shown: "AA b", sent: GOES_ON(4) }, free: { second: "applied 41", shown: "A B", sent: GOES_AT(4) } },
  { name: "with no answer, and the read of the tree fails", setup: { answers: ["no answer"], readFails: true }, first: "unconfirmed",
    needs: { second: "unconfirmed", shown: "a b", sent: ["k1 a=A at 3"] }, free: { second: "applied 41", shown: "a B", sent: GOES_AT(3) } },
  { name: "settled before, with an answer that the Server cannot give again", setup: { answers: ["historical"] }, first: "historical",
    needs: { second: "historical", shown: "a b", sent: ["k1 a=A at 3"] }, free: { second: "applied 41", shown: "a B", sent: GOES_AT(3) } },
];

describe("the queue of the acts of the author (ADR 0164)", () => {
  it.each(ROWS)("ends the first entry $name, and then the second one", async ({ setup, first, needs, free }) => {
    for (const [target, before, after, expected] of [["a", "A", "AA", needs], ["b", "b", "B", free]] as const) {
      const at = page(structuredClone(setup));
      at.rename("a", "a", "A");
      at.rename(target, before, after);
      expect(at.shown()).toBe(target === "a" ? "AA b" : "A B");
      await at.rest();
      expect({ first: at.ends.A, second: at.ends[after], shown: at.shown(), sent: at.sent }).toEqual({ first, ...expected });
    }
  });

  it("shows the last title at each moment, and sends one request at a time in the order of the presses", async () => {
    const at = page({ holds: true });
    at.rename("a", "a", "A");
    at.rename("b", "b", "B");
    at.rename("a", "A", "AA");
    const moments: [string, number, boolean[]][] = [];
    const look = () => moments.push([at.shown(), at.sent.length, at.queue.snapshot().entries.map(({ sent }) => sent !== undefined)]);
    look();
    for (const count of [1, 2, 3]) {
      await vi.waitUntil(() => at.sent.length === count);
      look();
      await at.release();
    }
    await at.rest();
    look();
    expect(moments).toEqual([["AA B", 0, [false, false, false]], ["AA B", 1, [true, false, false]],
      ["AA B", 2, [true, false]], ["AA B", 3, [true]], ["AA B", 3, []]]);
  });

  it("ends an entry that does not fit at the read after a refusal, before the entry in front of it goes", async () => {
    const at = page({ answers: ["refused"], holds: true });
    at.queue.landed(1, tree({ a: "a", b: "b", c: "c" }, "3"));
    at.rename("a", "a", "A");
    at.rename("b", "b", "B");
    at.rename("c", "c", "C");
    // Another browser renames the third target. The read after the refusal shows it.
    at.change({ c: "X" });
    const shown = new Set<string>();
    at.queue.subscribe(() => { shown.add(at.shown()); });
    await at.release();
    await vi.waitUntil(() => at.sent.length === 2);
    expect({ ends: at.ends, shown: [...shown], sent: at.sent })
      .toEqual({ ends: { A: "refused", C: "conflicted" }, shown: ["a B X"], sent: GOES_AT(4) });
    await at.release();
    await at.rest();
    expect(at.shown()).toBe("a B X");
  });

  it("adds nothing for a title that shows already", async () => {
    const at = page();
    expect([at.rename("a", "a", "a"), at.rename("a", "a", "A"), at.rename("a", "a", "A")]).toEqual([false, true, false]);
    await at.rest();
    expect(at.sent).toEqual(["k1 a=A at 3"]);
  });

  it("ends an entry that another browser did before its turn, and one whose target it changed, with no request", async () => {
    const at = page();
    let end!: () => void;
    at.queue.waitFor(new Promise<void>((resolve) => { end = resolve; }));
    at.rename("a", "a", "A");
    at.rename("b", "b", "B");
    at.queue.take(9, tree({ a: "A", b: "X" }, "5"));
    end();
    await at.rest();
    expect({ ends: at.ends, sent: at.sent, shown: at.shown() }).toEqual({ ends: { A: "applied null", B: "conflicted" }, sent: [], shown: "A X" });
  });

  it("sends nothing before the end of a command that is no kind yet, and the title shows", async () => {
    const at = page();
    let end!: () => void;
    at.queue.waitFor(new Promise<void>((resolve) => { end = resolve; }));
    at.rename("a", "a", "A");
    await new Promise((resolve) => { setTimeout(resolve); });
    expect([at.shown(), at.sent]).toEqual(["A b", []]);
    end();
    await at.rest();
    expect(at.sent).toEqual(["k1 a=A at 3"]);
  });

  it("shows an act one time when a read has it before its answer, and drops a read from before the landing", async () => {
    const at = page({ holds: true });
    at.rename("a", "a", "A");
    await vi.waitUntil(() => at.sent.length === 1);
    expect(at.queue.take(2, tree({ a: "A", b: "b" }, "4"))).toBe(true);
    expect(at.shown()).toBe("A b");
    await at.release();
    await at.rest();
    // The queue started no read, so the number 1 is of a read from before the landing.
    expect([at.queue.take(1, tree({ a: "a", b: "b" }, "3")), at.shown()]).toEqual([false, "A b"]);
  });
});

describe("the requests of one entry", () => {
  afterEach(() => { vi.useRealTimers(); });
  const REQUEST: ChapterUpdate = { projectId: "p", chapterId: "a", title: "A", order: "1", expectedTreeRevision: "3" };
  const json = (body: unknown, status = 200, headers = {}) => new Response(JSON.stringify(body), { status,
    headers: { "content-type": "application/json", ...headers } });
  /** Sends the entry. The command requests get `answers` in their order, and "hangs" gets no answer until its limit. */
  const sends = (answers: (Response | "hangs")[]) => {
    const commands: { key: string | null; body: string; at: number }[] = [];
    const fetchImpl: typeof fetch = (input, init) => {
      if (String(input).endsWith("/anti-forgery-challenges")) return Promise.resolve(json({ nonce: "n" }));
      commands.push({ key: new Headers(init?.headers).get("idempotency-key"), body: String(init?.body), at: Date.now() });
      const answer = answers.shift()!;
      return answer === "hangs" ? new Promise(() => {}) : Promise.resolve(answer);
    };
    const result = sendQueuedChapterUpdate({ baseUrl: "https://storyos.test", fetchImpl, cryptoImpl: crypto }, REQUEST, "key")
      .then((response) => response.effect.kind, () => "failed");
    return { commands, result };
  };

  const seconds = (commands: { at: number }[]) => commands.map(({ at }) => Math.round((at - commands[0]!.at) / 1000));

  it("sends the same request again with the same key after no answer in 10 s, and ends 60 s later", async () => {
    vi.useFakeTimers();
    const { commands, result } = sends(["hangs", "hangs"]);
    await vi.waitUntil(() => commands.length > 0);
    let ended = false;
    void result.then(() => { ended = true; });
    await vi.advanceTimersByTimeAsync(69_000);
    expect([seconds(commands), ended]).toEqual([[0, 10], false]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await result).toBe("failed");
    expect(commands.map(({ key, body }) => [key, body])).toEqual([["key", commands[0]!.body], ["key", commands[0]!.body]]);
  });

  it.each([
    { name: "takes the stored answer of the same key after a status 5xx", answers: () => [json({}, 503), json(updateChapterFixture)],
      result: "authoritative_applied", at: [0, 0] },
    { name: "waits for Retry-After after a rate limit", answers: () => [json({}, 429, { "retry-after": "4" }), json(updateChapterFixture)],
      result: "authoritative_applied", at: [0, 5] },
    { name: "sends no second request after a refusal", answers: () => [json({}, 400)], result: "failed", at: [0] },
  ])("$name", async ({ answers, result: expected, at }) => {
    vi.useFakeTimers();
    const { commands, result } = sends(answers());
    await vi.waitUntil(() => commands.length > 0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await result).toBe(expected);
    expect(seconds(commands)).toEqual(at);
  });
});
