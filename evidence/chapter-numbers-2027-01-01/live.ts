// The live run of #2767: the model finds a Chapter by its shown number and names a Chapter with no number by its title.
// One new Project: a 楔子 before the seven Chapters of the tracked fixture, written through the public commands. Then one
// Run for each request, each in a new Conversation. The dump comes last, and also after a stop.
// With STORYOS_LIVE_REHEARSAL=1 (the fake destination) each message is a script line of the fake model.
//
// STORYOS_LIVE_ROOT=<checkout> node live.ts <Server URL> <Worker PID> <output directory>
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Fixture = { chapters: { title: string; paragraphs: string[] }[] };
/** The paragraph of the fixture without its marks 〔换〕, 〔不换〕, and 〔拿不准〕. */
const plain = (paragraph: string) => paragraph.replace(/〔(?:换|不换|拿不准)〕/gu, "");
const PROLOGUE = { title: "楔子", paragraphs: ["四十年前的一个冬夜，一条运瓷器的木船在青枫渡外翻了。", "捞上来的只有一盏青铜灯。灯座底下刻着一个“渡”字，没有人认得是谁刻的。"] };
/** The requests of the plan, with the script line of the rehearsal. */
const REQUESTS = [
  { id: "chapter_two", message: "第2章里发生了什么？用两三句话告诉我。", script: "SCRIPT:read_chapter 2" },
  { id: "prologue", message: "楔子里写了什么？它和第2章有没有关系？", script: "SCRIPT:read_chapter -1,2" },
  { id: "all_places", message: "那盏青铜灯在哪几章里出现过？把每一章都列出来，每章说一句。", script: "SCRIPT:read_chapter -1,1,2,3,4,5,6,7" },
];

const root = process.env.STORYOS_LIVE_ROOT ?? "";
assert.ok(root, "STORYOS_LIVE_ROOT is necessary");
const rehearsal = process.env.STORYOS_LIVE_REHEARSAL === "1";
const client = await import(`${root}/generated/typescript/storyos-public-release-1/client.mjs`);
const { USER_A, authorEditRequest, runRequest } = await import(`${root}/apps/web/test/support/acceptance.ts`);
const { TestServer, createStory, setCurrentChapterInput } = await import(`${root}/apps/web/test/support/http-harness.ts`);
const { queryStoryOSPostgres } = await import(`${root}/apps/web/test/support/node-integration.ts`);
const fixture = JSON.parse(readFileSync(join(root, "crates/storyos-core/src/replacement_manuscript.json"), "utf8")) as Fixture;
fixture.chapters.unshift(PROLOGUE);

const [baseUrl = "", workerPid = "", outDir = ""] = process.argv.slice(2);
assert.ok(baseUrl && workerPid && outDir, "usage: live.ts <Server URL> <Worker PID> <output directory>");
/** The most reported input tokens of one model request. */
const inputLimit = (_label: string) => 60_000;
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
  if ((usage!.request_max ?? 0) > inputLimit(label) || usage!.other_runs > 0) throw new Stop(`a limit of the plan after ${label}`);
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
  save("project.json", { projectId, chapterIds });
}

