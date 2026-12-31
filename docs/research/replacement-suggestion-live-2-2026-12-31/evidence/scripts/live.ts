// The live run of #2744: the assistant suggests a replacement in the whole manuscript (ADR 0170). One new Project with
// the seven Chapters of the tracked fixture, written through the public commands. Then one Run for each of its four
// requests, each in a new Conversation. The script scores each card against the known answers before a press. Then the
// Web case: the card, its drawer, 替换, and 撤销, with no model request. notes.json has each call of each Run. The dump comes
// last, and also after a stop. One round is one start of run.sh on a new disposable database.
// With STORYOS_LIVE_REHEARSAL=1 (the fake destination) each message is a script line with the known answers. The request
// title_of_two_persons has three planted faults, so that the record shows how it counts them, and the last request gives an
// ordinary edit, so that the Web case has a kept paragraph.
//
// STORYOS_LIVE_ROOT=<checkout> node live.ts <Server URL> <Worker PID> <output directory>
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { answered, type Fixture, plain, score, type Shown } from "./score.ts";

const root = process.env.STORYOS_LIVE_ROOT ?? "";
assert.ok(root, "STORYOS_LIVE_ROOT is necessary");
const rehearsal = process.env.STORYOS_LIVE_REHEARSAL === "1";
const client = await import(`${root}/generated/typescript/storyos-public-release-1/client.mjs`);
const { authorEditRequest, runRequest } = await import(`${root}/apps/web/test/support/acceptance.ts`);
const { TestServer, createStory, setCurrentChapterInput } = await import(`${root}/apps/web/test/support/http-harness.ts`);
const { queryStoryOSPostgres } = await import(`${root}/apps/web/test/support/node-integration.ts`);
const { chromium } = await import(`${root}/apps/web/node_modules/playwright/index.mjs`);
const fixture = JSON.parse(readFileSync(join(root, "crates/storyos-core/src/replacement_manuscript.json"), "utf8")) as Fixture;

const [baseUrl = "", workerPid = "", outDir = ""] = process.argv.slice(2);
assert.ok(baseUrl && workerPid && outDir, "usage: live.ts <Server URL> <Worker PID> <output directory>");
const REQUEST_INPUT_LIMIT = 60_000;
const RUN_LIMIT_MS = 10 * 60_000;
mkdirSync(join(outDir, "wire"), { recursive: true });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const save = (name: string, value: unknown) => writeFileSync(join(outDir, name), `${JSON.stringify(value, null, 2)}\n`);

const lines: string[] = [];
function note(line: string): void {
  const stamped = `${new Date().toISOString()} ${line}`;
  lines.push(stamped);
  console.log(stamped);
  writeFileSync(join(outDir, "run.log"), `${lines.join("\n")}\n`);
}
class Stop extends Error {}

const sql = (query: string): Promise<string> => queryStoryOSPostgres(query);
async function rows<T>(query: string): Promise<T[]> {
  return JSON.parse(await sql(`SELECT coalesce(json_agg(row_to_json(q)), '[]'::json) FROM (${query}) AS q;`)) as T[];
}

/** Sends one command, with a line in the log before it. */
function logged<T>(label: string, action: () => Promise<T>): Promise<T> {
  note(`command ${label}`);
  return action();
}

const runLabels = new Map<string, string>();
type Usage = { requests: number; input_tokens: number; output_tokens: number; largest_input: number };

/** The stops of the plan: a request above the input limit, an AgentRun of another kind, the guard, or the subscription. */
async function checkLimits(label: string): Promise<void> {
  const [usage] = await rows<{ requests: number; request_max: number | null; other_runs: number }>(`
    SELECT (SELECT count(*) FROM storyos.model_attempts)::int AS requests,
      (SELECT max((payload #>> '{usage,input_tokens}')::int) FROM storyos.model_attempts)::int AS request_max,
      (SELECT count(*) FROM storyos.agent_runs WHERE run_kind <> 'author')::int AS other_runs`);
  note(`limits after ${label}: ${JSON.stringify(usage)}`);
  if ((usage!.request_max ?? 0) > REQUEST_INPUT_LIMIT || usage!.other_runs > 0) throw new Stop(`a limit of the plan after ${label}`);
  const worker = readFileSync(join(outDir, "worker.log"), "utf8");
  if (worker.includes("live_guard") || worker.includes('"sql_state":"P0001"')) throw new Stop(`the guard refused after ${label}`);
  if (worker.includes("InvalidSubscription")) throw new Stop(`InvalidSubscription after ${label}`);
}

