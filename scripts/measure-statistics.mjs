// Run the daily or novel text of measure-writing.mjs through a controlled slow statistics response.
import assert from "node:assert/strict";
import { getStatistics } from "../generated/typescript/storyos-public-release-1/client.mjs";

export async function compareStatistics({ mode, page, project, server, texts, measure, settle, now, editor, ready,
  revision, installed, end, traffic }) {
  const panel = page.locator("[data-manuscript-statistics]");
  const watermark = () => panel.getAttribute("data-statistics-watermark");
  const read = (requiredWatermark) => getStatistics({ baseUrl: server.baseUrl, projectId: project.projectId,
    fetchImpl: project.fetchImpl, requiredWatermark });
  const successfulReads = () => server.stderr().split("\n").filter((line) => {
    if (!line.includes("/manuscript/statistics")) return false;
    const { span, fields } = JSON.parse(line);
    return fields.message === "close" && span?.route?.endsWith("/manuscript/statistics") && span.status === 200;
  }).length;
  const start = successfulReads();
  const initial = await measure(async () => {
    await page.reload();
    await ready(0, texts[0]);
    await settle(page, texts);
    return { watermark: await watermark() };
  });
  const opened = successfulReads();
  assert.equal(initial.statistics, 1);
  assert.equal(opened - start, 1);
  await page.evaluate(() => {
    const panel = document.querySelector("[data-manuscript-statistics]");
    const seen = [panel.getAttribute("data-statistics-watermark")];
    const observer = new MutationObserver(() => seen.push(panel.getAttribute("data-statistics-watermark")));
    observer.observe(panel, { attributes: true, attributeFilter: ["data-statistics-watermark"] });
    window.statisticsWatermarks = () => { observer.disconnect(); return seen; };
  });
  const slow = mode !== "statistics-normal";
  const first = Promise.withResolvers();
  const release = Promise.withResolvers();
  const answered = Promise.withResolvers();
  const route = "**/manuscript/statistics";
  // The route can fail before the first save finishes. Observe both failures now and await the original promises below.
  void first.promise.catch(() => {});
  void answered.promise.catch(() => {});
  const intercept = async (request) => {
    try {
      const response = await request.fetch();
      assert.equal(response.status(), 200);
      first.resolve((await response.json()).projection_watermark);
      await release.promise;
      await request.fulfill({ response });
      answered.resolve();
    } catch (error) {
      first.reject(error);
      answered.reject(error);
      await request.abort().catch(() => {});
    }
  };
  const saves = [];
  let burst, seen;
  try {
    if (slow) await page.route(route, intercept, { times: 1 });
    burst = await measure(async () => {
      for (let i = 0; i < 6; ++i) {
        const before = await revision();
        await end();
        const started = now();
        const text = String.fromCharCode(97 + i);
        texts[0] += text;
        await page.keyboard.insertText(text);
        await page.waitForFunction(({ editor, text, count }) =>
          document.querySelector(editor)?.textContent.endsWith(text)
          && document.querySelector("[data-manuscript-statistics] > span")?.textContent === "本章 " + count + " 字",
          { editor, text, count: texts[0].length });
        const input = now() - started;
        await installed(before);
        await ready(0, texts[0]);
        saves.push({ input, save: now() - started });
        if (slow && i === 0) {
          const timeout = setTimeout(() => first.reject(new Error("No refresh after the first save.")), 15000);
          try { await first.promise; } finally { clearTimeout(timeout); }
        }
      }
      const before = traffic.fromDatabase;
      const explicit = await read();
      const duringExplicitFromDatabase = traffic.fromDatabase - before;
      const latest = explicit.projection_watermark;
      const held = slow ? await first.promise : null;
      if (slow) assert.ok(BigInt(latest) > BigInt(held));
      assert.equal(explicit.current_chapter.character_count, String(texts[0].length));
      assert.equal(explicit.manuscript.character_count, String(texts.reduce((n, t) => n + t.length, 0)));
      const idle = now();
      if (mode === "statistics-stalled") {
        await page.locator(`[data-statistics-watermark="${latest}"]`).waitFor({ state: "attached" });
      }
      const beforeRelease = await watermark();
      if (slow) {
        release.resolve();
        await answered.promise;
      }
      await settle(page, texts);
      const final = await watermark();
      assert.equal(final, latest);
      return { saves, held, beforeRelease, latest, final, duringExplicitFromDatabase, catchUp: now() - idle };
    });
  } finally {
    release.resolve();
    if (slow) await page.unroute(route, intercept);
    seen = await page.evaluate(() => window.statisticsWatermarks());
  }
  const fullReads = successfulReads() - opened;
  assert.equal(fullReads, burst.statistics + 1, "One explicit read runs during the automatic refreshes.");
  assert.ok(seen.every((mark, i) => i === 0 || BigInt(mark) >= BigInt(seen[i - 1])));
  const after = await read(burst.latest);
  assert.equal(after.projection_watermark, burst.final);
  return { mode, initial, burst, fullReads, seen, afterIdle: after.projection_watermark };
}
