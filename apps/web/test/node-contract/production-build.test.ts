import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import type { RollupOutput } from "rollup";
import { build } from "vite";
import { test } from "vitest";

import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";

const repositoryRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const distDir = join(repositoryRoot, "apps/web/dist");

test("the Vite production build emits hashed Protected Web Client assets", async () => {
  const html = readFileSync(join(distDir, "index.html"), "utf8");
  const assets = readdirSync(join(distDir, "assets"));
  assert.match(html, /id="app"/);
  assert.doesNotMatch(html, /src="\.\/src\/main\.ts"/);
  assert.ok(
    assets.some((name) => /-[A-Za-z0-9_-]+\.js$/.test(name)),
    `production assets must be content-hashed, found ${assets.join(", ")}`,
  );
  assert.match(html, /assets\/[^"]+\.js/);
});

// The page policy of the Server (crates/storyos-server/src/web_host.rs) lets no script and no style run in the page file.
const PAGE_POLICY = /const CSP: &str = "([^"]+)"/.exec(
  readFileSync(join(repositoryRoot, "crates/storyos-server/src/web_host.rs"), "utf8"))![1]!;
const TYPES: Readonly<Record<string, string>> = { html: "text/html", js: "text/javascript", css: "text/css" };
const HOME_ANSWERS: Readonly<Record<string, unknown>> = {
  "/api/v1/protocol": RELEASE_1_PROTOCOL_PROFILE,
  "/api/v1/projects": { schema_id: "storyos.query.project-list.response.v1",
    correlation_id: "018f0000-0000-7001-8000-000000275401", owner_user_id: "018f0000-0000-7001-8000-000000000001",
    projects: [] },
};

/** The set of the colours that the page shows now. The function runs in the page. */
function shownColours(): "light" | "dark" {
  const probe = document.createElement("i");
  probe.style.color = "light-dark(white, black)";
  document.body.append(probe);
  const { color } = getComputedStyle(probe);
  probe.remove();
  return color === "rgb(0, 0, 0)" ? "dark" : "light";
}

test("the first frame of the production build has the colours of the author, before a Project opens", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const load = async ({ system, kept, answers }: { system: "light" | "dark"; kept?: string; answers: boolean }) => {
      const page = await browser.newPage({ colorScheme: system });
      await page.route("http://storyos.test/**", async (route) => {
        const { pathname } = new URL(route.request().url());
        if (pathname.startsWith("/api/")) {
          await (answers ? route.fulfill({ json: HOME_ANSWERS[pathname] }) : route.abort());
          return;
        }
        const file = pathname === "/" ? "index.html" : pathname.slice(1);
        // Without the block of the first frame, a frame comes in this time.
        if (file.startsWith("assets/colours-")) await new Promise((resolve) => { setTimeout(resolve, 200); });
        await route.fulfill({ body: readFileSync(join(distDir, file)), contentType: TYPES[file.split(".").at(-1)!]!,
          headers: { "content-security-policy": PAGE_POLICY } });
      });
      if (kept !== undefined) await page.addInitScript((value) => { localStorage.setItem("colours", value); }, kept);
      // The browser runs this in its first frame.
      await page.addInitScript(
        `requestAnimationFrame(() => { document.documentElement.dataset.firstFrame = (${shownColours})(); });`);
      await page.goto("http://storyos.test/");
      await page.waitForSelector(`#app[data-boot-state="${answers ? "protected-ready" : "protocol-blocked"}"]`);
      const colours = [await page.getAttribute("html", "data-first-frame"), await page.evaluate(shownColours)];
      await page.close();
      return colours;
    };
    // The home page with its list and 新建, and the state of a page with no answer of the Server.
    for (const loaded of await Promise.all([true, false].map(async (answers) => Promise.all([
      load({ system: "light", kept: "dark", answers }), load({ system: "dark", kept: "light", answers }),
      load({ system: "dark", answers }),
    ])))) assert.deepEqual(loaded, [["dark", "dark"], ["light", "light"], ["dark", "dark"]]);
  } finally {
    await browser.close();
  }
}, 30_000);

// ADR 0016 enforces Trusted Types with no default policy, so an assignment of a string to `innerHTML` throws a
// TypeError. The document of the child process does only that.
const TRUSTED_TYPES_DOCUMENT = `globalThis.document = { createElement: () => ({ textContent: "",
  set innerHTML(_) { throw new TypeError("This document requires 'TrustedHTML' assignment."); } }) };`;

test("the answer renderer of the production build decodes a named character reference under Trusted Types", async () => {
  // The bundle has the export conditions of the production build of the browser.
  const output = await build({
    configFile: join(repositoryRoot, "apps/web/vite.config.ts"), logLevel: "silent",
    build: { write: false, lib: { entry: join(repositoryRoot, "apps/web/test/node-contract/answer-render-entry.tsx"),
      formats: ["es"], fileName: "answer-render" } },
  }) as RollupOutput[];
  const bundle = output.flatMap((item) => item.output).find((item) => item.type === "chunk")!.code;
  const child = spawn(process.execPath, ["--input-type=module"], { stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  child.stdin.end(`${TRUSTED_TYPES_DOCUMENT}
const { render } = await import("data:text/javascript;base64,${Buffer.from(bundle).toString("base64")}");
// The server renderer of the browser build keeps a message channel open, so the process ends itself.
process.stdout.write(render("&AElig;sir &amp; &copy;"), () => process.exit(0));`);
  const [code] = await once(child, "close");

  // The markup escapes the decoded `&` again. The test reads only the text of the markup.
  assert.deepEqual({ code, text: stdout.replace(/<[^>]*>/g, ""), stderr }, { code: 0, text: "Æsir &amp; ©", stderr: "" });
}, 30_000);