const story = await createStory(TestServer.at(baseUrl), { title: "旧信", assistance: true, chapters: fixture.chapters.map(({ title }) => title) });
const chapterIds = story.chapterIds as string[];
const projectId = story.projectId as string;
const call = { baseUrl, projectId, fetchImpl: story.fetchImpl };
note(`project ${projectId}, ${chapterIds.length} Chapters`);
const chapterOf = async (index: number) => (await client.getChapter({ ...call, chapterId: chapterIds[index]! })).chapter.current_revision;
const texts = async () => Promise.all(chapterIds.map(async (_id, index) => (await chapterOf(index)).blocks.map(({ text }: { text: string }) => text) as string[]));
const TEXTS = fixture.chapters.map(({ paragraphs }) => paragraphs.map(plain));
const record: Record<string, unknown>[] = [];
let blocks: string[][] = [];

/** Writes each Chapter with two edits: the whole text, and one split for each paragraph. The first Chapter is open at the end. */
async function writeManuscript(): Promise<void> {
  const { editor_session: { editor_session_id: editorSessionId } } = await logged("createEditorSession", () => story.openEditorSession());
  let current = chapterIds[0]!;
  let sequence = 0;
  const edit = async (label: string, primitives: unknown[]) => {
    sequence += 1;
    const request = await authorEditRequest({ baseUrl }, { prepared: { projectId, fetchImpl: story.fetchImpl },
      session: { editor_session: { editor_session_id: editorSessionId } } }, primitives, { kind: "authoritative" }, String(sequence), (0xe700 + sequence).toString(16));
    const { response, body } = await logged(`applyAuthorEdit ${label}`, () => story.send("applyAuthorEdit", { request }));
    if (response.effect.kind !== "authoritative_applied") throw new Stop(`${label}: ${body}`);
    return response.effect.authoritative_revision;
  };
  for (const index of TEXTS.keys().toArray().reverse()) {
    const head = await chapterOf(index);
    if (current !== chapterIds[index]) {
      await logged(`setCurrentChapter ${index + 1}`, () => story.send("setCurrentChapter", setCurrentChapterInput(story, editorSessionId, {
        chapterId: chapterIds[index]!, expectedCurrentChapterId: current, expectedTargetRevisionId: head.revision_id })));
      current = chapterIds[index]!;
    }
    const paragraphs = TEXTS[index]!;
    const whole = await edit(`text ${index + 1}`, [{ kind: "replace_block_selection", manuscript_block_id: head.blocks[0].manuscript_block_id, from: 0, to: 0, text: paragraphs.join("") }]);
    let blockId = whole.blocks[0].manuscript_block_id as string;
    await edit(`paragraphs ${index + 1}`, paragraphs.slice(0, -1).map((text) => {
      const split = { kind: "split_block", manuscript_block_id: blockId, offset: text.length, new_manuscript_block_id: story.key() as string };
      blockId = split.new_manuscript_block_id;
      return split;
    }));
  }
  assert.deepEqual(await texts(), TEXTS, "the manuscript is the one of the fixture");
  blocks = await Promise.all(chapterIds.map(async (_id, index) => (await chapterOf(index)).blocks.map((block: { manuscript_block_id: string }) => block.manuscript_block_id)));
  save("project.json", { projectId, chapterIds, blocks });
}

const INTERNAL = /[a-z]+_[a-z_]+|[0-9a-f]{8}-[0-9a-f]{4}|\b(?:finish|null|note|Skill|Tool|Block|Run)\b/u;
const noteRows: Record<string, unknown>[] = [];
/** Each call of one Run with its response and its note. `kind` of a later note is a judgment, so a person writes it. */
async function recordNotes(id: string, runId: string): Promise<void> {
  const calls = await rows<{ response: number; call: number; function_name: string; state: string; note: string | null }>(`SELECT decision_position::int AS response,
      call_position::int AS call, function_name, state, work_note AS note FROM storyos.tool_calls WHERE run_id = '${runId}'::uuid ORDER BY decision_position, call_position`);
  // finish has no argument note, so it is not a call of the rule.
  const work = calls.filter(({ function_name: name }) => name !== "finish");
  const noted = work.filter((each) => each.note !== null);
  const responses = noted.map(({ response }) => response);
  // The text that the model writes beside its calls. The Host does not show it.
  const beside = await rows<{ response: number; text: string }>(`SELECT a.decision_position::int AS response, item ->> 'text' AS text
    FROM storyos.model_attempts AS a, jsonb_array_elements(coalesce(a.payload -> 'items', '[]'::jsonb)) AS item
    WHERE a.run_id = '${runId}'::uuid AND item ->> 'role' = 'assistant' AND coalesce(item ->> 'text', '') <> '' ORDER BY a.decision_position, a.model_attempt_id`);
  noteRows.push({ id, run_id: runId, texts_beside_the_calls: beside, first_call_has_a_note: work.length === 0 ? null : work[0]!.note !== null,
    responses_with_two_notes: [...new Set(responses.filter((response, at) => responses.indexOf(response) !== at))],
    notes_with_an_internal_name: noted.filter((each) => INTERNAL.test(each.note!)).map((each) => each.note), calls: calls.map((each) => ({ ...each,
      kind: each.note === null ? null : each === work[0] ? "start" : "to judge: news, or only says the call" })) });
  save("notes.json", noteRows);
  note(`${id} texts beside the calls: ${JSON.stringify(beside.map((each) => [each.response, each.text]))}`);
  note(`${id} notes: ${JSON.stringify(work.map((each) => [each.response, each.function_name, each.note]))}`);
}

