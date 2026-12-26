// Compare one release package on disposable data. Run through scripts/dev-postgres.sh with.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect, createServer } from "node:net";
import { loadavg } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import { BINDING, admitRun, challenged, id, inspectRun, prepare } from "../apps/web/test/support/acceptance.ts";
import { createEmptyProject, sessionFetch, queryStoryOSPostgres as sql, startStoryOSServer, stopStoryOSServer, withChallengeBudget }
  from "../apps/web/test/support/node-integration.ts";
import { createChapter, digestCreateChapter, createVolume, digestCreateVolume, getChapter }
  from "../generated/typescript/storyos-public-release-1/client.mjs";

const { chromium } = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const release = join(process.cwd(), "target/release-package");
const { source_commit, source_tree } = JSON.parse(readFileSync(join(release, "web/manifest.json")));
const source = process.argv[3] ?? "HEAD";
assert.match(source, /^(HEAD|[0-9a-f]{40})$/);
execFileSync("git", ["diff", "--exit-code", "--quiet", source, "--", "apps", "generated", "crates", "scripts/dev-postgres.sh",
  "scripts/lib/controlled-postgres.sh", "pnpm-lock.yaml"]);
assert.deepEqual(execFileSync("git", ["rev-parse", source, source + "^{tree}"], { encoding: "utf8" }).trim().split("\n"),
  [source_commit, source_tree], "Build the release package of this commit.");
assert.match(process.env.STORYOS_TEST_POSTGRES_CONTAINER, /^storyos-check-[a-f0-9]+-\d+$/);
const database = new URL(process.env.STORYOS_TEST_DATABASE_URL);
assert.equal(database.hostname, "127.0.0.1");
const profile = process.argv[2];
assert.ok(["manual", "daily", "novel", "path", "retained"].includes(profile));
const mode = process.argv[4];
const statistics = ["statistics", "statistics-stalled", "statistics-normal"].includes(mode);
if (statistics) assert.ok(["daily", "novel"].includes(profile));
else if (mode) assert.ok(profile === "daily" && ["control", "background"].includes(mode));
const trial = mode && !statistics ? await import("./measure-writing-background.mjs") : undefined;
const result = { source_commit, source_tree, profile, start: new Date().toISOString() };

function host() {
  const commands = execFileSync("ps", ["-A", "-o", "comm="], { encoding: "utf8" }).split("\n");
  return { load: loadavg()[0], compilers: commands.filter((name) => /(^|\/)(rustc|clippy-driver)$/.test(name)).length };
}

const root = mkdtempSync(join(process.cwd(), "target/writing-"));
const hold = join(root, "stream");
const now = () => Math.round(performance.now());
const editor = '[data-manuscript-editor][contenteditable="true"]';
const saved = '[data-save-state="saved"][data-unsettled-intent-count="0"][data-arrival-no-open-suggestion=""]';

// As in the store recording proxy, count bytes before delivery. Keep only counts for both processes.
const traffic = { toDatabase: 0, fromDatabase: 0, toPage: 0, statistics: 0 };
const pending = new Set();

async function settleStatistics(page, texts) {
  const count = texts.reduce((sum, text) => sum + text.length, 0);
  await page.locator(`[data-statistics-lag="0"][data-statistics-manuscript-characters="${count}"]`
    + `[data-statistics-chapter-characters="${texts[0].length}"]`).waitFor({ state: "attached" });
  const start = now();
  while (pending.size > 0) {
    assert.ok(now() - start < 15000, "The statistics reads did not finish.");
    await wait(20);
  }
}

const proxy = createServer((client) => {
  const backend = connect(Number(database.port), database.hostname);
  const close = () => { backend.destroy(); client.destroy(); };
  client.on("error", close).on("close", close);
  backend.on("error", close).on("close", close);
  client.on("data", (chunk) => { traffic.toDatabase += chunk.length; }).pipe(backend);
  backend.on("data", (chunk) => { traffic.fromDatabase += chunk.length; }).pipe(client);
});

async function counters() {
  return JSON.parse(await sql(`
    SELECT json_build_object('relationBytes', sum(pg_total_relation_size(relid)),
      'inserted', sum(n_tup_ins), 'updated', sum(n_tup_upd), 'deleted', sum(n_tup_del))
      FROM pg_stat_user_tables WHERE schemaname = 'storyos'`));
}