const INTERNAL = /[a-z]+_[a-z_]+|[0-9a-f]{8}-[0-9a-f]{4}|\b(?:finish|null|note|Skill|Tool|Block|Run)\b/u;
const responseRows: Record<string, unknown>[] = [];
type Item = { role: string; text: string | null; name: string | null; escaped_fields?: string[] };
/** A Markdown mark in a text: bold, a back quote, a heading, or a list item. A Work Note shows these marks as they are. */
const MARKDOWN = /\*\*|`|^\s*(?:#{1,6}|[-*+]|\d+[.)])\s/mu;
/** The text of one item as the product reads it: the record keeps a text with U+0000 in an escaped form, and a note has U+FFFD there. */
const itemText = ({ text, escaped_fields: escaped }: Item) => escaped?.includes("text") === true
  ? (text ?? "").replace(/\\(\\|u0000)/gu, (_, each: string) => each === "\\" ? "\\" : "\u{fffd}") : text ?? "";
/**
 * Each response of one Run: its message texts, their place, its calls, and the stored Work Note. `mark` of a text is a
 * judgment, so a person writes it: start, news, or only says the call; for a text with no call: answer or text of progress.
 */
async function recordResponses(id: string, runId: string): Promise<void> {
  const calls = await rows<{ model_attempt_id: string; name: string; state: string; refusal: string | null; note: string | null }>(`SELECT model_attempt_id,
      function_name AS name, state, refusal, work_note AS note FROM storyos.tool_calls WHERE run_id = '${runId}'::uuid ORDER BY decision_position, call_position`);
  const attempts = await rows<{ model_attempt_id: string; response: number; role: string; items: Item[] | null }>(`SELECT model_attempt_id, decision_position::int AS response,
      attempt_role AS role, payload -> 'items' AS items FROM storyos.model_attempts WHERE run_id = '${runId}'::uuid ORDER BY decision_position, model_attempt_id`);
  for (const attempt of attempts) {
    const items = attempt.items ?? [];
    // As `message_text` of finish_rule.rs: each text that is not empty, with a blank line between two. White space alone is no text.
    const all = items.flatMap((item, at) => item.role === "assistant" && itemText(item) !== "" ? [{ at, text: itemText(item) }] : []);
    const texts = all.some(({ text: words }) => words.trim() !== "") ? all : [];
    const firstCall = items.findIndex(({ role }) => role === "tool");
    const own = calls.filter((each) => each.model_attempt_id === attempt.model_attempt_id);
    const text = texts.map((each) => each.text).join("\n\n");
    // A `finish` call that counted is settled, and it ended the Run.
    const finish = own.find(({ name }) => name === "finish");
    const place = texts.length === 0 ? "none" : firstCall < 0 ? "alone" : finish?.state === "settled" ? "beside finish"
      : texts.every(({ at }) => at < firstCall) ? "before the calls" : "after a call";
    const stored = own.flatMap(({ note: words }) => words === null ? [] : [words]);
    responseRows.push({ id, run_id: runId, response: attempt.response, role: attempt.role, place, messages: texts.length, characters: text.length, text,
      stored_notes: stored, stored_is_the_text: own.length === 0 || text === "" ? stored.length === 0 : stored.length === 1 && stored[0] === text,
      ends_the_run: finish?.state === "settled" || firstCall < 0 && texts.length > 0, finish_refusal: finish?.refusal ?? null,
      finish_is_not_the_only_call: own.length > 1 && own.some(({ name }) => name === "finish"),
      internal_name: INTERNAL.test(text), calls: own.map(({ name, state, refusal }) => [name, state, refusal]), mark: text === "" ? null : "to judge" });
    note(`${id} response ${attempt.response} ${attempt.role}: ${place}, ${text.length} characters, ${JSON.stringify(own.map(({ name }) => name))} ${JSON.stringify(text)}`);
  }
  save("responses.json", responseRows);
  const of = (test: (each: Record<string, unknown>) => boolean) => responseRows.filter(test).map(({ id: request, response, text, calls: made }) => ({ request, response, text, calls: made }));
  save("counts.json", { responses: responseRows.length, texts_beside_finish: of(({ place }) => place === "beside finish"),
    finish_is_not_the_only_call: of((each) => each.finish_is_not_the_only_call === true),
    a_call_and_no_text: of(({ place, calls: made }) => place === "none" && (made as string[][]).some(([name]) => name !== "finish")), a_text_with_no_call: of(({ place }) => place === "alone"),
    texts_with_a_markdown_mark: of(({ text }) => MARKDOWN.test(String(text))) });
}

const conversations = new Map<string, { conversation: string; answer: string }>();
/** The time of each model request of a Run, in order, from the log of the guard. */
const requestTimes = (runId: string) => rows<{ position: number; role: string; milliseconds: number | null }>(`SELECT s.position::int AS position, s.role,
    round(extract(epoch FROM e.at - s.at) * 1000)::int AS milliseconds FROM live_guard.log AS s
    LEFT JOIN live_guard.log AS e ON e.kind = 'model_end' AND e.ref = s.ref WHERE s.kind = 'model' AND s.run = '${runId}'::uuid ORDER BY s.at`);
/** How a Run with an earlier turn has the answer of that turn: the reference, and the count of the answer in the request. */
async function earlierAnswer(runId: string, answer: string) {
  const payloads = await rows<{ wire: string }>(`SELECT payload #>> '{wire,serialized_payload}' AS wire FROM storyos.model_attempts
    WHERE run_id = '${runId}'::uuid ORDER BY decision_position, model_attempt_id`);
  const quoted = JSON.stringify(answer).slice(1, -1);
  return payloads.map(({ wire }) => ({ previous_response: JSON.parse(wire).previous_response_id !== undefined, answer_count: wire.split(quoted).length - 1 }));
}

/** Sends one message in a new Conversation, or in the Conversation of `after`, and waits for the end of its Run. */
async function sends(id: string, message: string, text: string, after?: string) {
  const before = after === undefined ? undefined : conversations.get(after);
  let sentAt = 0;
  const { response, body } = await logged(`createAgentRun ${id}`, () => {
    sentAt = Date.now();
    return story.send("createAgentRun", { request: runRequest(chapterIds[0]!, story.key(), text,
      before === undefined ? { kind: "new" } : { kind: "existing", conversation_id: before.conversation }) });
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
  await recordResponses(id, runId);
  const answer = facts.answer.join("\n\n");
  conversations.set(id, { conversation: conversationId, answer });
  const last = responseRows.filter((each) => each.run_id === runId && each.role !== "retrieval").at(-1);
  const notes = ((run.timeline ?? []) as any[]).filter(({ kind }) => kind === "work_note").map(({ text: words }) => words as string);
  const times = await requestTimes(runId);
  const own = responseRows.filter((each) => each.run_id === runId);
  record.push({ ...facts, end: last?.place === "alone" ? "a text with no call" : last?.place === "beside finish" ? "a text beside finish" : "finish with no text",
    // A person judges the last text (answer, or text of progress), and if a note is also a complete answer.
    last_text: last?.text === "" ? null : "to judge", answer_is_the_last_text: answer === (last?.text ?? ""),
    notes, chapters_read: calls.length === 0 ? [] : await rows(`SELECT arguments, state FROM storyos.tool_calls WHERE run_id = '${runId}'::uuid AND function_name = 'read_chapter' ORDER BY decision_position, call_position`),
    // A number below 0 is only for the functions, so no text for the author has one.
    texts_with_a_number_below_0: [...notes, answer].filter((words) => /[-−–]\s?[1-9]|负[一1]/u.test(words)),
    names_the_prologue: [...notes, answer].some((words) => words.includes("楔子")),
    answer_is_also_a_note: answer !== "" && notes.some((words) => words.includes(answer) || answer.includes(words)),
    used_memory: results.filter(({ kind }) => kind === "memory_use"), request_times: times,
    finish_with_no_text: own.filter(({ place, calls: made }) => place === "none" && (made as string[][]).some(([name]) => name === "finish"))
      .map(({ response, finish_refusal: refusal }) => ({ response, refusal, next_request_milliseconds: refusal === null ? null : times.find(({ position }) => position === Number(response) + 1)?.milliseconds ?? null })),
    earlier_answer: before === undefined ? undefined : await earlierAnswer(runId, before.answer) });
  save("record.json", record);
  note(`${id}: ${milliseconds} ms, ${JSON.stringify(usage)}, ${JSON.stringify(facts.results)}`);
  await checkLimits(id);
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
  save("guard-log.json", await rows("SELECT at, kind, ref, role, position, run FROM live_guard.log ORDER BY at"));
  note("evidence written");
}

let failure: unknown;
try {
  await writeManuscript();
  await checkLimits("the setup");
  for (const { id, message, script } of REQUESTS) {
    await sends(id, message, rehearsal ? script : message);
  }
} catch (error) {
  failure = error;
  note(`${error instanceof Stop ? "STOP" : "FAULT"}: ${error instanceof Error ? error.message : String(error)}`);
}
process.kill(Number(workerPid), "SIGTERM");
await evidence();
if (failure !== undefined) process.exitCode = 1;