type Card = { id: string; runId: string; conversationId: string; toolCallId: string; shown: Shown[] };
/** Sends one message in a new Conversation, and waits for the end of its Run. */
async function sends(id: string, message: string, text: string) {
  let sentAt = 0;
  const { response, body } = await logged(`createAgentRun ${id}`, () => {
    sentAt = Date.now();
    return story.send("createAgentRun", { request: runRequest(chapterIds[0]!, story.key(), text) });
  });
  if (response.effect.kind !== "admitted") throw new Stop(`${id} was not admitted: ${body}`);
  const { run_id: runId, conversation_id: conversationId } = response.effect;
  runLabels.set(runId, id);
  note(`run ${id} ${runId}`);
  let run: any;
  for (;;) {
    run = await client.getAgentRun({ ...call, runId });
    if (["completed", "refused", "cancelled"].includes(run.status)) break;
    if (Date.now() - sentAt > RUN_LIMIT_MS) throw new Stop(`no end of ${id} in 10 minutes`);
    await sleep(300);
  }
  const milliseconds = Date.now() - sentAt;
  const [usage] = await rows<Usage>(`SELECT count(*)::int AS requests, sum((payload #>> '{usage,input_tokens}')::int)::int AS input_tokens,
      sum((payload #>> '{usage,output_tokens}')::int)::int AS output_tokens,
      max((payload #>> '{usage,input_tokens}')::int)::int AS largest_input
    FROM storyos.model_attempts WHERE run_id = '${runId}'::uuid`);
  const calls = await rows<{ function_name: string; state: string; refusal: string | null }>(`SELECT function_name, state, refusal FROM storyos.tool_calls
    WHERE run_id = '${runId}'::uuid ORDER BY decision_position, call_position`);
  const results = (run.results ?? []) as any[];
  const facts = { id, message, run_id: runId, status: run.status, milliseconds, usage, tool_calls: calls.map(({ function_name: name, state, refusal }) => [name, state, refusal]),
    results: results.map(({ kind }) => kind), answer: results.filter(({ kind }) => kind === "answer").map(({ text: words }) => words) };
  await recordNotes(id, runId);
  return { runId, conversationId, milliseconds, usage, results, facts };
}

/** Sends one request of the fixture, and scores its card. */
async function request({ id, message, pairs }: Fixture["requests"][number]): Promise<Card | undefined> {
  const text = rehearsal && id === "thing_with_unrelated_names" ? `SCRIPT:propose_block ${blocks[0]![0]}` : rehearsal ? `SCRIPT:search_manuscript ${pairs[0]!.text}\nSCRIPT:propose_replacement ${answered(fixture, pairs, blocks, id === "title_of_two_persons")}` : message;
  const { runId, conversationId, milliseconds, usage, results, facts } = await sends(id, message, text);
  const card = results.find(({ kind }) => kind === "replacement");
  if (card === undefined) {
    record.push({ ...facts, card: null });
    save("record.json", record);
    note(`${id}: no card, ${JSON.stringify(facts.results)}`);
    await checkLimits(id);
    return undefined;
  }
  const places = await client.readReplacementPlaces({ ...call, request: { schema_id: "storyos.query.replacement-places.request.v1",
    source: { kind: "suggestion", tool_call_id: card.tool_call_id } } });
  save(`places-${id}.json`, places);
  const shown: Shown[] = places.chapters.flatMap((chapter: any) => chapter.blocks.flatMap((block: any) => block.places.map((place: any) => {
    const index = chapterIds.indexOf(chapter.chapter_id);
    const pair = places.pairs[place.pair];
    return { chapter: index, paragraph: blocks[index]!.indexOf(block.manuscript_block_id), start: place.start, text: pair.text, replacement: pair.replacement,
      side: place.side, ...place.reason?.kind === "assistant" ? { reason: place.reason.text } : {} };
  })));
  const scored = score(fixture, pairs, shown);
  record.push({ ...facts, summary: card.summary, card: places.pairs.map((pair: any, index: number) => [pair.text, pair.replacement, card.counts[index]]), ...scored });
  save("record.json", record);
  note(`${id}: ${milliseconds} ms, ${JSON.stringify(usage)}, right ${scored.right_changes}, WRONG ${scored.wrong_changes.length}, not sure ${scored.not_sure.length}, stayed by mistake ${scored.stayed_by_mistake.length}`);
  await checkLimits(id);
  return { id, runId, conversationId, toolCallId: card.tool_call_id, shown };
}