function difference(end, start) {
  return Object.fromEntries(Object.keys(end).map((key) => [key, end[key] - start[key]]));
}

const run = promisify(execFile);
async function resources() {
  const { stdout } = await run("ps", ["-p", [server.server.pid, worker.pid].join(","), "-o", "pid=,rss=,time="]);
  const usage = {};
  for (const line of stdout.trim().split("\n")) {
    const [pid, rss, cpu] = line.trim().split(/\s+/);
    const elapsed = /^(\d+):([0-5]\d)\.(\d{2})$/.exec(cpu);
    assert.ok(elapsed, "The measurement needs macOS ps time in minutes:seconds.hundredths.");
    const cpuMs = Number(elapsed[1]) * 60000 + Number(elapsed[2]) * 1000 + Number(elapsed[3]) * 10;
    const name = Number(pid) === worker.pid ? "worker" : "server";
    usage[name] = { rssKiB: Number(rss), cpuMs };
  }
  assert.ok(usage.server && usage.worker, "An application process stopped during measurement.");
  return usage;
}

async function measure(action) {
  const before = await resources();
  const peak = { server: before.server.rssKiB, worker: before.worker.rssKiB };
  const start = now();
  const previous = { ...traffic };
  let done = false, samples = 0;
  const sample = async () => {
    do {
      const current = await resources();
      for (const name of ["server", "worker"]) peak[name] = Math.max(peak[name], current[name].rssKiB);
      ++samples;
      if (!done) await wait(80);
    } while (!done);
  };
  const sampling = sample();
  try {
    const times = await Promise.race([action(), sampling]);
    const elapsed = now() - start;
    const bytes = difference(traffic, previous);
    const after = await resources();
    for (const name of ["server", "worker"]) peak[name] = Math.max(peak[name], after[name].rssKiB);
    return { ...times, elapsed, ...bytes, samples, peakKiB: peak,
      serverCpuMs: after.server.cpuMs - before.server.cpuMs, workerCpuMs: after.worker.cpuMs - before.worker.cpuMs };
  } finally {
    done = true;
    await sampling;
  }
}

async function startProject(baseUrl) {
  if (profile !== "manual") return prepare(baseUrl, id("2427000"), "Writing", "24271");
  const fetchImpl = sessionFetch(baseUrl, "session-a");
  const projectId = await createEmptyProject({ baseUrl, fetchImpl, createKey: id("2427000"),
    title: "Writing", correlationId: id("242710") });
  const request = { command_schema: "storyos.command.create-volume.request.v1",
    create_volume_input: { title: "Volume A", expected_tree_revision: "1", ...BINDING, correlation_id: id("242713") } };
  const key = id("242714");
  const response = await challenged(baseUrl, fetchImpl, projectId, "POST", "/api/v1/projects/{project_id}/volumes",
    request.command_schema, await digestCreateVolume(request), key, (antiForgery) =>
      createVolume({ baseUrl, projectId, fetchImpl, idempotencyKey: key, antiForgery, request }));
  assert.equal(response.effect.kind, "authoritative_applied");
  return { projectId, fetchImpl, volumeId: response.effect.volume_id };
}