/** The Web Client with the card of one request: the drawer, 替换, and 撤销. It sends no model request. */
async function webCase(card: Card): Promise<void> {
  // The press leaves a paragraph with an open suggestion, and its Receipt names each one.
  const expected = (kept: string[]) => TEXTS.map((paragraphs, chapter) => paragraphs.map((text, paragraph) => kept.includes(blocks[chapter]![paragraph]!) ? text : card.shown
    .filter((place) => place.side === "change" && place.chapter === chapter && place.paragraph === paragraph).toSorted((a, b) => b.start - a.start)
    .reduce((now, place) => now.slice(0, place.start) + place.replacement + now.slice(place.start + place.text.length), text)));
  const requests = async () => Number(await sql("SELECT count(*) FROM storyos.model_attempts"));
  const before = await requests();
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const seen: Record<string, unknown> = { request: card.id };
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 860 } });
    await context.addCookies([{ name: "storyos_session", value: "session-a", url: `${baseUrl}/`, httpOnly: true, sameSite: "Strict" }]);
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    const until = async (name: string, wanted: string[][]) => {
      for (let tries = 0; tries < 100; tries += 1) {
        if (JSON.stringify(await texts()) === JSON.stringify(wanted)) { seen[name] = true; return; }
        await sleep(200);
      }
      seen[name] = false;
    };
    await page.goto(`${baseUrl}/projects/${projectId}?conversation=${card.conversationId}`);
    const shown = page.locator(`[data-replacement-card="${card.toolCallId}"]`);
    await shown.locator("[data-replacement-press]:not([disabled])").waitFor();
    seen.card = await shown.innerText();
    await page.screenshot({ path: join(outDir, "web-1-card-1440.png") });
    await shown.locator("[data-replacement-each]").click();
    const drawer = page.locator('[data-manuscript-drawer="assistant"]');
    await drawer.waitFor();
    seen.drawer = await drawer.innerText();
    await page.screenshot({ path: join(outDir, "web-2-drawer-1440.png") });
    await page.keyboard.press("Escape");
    await shown.locator("[data-replacement-press]").click();
    await shown.locator("[data-replacement-undo]").waitFor();
    seen.line = await shown.locator("p").innerText();
    const receipt = () => rows<{ kept: string[]; count: string }>(`SELECT result_payload -> 'kept_block_ids' AS kept, result_payload ->> 'replaced_count' AS count
      FROM storyos.domain_receipts WHERE command_kind = 'replaceAllMatches' AND result_payload ->> 'tool_call_id' = '${card.toolCallId}'`);
    let made = await receipt();
    for (let tries = 0; made.length === 0 && tries < 100; tries += 1) { await sleep(200); made = await receipt(); }
    if (made.length === 0) throw new Error("the press has no Receipt");
    const { kept, count } = made[0]!;
    seen.receipt = { replaced_count: count, kept: kept.map((id) => blocks.flatMap((ids, chapter) => ids.includes(id) ? [TEXTS[chapter]![ids.indexOf(id)]] : [])).flat() };
    await until("each Chapter has only the changes of the card, without the kept paragraphs", expected(kept));
    save("web-texts-after-replace.json", { expected: expected(kept), manuscript: await texts() });
    await page.screenshot({ path: join(outDir, "web-3-replaced-1440.png") });
    await shown.locator("[data-replacement-undo]").click();
    await until("each Chapter has its text back after 撤销", TEXTS);
    save("web-texts-after-undo.json", { expected: TEXTS, manuscript: await texts() });
    seen.page_errors = errors;
  } finally {
    await browser.close();
    seen.model_requests_of_the_web_case = await requests() - before;
    save("web-case.json", seen);
    note(`web case: ${JSON.stringify({ ...seen, card: undefined, drawer: undefined })}`);
  }
}