async function scenario(page, baseUrl) {
  const project = await startProject(baseUrl);
  const { projectId, fetchImpl, volumeId } = project;
  const address = baseUrl + "/projects/" + projectId;
  const chapterIds = project.chapterId ? [project.chapterId] : [];
  const titles = Array.from({ length: profile === "novel" ? 14 : 2 }, (_, i) => "Chapter " + String.fromCharCode(65 + i));
  const texts = titles.map((_, i) => String.fromCharCode(65 + i) + "雨落在船头。".repeat(i >= 2 ? 11111 : 555));
  result.manuscriptBytes = Buffer.byteLength(texts.join(""));
  for (let i = chapterIds.length; i < titles.length; ++i) {
    const request = { command_schema: "storyos.command.create-chapter.request.v1",
      create_chapter_input: { title: titles[i], expected_tree_revision: String(i + 2), ...BINDING,
        correlation_id: id(`24272${i}`) } };
    const key = id(`24273${i}`);
    const response = await challenged(baseUrl, fetchImpl, projectId, "POST",
      "/api/v1/projects/{project_id}/volumes/{volume_id}/chapters", request.command_schema,
      await digestCreateChapter(request), key, (antiForgery) =>
        createChapter({ baseUrl, projectId, fetchImpl, volumeId, idempotencyKey: key, antiForgery, request }));
    assert.equal(response.effect.kind, "authoritative_applied");
    chapterIds.push(response.effect.chapter_id);
  }

  const chapterId = chapterIds[0];
  const current = (i) => `button[data-chapter-id="${chapterIds[i]}"]`;
  const ready = async (i, text) => {
    await page.waitForFunction(({ editor, saved, button, text }) =>
      document.querySelector(button)?.getAttribute("aria-current") === "true"
      && document.querySelector(saved) && document.querySelector(editor)?.textContent === text,
    { editor, saved, button: current(i), text });
  };
  const end = () => page.locator(editor).evaluate((element) => {
    element.focus();
    document.getSelection().selectAllChildren(element);
    document.getSelection().collapseToEnd();
  });
  const revision = () => page.locator(saved).getAttribute("data-authoritative-revision-id");
  const installed = async (before) => page.waitForFunction(({ saved, before }) => {
    const next = document.querySelector(saved)?.getAttribute("data-authoritative-revision-id");
    return next && next !== before;
  }, { saved, before });
  const stored = async () => (await getChapter({ baseUrl, projectId, chapterId, fetchImpl })).chapter.current_revision;

  await page.goto(address);
  await page.locator(editor).waitFor();
  for (let i = titles.length - 1; i >= 0; --i) {
    await withChallengeBudget(projectId, () => page.locator(current(i)).click());
    await ready(i, "");
    const before = await revision();
    await end();
    await page.keyboard.insertText(texts[i]);
    await installed(before);
    await ready(i, texts[i]);
  }
  result.hostBefore = host();
  const originalRuns = profile === "manual" ? 0 : profile === "retained" ? 16 : 4;
  const path = profile === "manual" ? 0 : profile === "path" ? 4 : 1;
  const readUntil = async (runId, condition) => {
    const start = now();
    while (now() - start < 15000) {
      const current = await inspectRun(baseUrl, project, runId);
      if (condition(current)) return current;
      await wait(40);
    }
    throw new Error("The Run did not reach the requested step.");
  };
  let conversation;
  for (let i = 0; i < originalRuns; ++i) {
    const turn = await admitRun(baseUrl, project, id(`24274${i}`), "Comment on the rain.",
      i > originalRuns - path ? conversation : { kind: "new" });
    const settled = await readUntil(turn.effect.run_id, (current) => !["queued", "claimed"].includes(current.status));
    assert.equal(settled.status, "completed");
    conversation = { kind: "existing", conversation_id: turn.conversation_id, after_run_id: turn.effect.run_id };
  }
  if (conversation) {
    await page.goto(address + "?conversation=" + conversation.conversation_id);
    await ready(0, texts[0]);
    await page.locator(`[data-assistant-run-id="${conversation.after_run_id}"][data-assistant-dispatch="completed"]`).waitFor();
    await page.waitForFunction((count) =>
      document.querySelectorAll("[data-assistant-history-run], [data-assistant-current-run]").length === count, path);
  }
  result.originalRuns = originalRuns;
  result.path = path;
  await settleStatistics(page, texts);
  result.seedRelationBytes = (await counters()).relationBytes - baseline.relationBytes;

  if (statistics) {
    const { compareStatistics } = await import("./measure-statistics.mjs");
    result.statisticsTrial = await withChallengeBudget(projectId, () => compareStatistics({
      mode, page, project, server, texts, measure, settle: settleStatistics, now, editor, ready, revision, installed, end, traffic,
    }));
    return;
  }

  const startTraffic = { ...traffic };
  const writing = async (burst = async () => {}) => {
    const before = await revision();
    await end();
    const write = async () => {
      const start = now();
      observation?.begin(start);
      await page.keyboard.insertText("风。");
      await page.waitForFunction((selector) => document.querySelector(selector)?.textContent.endsWith("风。"), editor);
      const input = now() - start;
      await installed(before);
      return { input, save: now() - start, intervals: observation?.end() };
    };
    const submitted = page.waitForRequest((r) => r.url().endsWith("/manuscript/author-edits"));
    const [{ input, save, intervals }] = await Promise.all([write(), burst(), submitted.then(() => burst())]);
    assert.ok((await stored()).body === texts[0] + "风。");
    const after = await revision();
    const reverse = async () => {
      const start = now();
      await page.keyboard.press("ControlOrMeta+z");
      await installed(after);
      await ready(0, texts[0]);
      return now() - start;
    };
    const [undo] = await Promise.all([reverse(), burst()]);
    const switchChapter = async () => {
      const start = now();
      await page.locator(current(1)).click();
      await ready(1, texts[1]);
      return now() - start;
    };
    const [change] = await Promise.all([switchChapter(), burst()]);
    await page.locator(current(0)).click();
    await ready(0, texts[0]);
    assert.ok((await stored()).body === texts[0]);
    return { input, save, intervals, undo, change };
  };
  await withChallengeBudget(projectId, async () => { result.quiet = await measure(writing); });
  if (conversation) {
    await withChallengeBudget(projectId, async () => {
      writeFileSync(hold, "");
      result.busy = await measure(async () => {
        // Cancel before the Tool executes. The synthetic Block IDs are only for the response of the fake.
        const targets = Array.from({ length: 100 }, (_, i) => id(`24275${i}`));
        const message = "SCRIPT:propose_block " + targets.join(" ");
        await page.locator('textarea[name="assistant-message"]').fill(message);
        const response = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/agent-runs"));
        await page.locator(".composer .send-button").click();
        const received = await response;
        assert.equal(received.status(), 202);
        const run = await received.json();
        assert.equal(run.conversation_id, conversation.conversation_id);
        const runId = run.effect.run_id;
        const active = await readUntil(runId, (r) => r.status === "claimed" && r.items.length > 0);
        const responseBytes = Buffer.byteLength(active.items[0].arguments);
        assert.deepEqual(JSON.parse(active.items[0].arguments).changes.map((change) => change.block_id), targets);
        const burst = (allowed = ["claimed"]) => Promise.all(Array.from({ length: 12 }, async () => {
          const r = await inspectRun(baseUrl, project, runId);
          assert.ok(allowed.includes(r.status));
        }));
        const times = await writing(burst);
        const cancel = async () => {
          const start = now();
          await page.locator("[data-cancel-agent-run]").click();
          await page.locator(`[data-assistant-run-id="${runId}"][data-assistant-dispatch="cancelled"]`).waitFor();
          return now() - start;
        };
        const [stop] = await Promise.all([cancel(), burst(["claimed", "cancelled"])]);
        rmSync(hold);
        const final = await readUntil(runId, (r) => r.status === "cancelled");
        assert.equal(final.decision.kind, "absent");
        return { ...times, stop, responseBytes };
      });
    });
    const released = now();
    while (await sql(`SELECT count(*) FROM storyos.agent_runs WHERE project_id = '${projectId}' AND wakeup_pending`) !== "0") {
      assert.ok(now() - released < 15000, "The Worker did not settle the cancelled Run.");
      await wait(50);
    }
    await withChallengeBudget(projectId, async () => { result.recovered = await measure(writing); });
  }

  await settleStatistics(page, texts);
  result.writing = difference(traffic, startTraffic);

  // The Local Edit Journal has the record before the client sends this save.
  const previous = await revision();
  const route = "**/manuscript/author-edits";
  const intercepted = Promise.withResolvers();
  await page.route(route, (save) => intercepted.resolve(save), { times: 1 });
  await end();
  await page.keyboard.insertText("灯。");
  const expiry = setTimeout(() => intercepted.reject(new Error("No save to interrupt.")), 15000);
  const held = await intercepted.promise;
  clearTimeout(expiry);
  assert.equal(held.request().postDataJSON().command_schema, "storyos.command.apply-author-edit.request.v2");
  assert.ok((await stored()).body === texts[0]);
  // The page sends a save with no answer again at once, so the save stays held until the reload starts.
  const reload = now();
  const loading = page.reload();
  await held.abort().catch(() => {});
  await loading;
  texts[0] += "灯。";
  await installed(previous);
  await ready(0, texts[0]);
  result.recover = now() - reload;
  await settleStatistics(page, texts);
  const recovered = await stored();
  assert.ok(recovered.body === texts[0]);
  await page.reload();
  await ready(0, texts[0]);
  assert.equal((await stored()).revision_id, recovered.revision_id);

  await page.locator("[data-export-entry]").click();
  const downloaded = page.waitForEvent("download");
  const start = now();
  await page.locator("[data-export-start]").click();
  const file = await downloaded;
  const bytes = readFileSync(await file.path());
  result.export = now() - start;
  const expected = "# Volume A" + titles.map((title, i) => "\n\n## " + title + "\n\n　　" + texts[i]).join("") + "\n";
  assert.ok(bytes.equals(Buffer.from(expected)), "The readable export differs from the manuscript.");
  result.exportBytes = bytes.length;
  if (control) {
    assert.equal(await sql(`SELECT count(*) FROM storyos.human_readable_manuscript_export_operations
      WHERE project_id = '${projectId}' AND settled_result = 'ready' AND claim_generation = 1`), "1");
  }
  await settleStatistics(page, texts);
  if (profile !== "manual") {
    assert.equal(await sql(`SELECT count(*) FROM storyos.agent_runs
      WHERE project_id = '${projectId}' AND status = 'cancelled'`), "1");
  } else {
    assert.equal(await sql(`SELECT count(*) FROM storyos.model_attempts WHERE project_id = '${projectId}'`), "0");
  }
}

const baseline = await counters();
let server, worker, browser, control, observation;
try {
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const runtime = new URL(database);
  runtime.port = proxy.address().port;
  const databaseUrl = runtime.toString();
  server = await startStoryOSServer({ repositoryRoot: process.cwd(), serverBinary: join(release, "storyos-server"),
    databaseUrl, modelDestination: profile === "manual" ? null : "host_fake",
    extraEnv: { STORYOS_DATABASE_MAX_CONNECTIONS: "8", ...trial?.embedding } });
  control = await trial?.setup(server.baseUrl, mode);
  const startWorker = () => {
    worker = spawn(join(release, "storyos-worker"), [], { env: {
      STORYOS_DATABASE_URL: databaseUrl, ...(profile === "manual" ? {} : { STORYOS_MODEL_DESTINATION: "host_fake" }),
      STORYOS_DATABASE_MAX_CONNECTIONS: "4", STORYOS_TEST_FAKE_STREAM_HOLD_PATH: hold, ...trial?.embedding,
    }, stdio: control ? ["ignore", "ignore", "pipe"] : "ignore" });
    control?.watch(worker);
  };
  startWorker();
  browser = await chromium.launch({ channel: "chrome", timeout: 30000 });
  result.chrome = browser.version();
  const launchTimeout = setTimeout(() => browser.close(), 30000).unref();
  const page = await browser.newPage({ viewport: { width: 1487, height: 1058 } });
  clearTimeout(launchTimeout);
  page.setDefaultTimeout(15000);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  cdp.on("Network.dataReceived", (data) => { traffic.toPage += data.dataLength; });
  cdp.on("Network.requestWillBeSent", ({ type, request, requestId }) => {
    if (type === "Document") pending.clear();
    if (new URL(request.url).pathname.endsWith("/manuscript/statistics")) {
      pending.add(requestId);
      ++traffic.statistics;
    }
  });
  cdp.on("Network.loadingFinished", ({ requestId }) => pending.delete(requestId));
  cdp.on("Network.loadingFailed", ({ requestId }) => pending.delete(requestId));
  if (control && process.argv[5] === "intervals") {
    const { observeSaves } = await import("./measure-writing-save.mjs");
    observation = await observeSaves(page, server, traffic);
  }
  result.total = await measure(() => scenario(page, server.baseUrl));
  assert.equal(worker.exitCode, null);
  result.hostAfter = host();
  if (control && !observation) result[mode] = await control.finish(worker, startWorker);
} finally {
  observation?.close();
  await browser?.close();
  if (worker?.kill()) await once(worker, "exit");
  try {
    await control?.unlock();
  } finally {
    if (server) await stopStoryOSServer(server.server);
    proxy.close();
    rmSync(root, { recursive: true, force: true });
  }
}
result.growth = difference(await counters(), baseline);
console.log(JSON.stringify(result));