/** A web result without its text: the digest, the size, and the sources. The evidence does not copy a page of the web. */
const reduced = (text: string) => ({ reduced_research_result: { digest: `sha256:${createHash("sha256").update(text).digest("hex")}`, characters: text.length,
  sources: [...new Set(text.match(/https?:\/\/[^\s"'<>)\]\\]+/gu) ?? [])] } });
const withoutPages = (value: unknown, web: Set<string>): unknown => Array.isArray(value) ? value.map((each) => withoutPages(each, web))
  : value === null || typeof value !== "object" ? value
  : Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, key === "output" && web.has((value as { call_id?: string }).call_id ?? "")
    ? reduced(typeof inner === "string" ? inner : JSON.stringify(inner)) : withoutPages(inner, web)]));

/** The store evidence: the wire payloads, the Model Attempts, the ToolCalls, the Runs, and the log of the guard. */
async function evidence(): Promise<void> {
  const attempts = await rows<{ model_attempt_id: string; run_id: string }>("SELECT model_attempt_id, run_id::text FROM storyos.model_attempts ORDER BY model_attempt_id");
  const web = new Set((await rows<{ id: string }>("SELECT call_id AS id FROM storyos.tool_calls WHERE function_name IN ('web_search', 'web_fetch')")).map(({ id }) => id));
  const counts = new Map<string, number>();
  const index: unknown[] = [];
  for (const attempt of attempts) {
    const label = runLabels.get(attempt.run_id) ?? attempt.run_id;
    const count = (counts.get(label) ?? 0) + 1;
    counts.set(label, count);
    const file = `wire/${label}-M${count}.json`;
    const text = await sql(`SELECT payload #>> '{wire,serialized_payload}' FROM storyos.model_attempts WHERE model_attempt_id = '${attempt.model_attempt_id}'::uuid;`);
    save(file, text.trim() === "" ? null : withoutPages(JSON.parse(text), web));
    index.push({ ...attempt, file });
  }
  save("wire-index.json", index);
  save("model-attempts.json", await rows(`SELECT a.model_attempt_id, a.run_id, r.model_registration_revision, a.decision_position, a.attempt_role, a.dispatch_state,
    a.payload #>> '{execution_profile,mapping_revision}' AS mapping_revision, a.payload #>> '{response_reference}' AS response_reference,
    a.payload -> 'usage' AS usage, a.payload -> 'decision' AS decision, a.payload -> 'items' AS items, a.payload -> 'proposed_replacement' AS proposed_replacement
    FROM storyos.model_attempts AS a JOIN storyos.agent_runs AS r USING (owner_user_id, project_id, run_id) ORDER BY a.model_attempt_id`));
  save("tool-calls.json", (await rows<any>("SELECT tool_call_id, run_id, decision_position, call_position, function_name, state, refusal, arguments, work_note, result_text FROM storyos.tool_calls ORDER BY run_id, decision_position, call_position"))
    .map((each) => each.result_text !== null && ["web_search", "web_fetch"].includes(each.function_name) ? { ...each, result_text: reduced(each.result_text) } : each));
  save("runs.json", await rows("SELECT * FROM storyos.agent_runs ORDER BY run_id"));
  save("receipts.json", await rows("SELECT receipt_id, command_kind, result_kind, result_payload, created_at FROM storyos.domain_receipts WHERE result_payload ? 'tool_call_id' ORDER BY created_at"));
  save("guard-log.json", await rows("SELECT at, kind, ref, role, position, run FROM live_guard.log ORDER BY at"));
  note("evidence written");
}

let failure: unknown;
try {
  await writeManuscript();
  await checkLimits("the setup");
  const cards: Card[] = [];
  for (const each of fixture.requests) {
    const card = await request(each);
    if (card !== undefined) cards.push(card);
  }
  const web = cards.find(({ id }) => id === "short_name_that_is_a_thing") ?? cards[0];
  if (web === undefined) note("web case: no card, so no web case");
  else await webCase(web).catch((error) => { failure = error; note(`FAULT of the web case: ${error instanceof Error ? error.message : String(error)}`); });
} catch (error) {
  failure = error;
  note(`${error instanceof Stop ? "STOP" : "FAULT"}: ${error instanceof Error ? error.message : String(error)}`);
}
process.kill(Number(workerPid), "SIGTERM");
await evidence();
if (failure !== undefined) process.exitCode = 1;
