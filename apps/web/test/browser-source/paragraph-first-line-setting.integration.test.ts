import { afterEach, beforeEach, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import type { FirstLine } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import exportedFixture from "../../../../generated/golden-wire/storyos-public-release-1/export-human-readable-manuscript.json";
import readyExportFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-human-readable-manuscript-export.json";
import updateProjectFixture from "../../../../generated/golden-wire/storyos-public-release-1/update-project.json";
import { NOT_SAVED_SENTENCE } from "../../src/manuscript-readable-export.tsx";
import { PROJECT_CHANGED_SENTENCE } from "../../src/project-change.ts";
import { beginTreeAction } from "../support/inline-chapter-creation.ts";
import { P, RUN_START, VOLUME, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse, projectUpdatedEvent } from "./scenario.ts";
import { cardShown } from "./settings-card-host.ts";

// The section 正文 of the settings card: the default first line of the paragraphs of the Project (ADR 0126,
// docs/design/ui-standards.md, "Settings card"). A press shows in the manuscript at the click (ADR 0123).
useArrivalWorkspace();

const SCOPE = { owner_user_id: OWNER, project_id: PROJECT };
const UPDATE = `PATCH ${P}`;
let startAddress = "";
beforeEach(() => {
  startAddress = location.href;
  history.replaceState(null, "", `/projects/${PROJECT}`);
});
afterEach(() => { history.replaceState(null, "", startAddress); });

type Server = Awaited<ReturnType<typeof openWorkspace>>["server"];
type Fault = "refused" | "invalid" | "unreachable" | "lost" | "garbled";
type Sent = { title: string; paragraph_first_line?: string; expected_project_revision: string; key: string | null };

/** The fake Server of the first command with each key. */
const keyOwners = new Map<string, Server>();

/**
 * A model of the Project of the Server for the Update Project commands of the page: it applies a command at the current
 * revision, and it answers each other command with a conflict. A retry with the key of an applied command gets the
 * replay of its answer (`crates/storyos-adapter-postgres/src/command_sequence/skeleton.rs`). A command with
 * the key of an earlier test is unexpected. `faults` gives the next answers that are a 503 of the Server, a refusal of
 * the command (status 401), or no answer, before
 * the command applies, or no answer (`lost`) or a 200 whose body is not JSON (`garbled`) after it applies. A promise in
 * `holds` holds the next answer.
 */
function projectModel(server: Server) {
  // `open` is the number of commands that have no answer or fault yet.
  const model = { sent: [] as Sent[], faults: [] as Fault[], holds: [] as Promise<void>[], open: 0 };
  server.assistance = true;
  server.routes.set(`GET ${P}/instruction`, () => jsonResponse({
    schema_id: "storyos.query.project-instruction.response.v1", correlation_id: "018f0000-0000-7001-8000-0000002365a1",
    project_scope: SCOPE, instruction: { instruction_revision_id: "018f0000-0000-7001-8000-0000002365a2",
      revision: "1", text: "" } }));
  server.routes.set(`GET ${P}/memory-entries`, () => jsonResponse({ schema_id: "storyos.query.memory-entries.response.v1",
    correlation_id: "018f0000-0000-7001-8000-0000002365a3", project_scope: SCOPE, entries: [] }));
  server.routes.set(UPDATE, async (init) => {
    const input = (JSON.parse(String(init?.body)) as { update_project_input: Omit<Sent, "key"> }).update_project_input;
    model.sent.push({ title: input.title, ...(input.paragraph_first_line === undefined ? {}
      : { paragraph_first_line: input.paragraph_first_line }), expected_project_revision: input.expected_project_revision,
    key: new Headers(init?.headers).get("idempotency-key") });
    const key = new Headers(init?.headers).get("idempotency-key") ?? "";
    if ((keyOwners.get(key) ?? server) !== server) {
      server.unexpected.push(`${UPDATE} with the key of an earlier test`);
      throw new Error("the Update Project has the key of an earlier test");
    }
    keyOwners.set(key, server);
    model.open += 1;
    try {
      return await modelAnswer(input, key);
    } finally {
      model.open -= 1;
    }
  });
  // The answer of each applied command, by its idempotency key.
  const answers = new Map<string, unknown>();
  const modelAnswer = async (input: Omit<Sent, "key">, key: string) => {
    await model.holds.shift();
    const fault = model.faults.shift();
    if (fault === "unreachable") throw new TypeError("Failed to fetch");
    if (fault === "invalid") {
      // The command did not apply.
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "authentication_required",
        message: "Authentication is required." }, 401);
    }
    if (fault === "refused") {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "project_store_unavailable",
        message: "The Project store is unavailable." }, 503);
    }
    const replay = answers.get(key);
    const applied = replay === undefined && input.expected_project_revision === String(server.projectRevision);
    if (applied) {
      server.projectTitle = input.title;
      if (input.paragraph_first_line !== undefined) server.firstLine = input.paragraph_first_line as FirstLine;
      server.projectRevision += 1;
    }
    const effect = applied ? { ...updateProjectFixture.effect, title: server.projectTitle,
      revision: String(server.projectRevision) } : { kind: "conflicted", reason: "stale_project_revision" };
    const answer = replay ?? { ...updateProjectFixture, project_scope: SCOPE,
      receipt: { ...updateProjectFixture.receipt, project_scope: SCOPE,
        result: applied ? "authoritative_applied" : "conflicted" },
      project: { project_id: PROJECT, title: server.projectTitle, open: { kind: "current_chapter",
        current_chapter_id: CHAPTER } }, effect };
    if (applied) answers.set(key, answer);
    if (fault === "lost") throw new TypeError("Failed to fetch");
    if (fault === "garbled") return new Response("{", { status: 200, headers: { "content-type": "application/json" } });
    return jsonResponse(answer);
  };
  return model;
}

const click = (selector: string) => document.querySelector<HTMLElement>(selector)!.click();
/** The default that the manuscript shows, the pressed choice, and the sentence of the section. */
const shown = () => ({
  manuscript: document.querySelector("[data-manuscript-editor]")?.getAttribute("data-paragraph-first-line"),
  pressed: [...document.querySelectorAll("[data-first-line-choice][aria-pressed='true']")]
    .map((button) => button.getAttribute("data-first-line-choice")),
  failure: document.querySelector("[data-paragraph-first-line-failure]")?.textContent,
});
const heading = (root: HTMLElement) => root.querySelector(".project-heading h1")?.textContent;
const renameInput = (root: HTMLElement) => root.querySelector<HTMLInputElement>("form[data-rename] input")?.value;
async function openSection() {
  click("[data-project-settings-link]");
  await expect.poll(() => document.querySelector('[data-settings-item="body"]')).not.toBeNull();
  click('[data-settings-item="body"]');
}
// The revision of the Project at the start of each test is `offset + 1`, and each test has its own `offset`. A command
// that fails keeps its keys in the module for a new press of the same intent, so a test does not take the keys of the
// command of an earlier test.
let offsets = 0;
let offset = 0;
/** The revision `revision` of a test, counted from 1 at its start. */
const at = (revision: number) => String(offset + revision);

/**
 * Opens the workspace with the model and the section 正文. The model holds the first answer until `end`, and gives
 * `faults` before it applies a command.
 */
async function start(faults: Fault[] = [], prepare: (server: Server) => void = () => {}) {
  let end!: () => void;
  let model!: ReturnType<typeof projectModel>;
  const workspace = await openWorkspace((server) => {
    offset = offsets += 10;
    server.projectRevision = offset + 1;
    model = projectModel(server);
    model.holds.push(new Promise<void>((resolve) => { end = resolve; }));
    model.faults.push(...faults);
    prepare(server);
  });
  await openSection();
  return { workspace, model, end };
}
/** Each command that started has its answer or its fault, and the page shows the result after the next frames. */
async function settled(model: { open: number }) {
  await expect.poll(() => model.open).toBe(0);
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
}
/** Sends a rename of the Project from the workspace heading. */
async function rename(root: HTMLElement, title: string) {
  await beginTreeAction(root, "div[data-project-id]", "[data-begin-rename-project]");
  root.querySelector<HTMLButtonElement>("[data-begin-rename-project]")!.click();
  await expect.poll(() => root.querySelector("form[data-rename] input")).not.toBeNull();
  const input = root.querySelector<HTMLInputElement>("form[data-rename] input")!;
  input.value = title;
  input.form!.requestSubmit();
}
/** Serves the export: `sent` gets the default of the Server when it takes each export command. */
function exportRoutes(server: Server) {
  const fixtureProject = exportedFixture.project_scope.project_id;
  const forProject = <T,>(value: T): T => JSON.parse(JSON.stringify(value).replaceAll(fixtureProject, PROJECT)) as T;
  const sent: string[] = [];
  server.routes.set(`POST ${P}/manuscript/exports`, () => {
    sent.push(server.firstLine);
    return jsonResponse(forProject(exportedFixture), 202);
  });
  server.routes.set(`GET ${P}/manuscript/exports/${readyExportFixture.export_id}`,
    () => jsonResponse({ ...forProject(readyExportFixture), export_profile: exportedFixture.effect.export_profile }));
  return sent;
}
const outcome = () => document.querySelector("[data-readable-export]")?.getAttribute("data-export-outcome");
const exportSentence = () => document.querySelector(".export-card [role=status]")?.textContent ?? "";
/** Opens the export card and clicks 导出. */
async function clickExport() {
  click("[data-export-entry]");
  await expect.poll(() => document.querySelector("[data-export-start]")).not.toBeNull();
  click("[data-export-start]");
  await expect.poll(outcome).toBe("waiting");
}
/** The arguments of `ask`. A table of `it.each` keeps them, because `ask` reads the revisions of the test. */
type Ask = [title: string, revision: string, firstLine?: string];
const ask = (title: string, revision: string, firstLine?: string) => ({ title, expected_project_revision: at(Number(revision)),
  ...(firstLine === undefined ? {} : { paragraph_first_line: firstLine }) });
const without = ({ key: _key, ...rest }: Sent) => rest;

// A press shows in the manuscript at the click (ADR 0123). A second press while the first change waits also shows at
// the click, and goes after the first answer at its revision (rule 6).
it("shows each press at the click and sends a second press after the answer of the first", async () => {
  const { workspace, model, end } = await start();
  const before = shown();
  click('[data-first-line-choice="flush"]');
  await expect.poll(() => model.sent.length).toBe(1);
  await new Promise(requestAnimationFrame);
  const clicked = shown();
  click('[data-first-line-choice="indented"]');
  await new Promise(requestAnimationFrame);
  const second = { shown: shown(), sent: model.sent.length };
  end();
  await expect.poll(() => model.sent.length).toBe(2);
  await settled(model);

  expect({ before, clicked, second, last: shown(), sent: model.sent.map(without), server: [workspace.server.firstLine,
    workspace.server.projectRevision - offset], unexpected: workspace.server.unexpected }).toEqual({
    before: { manuscript: "indented", pressed: ["indented"], failure: undefined },
    clicked: { manuscript: "flush", pressed: ["flush"], failure: undefined },
    second: { shown: { manuscript: "indented", pressed: ["indented"], failure: undefined }, sent: 1 },
    last: { manuscript: "indented", pressed: ["indented"], failure: undefined },
    sent: [ask("Project A", "1", "flush"), ask("Project A", "2", "indented")], server: ["indented", 3],
    unexpected: [] });
});

// Each later press takes the place of the press that waits and did not go yet. After a failure of the first change, the
// last press asks for the default of the Server, so nothing more goes and no sentence shows.
it("sends only the last of the presses that wait, and none when the Server has its value", async () => {
  const { workspace, model, end } = await start(["refused", "refused"]);
  for (const value of ["flush", "indented", "flush", "indented"]) click(`[data-first-line-choice="${value}"]`);
  end();
  await expect.poll(() => model.sent.length).toBe(2);
  await settled(model);
  expect({ shown: shown(), sent: model.sent.length, unexpected: workspace.server.unexpected }).toEqual({
    shown: { manuscript: "indented", pressed: ["indented"], failure: undefined }, sent: 2, unexpected: [] });
});

/** The Project reads of the page. */
const reads = (server: Server) => server.requests.filter((name) => name === `GET ${P}`).length;

// Another tab changed the Project. The first press gets a conflict, so the page reads the Project, and a press back to
// the value of the Server that waits needs no command: it ends the sentence (#2395, decision A).
it("reads the Project after a conflict, and ends a press back to the value of the Server with no command", async () => {
  const { workspace, model, end } = await start([]);
  workspace.server.projectRevision = offset + 2;
  const before = reads(workspace.server);
  click('[data-first-line-choice="flush"]');
  await expect.poll(() => model.sent.length).toBe(1);
  click('[data-first-line-choice="indented"]');
  end();
  await settled(model);
  await expect.poll(() => reads(workspace.server)).toBe(before + 1);
  await new Promise(requestAnimationFrame);
  expect({ shown: shown(), sent: model.sent.length, unexpected: workspace.server.unexpected }).toEqual({
    shown: { manuscript: "indented", pressed: ["indented"], failure: undefined }, sent: 1, unexpected: [] });
});

// The Server applies the first choice, and the page gets no answer to it and no answer or a 503 to its retry, or a body
// that is not JSON to both attempts. The page does not know the Project, so it sends nothing and reads the Project first, with no
// sentence. The read gives 顶格, and the choice that waits goes at the revision of the read (#2395, decision A).
it.each([
  { name: "no answer to the retry", faults: ["lost", "unreachable"] as Fault[] },
  { name: "a 503 to the retry", faults: ["lost", "refused"] as Fault[] },
  // A body that is not JSON to both attempts. The name is short: Vitest cuts a longer one.
  { name: "a 2xx body that is not JSON", faults: ["garbled", "garbled"] as Fault[] },
])("reads the Project after a change with an unknown result and $name, and sends the choice that waits after the "
  + "read", async ({ faults }) => {
  const { workspace, model, end } = await start(faults);
  const before = reads(workspace.server);
  click('[data-first-line-choice="flush"]');
  await expect.poll(() => model.sent.length).toBe(1);
  click('[data-first-line-choice="indented"]');
  // The answer of the read waits, so the page shows what it has while the read is on the way.
  workspace.server.holdAnswer(`GET ${P}`);
  end();
  await expect.poll(() => workspace.server.isHeld(`GET ${P}`)).toBe(true);
  await new Promise(requestAnimationFrame);
  const duringRead = shown();
  workspace.server.release(`GET ${P}`);
  await expect.poll(() => model.sent.length).toBe(3);
  await settled(model);
  await new Promise(requestAnimationFrame);
  expect({ duringRead, shown: shown(), reads: reads(workspace.server) - before, sent: model.sent.map(without),
    server: [workspace.server.firstLine, workspace.server.projectRevision - offset], unexpected: workspace.server.unexpected })
    .toEqual({ duringRead: { manuscript: "indented", pressed: ["indented"], failure: undefined },
      shown: { manuscript: "indented", pressed: ["indented"], failure: undefined }, reads: 1,
      sent: [ask("Project A", "1", "flush"), ask("Project A", "1", "flush"), ask("Project A", "2", "indented")],
      server: ["indented", 3], unexpected: [] });
});

// The retry of an applied command gets the replay of its answer: the result is known, so the page reads nothing, and
// the choice that waits goes at the revision of the answer.
it("sends the choice that waits after the replay of an applied change, with no read", async () => {
  const { workspace, model, end } = await start(["lost"]);
  const before = reads(workspace.server);
  click('[data-first-line-choice="flush"]');
  await expect.poll(() => model.sent.length).toBe(1);
  click('[data-first-line-choice="indented"]');
  end();
  await expect.poll(() => model.sent.length).toBe(3);
  await settled(model);
  await new Promise(requestAnimationFrame);
  expect({ shown: shown(), reads: reads(workspace.server) - before, sent: model.sent.map(without),
    server: [workspace.server.firstLine, workspace.server.projectRevision - offset], unexpected: workspace.server.unexpected })
    .toEqual({ shown: { manuscript: "indented", pressed: ["indented"], failure: undefined }, reads: 0,
      sent: [ask("Project A", "1", "flush"), ask("Project A", "1", "flush"), ask("Project A", "2", "indented")],
      server: ["indented", 3], unexpected: [] });
});

// The first attempt gets no answer, and the Server refuses the retry: the command did not apply, but
// the page does not know that. The read gives 空两格, so the change of 顶格 is not saved, and the choice of 空两格 that
// waits has its value: it ends the sentence, and nothing more goes.
it("reads the Project after no answer and a refused retry, and ends the choice that waits with the value of the read",
  async () => {
    const { workspace, model, end } = await start(["unreachable", "invalid"]);
    const before = reads(workspace.server);
    click('[data-first-line-choice="flush"]');
    await expect.poll(() => model.sent.length).toBe(1);
    click('[data-first-line-choice="indented"]');
    end();
    await expect.poll(() => reads(workspace.server)).toBe(before + 1);
    await settled(model);
    await new Promise(requestAnimationFrame);
    expect({ shown: shown(), sent: model.sent.map(without),
      server: [workspace.server.firstLine, workspace.server.projectRevision - offset], unexpected: workspace.server.unexpected })
      .toEqual({ shown: { manuscript: "indented", pressed: ["indented"], failure: undefined },
        sent: [ask("Project A", "1", "flush"), ask("Project A", "1", "flush")], server: ["indented", 1],
        unexpected: [] });
  });

// The read after an unknown result fails: the change and the choice that waits end as not saved, and the sentence
// stays. A press of the choice that the page shows is then an action: it reads the Project first (#2395, decision A).
it("keeps the sentence when the read after an unknown result fails, and reads at the next press", async () => {
  const { workspace, model, end } = await start(["lost", "unreachable"]);
  workspace.server.refuse.add(`GET ${P}`);
  click('[data-first-line-choice="flush"]');
  await expect.poll(() => model.sent.length).toBe(1);
  click('[data-first-line-choice="indented"]');
  end();
  await expect.poll(() => shown().failure).toBe("无法确认是否已保存，请再试一次。");
  await settled(model);
  const failed = { shown: shown(), sent: model.sent.length };
  workspace.server.refuse.delete(`GET ${P}`);
  click('[data-first-line-choice="indented"]');
  await expect.poll(() => model.sent.length).toBe(3);
  await settled(model);
  await new Promise(requestAnimationFrame);
  expect({ failed, last: shown(), sent: model.sent.map(without), server: workspace.server.firstLine,
    unexpected: workspace.server.unexpected }).toEqual({
    failed: { shown: { manuscript: "indented", pressed: ["indented"], failure: "无法确认是否已保存，请再试一次。" }, sent: 2 },
    last: { manuscript: "indented", pressed: ["indented"], failure: undefined },
    sent: [ask("Project A", "1", "flush"), ask("Project A", "1", "flush"), ask("Project A", "2", "indented")],
    server: "indented", unexpected: [] });
});

// The Server refuses the command, or it gives a 503 or no answer, each also to the one retry. A
// refusal is known: it keeps the earlier choice with "not saved". After a 503 or no
// answer, the page does not know the result: it reads the Project, which gives the earlier choice, with the sentence of
// an unknown result. The next press sends the same command with the same key, and its answer ends the sentence.
it.each([
  { fault: "a refusal", faults: ["invalid", "invalid"] as Fault[], sentence: "段落首行未保存。请重试。", sent: 2, reads: 0 },
  { fault: "a 503", faults: ["refused", "refused"] as Fault[], sentence: "无法确认是否已保存，请再试一次。", sent: 2, reads: 1 },
  { fault: "no answer", faults: ["unreachable", "unreachable"] as Fault[], sentence: "无法确认是否已保存，请再试一次。",
    sent: 2, reads: 1 },
])("puts the earlier choice back and shows a sentence in 正文 when the change gets $fault", async ({ faults, sentence,
  sent, reads: projectReads }) => {
  const { workspace, model, end } = await start(faults);
  const before = reads(workspace.server);
  end();
  click('[data-first-line-choice="flush"]');
  await expect.poll(() => shown().failure).toBe(sentence);
  const failed = { shown: shown(), sent: model.sent.length, reads: reads(workspace.server) - before };
  click('[data-first-line-choice="flush"]');
  await expect.poll(() => model.sent.length).toBe(sent + 1);
  await settled(model);

  const keys = model.sent.map(({ key }) => key);
  expect({ failed, last: shown(), sent: model.sent.map(without), sameKey: keys[sent] === keys[0],
    unexpected: workspace.server.unexpected }).toEqual({
    failed: { shown: { manuscript: "indented", pressed: ["indented"], failure: sentence }, sent, reads: projectReads },
    last: { manuscript: "flush", pressed: ["flush"], failure: undefined },
    sent: Array(sent + 1).fill(ask("Project A", "1", "flush")), sameKey: true, unexpected: [] });
});

// Another tab renamed the Project. The first action names the revision that the tab holds and gets a conflict, so the
// page reads the Project, and the action that waits goes with the title and the revision of the read (#2395).
it.each([
  { name: "a choice, then a rename", order: ["choice", "rename"] as const,
    sent: [["Project A", "1", "flush"], ["Project C", "2"]] as Ask[],
    last: { heading: "Project C", rename: undefined,
      shown: { manuscript: "indented", pressed: ["indented"], failure: PROJECT_CHANGED_SENTENCE } } },
  { name: "a rename, then a choice", order: ["rename", "choice"] as const,
    sent: [["Project C", "1"], ["Project B", "2", "flush"]] as Ask[],
    last: { heading: undefined, rename: PROJECT_CHANGED_SENTENCE,
      shown: { manuscript: "flush", pressed: ["flush"], failure: undefined } } },
])("reads the Project after a conflict of $name in another tab, and sends the action that waits after the read",
  async ({ order, sent, last }) => {
    const { workspace, model, end } = await start();
    workspace.server.projectTitle = "Project B";
    workspace.server.projectRevision = offset + 2;
    for (const action of order) {
      if (action === "choice") click('[data-first-line-choice="flush"]');
      else await rename(workspace.root, "Project C");
      await expect.poll(() => model.sent.length).toBe(1);
    }
    end();
    await expect.poll(() => model.sent.length).toBe(2);
    await settled(model);
    await new Promise(requestAnimationFrame);
    expect({ last: { heading: heading(workspace.root),
      rename: workspace.root.querySelector("[data-rename-error]")?.textContent ?? undefined, shown: shown() },
    sent: model.sent.map(without), unexpected: workspace.server.unexpected }).toEqual({ last,
      sent: sent.map((each) => ask(...each)), unexpected: [] });
  });

// A rename and a choice of one tab wait for each other, so the later one names the revision of the earlier answer and
// gets no conflict. A rename sends no first line, and a choice sends the title that the tab holds.
it.each([
  { name: "a rename, then a choice", order: ["rename", "choice"] as const,
    sent: [["Project B", "1"], ["Project B", "2", "flush"]] as Ask[] },
  { name: "a choice, then a rename", order: ["choice", "rename"] as const,
    sent: [["Project A", "1", "flush"], ["Project B", "2"]] as Ask[] },
])("applies $name of one tab with no conflict", async ({ order, sent }) => {
  const { workspace, model, end } = await start();
  for (const action of order) {
    if (action === "choice") click('[data-first-line-choice="flush"]');
    else await rename(workspace.root, "Project B");
    await expect.poll(() => model.sent.length).toBe(1);
  }
  await new Promise(requestAnimationFrame);
  const waiting = { heading: heading(workspace.root), shown: shown() };
  end();
  await expect.poll(() => model.sent.length).toBe(2);
  await settled(model);

  expect({ waiting, heading: heading(workspace.root), shown: shown(), sent: model.sent.map(without),
    server: [workspace.server.projectTitle, workspace.server.firstLine, workspace.server.projectRevision - offset],
    unexpected: workspace.server.unexpected }).toEqual({
    waiting: { heading: "Project B", shown: { manuscript: "flush", pressed: ["flush"], failure: undefined } },
    heading: "Project B", shown: { manuscript: "flush", pressed: ["flush"], failure: undefined },
    sent: sent.map((each) => ask(...each)),
    server: ["Project B", "flush", 3], unexpected: [] });
});

// A choice that waits after a failed rename still goes, with its own result. The sentence of the rename stays.
it("sends a choice that waits after a rename that fails", async () => {
  const { workspace, model, end } = await start(["refused", "refused"]);
  await rename(workspace.root, "Project B");
  await expect.poll(() => model.sent.length).toBe(1);
  click('[data-first-line-choice="flush"]');
  end();
  await expect.poll(() => model.sent.length).toBe(3);
  await settled(model);

  // The rename form keeps the typed title with the sentence.
  expect({ typed: renameInput(workspace.root), shown: shown(),
    renameFailure: workspace.root.querySelector("[data-rename-error]")?.textContent, sent: model.sent.map(without),
    unexpected: workspace.server.unexpected }).toEqual({ typed: "Project B",
    shown: { manuscript: "flush", pressed: ["flush"], failure: undefined },
    renameFailure: "重命名未确认，标题已保留。请按 Enter 重试。",
    sent: [ask("Project B", "1"), ask("Project B", "1"), ask("Project A", "1", "flush")],
    unexpected: [] });
});

// The choice fails, and a rename waits after it. Each field keeps its own sentence, and the card that the author closed
// shows again at 正文.
it("shows the card again at 正文 after a close at a choice that fails, then a rename", async () => {
  const sentence = "无法确认是否已保存，请再试一次。";
  const title = { heading: "Project B", failure: undefined };
  const { workspace, model, end } = await start(["refused", "refused"]);
  for (const action of ["choice", "rename"]) {
    if (action === "choice") click('[data-first-line-choice="flush"]');
    else await rename(workspace.root, "Project B");
    await expect.poll(() => model.sent.length).toBe(1);
  }
  await new Promise(requestAnimationFrame);
  click("[data-return-to-writing]");
  await expect.poll(cardShown).toBe(false);
  end();
  await expect.poll(cardShown).toBe(true);
  await settled(model);
  expect({ panel: document.querySelector("[data-settings-panel]:not([hidden])")?.getAttribute("data-settings-panel"),
    shown: shown(), title: { heading: heading(workspace.root),
      failure: workspace.root.querySelector("[data-rename-error]")?.textContent },
    unexpected: workspace.server.unexpected }).toEqual({
    panel: "body", shown: { manuscript: "indented", pressed: ["indented"], failure: sentence }, title,
    unexpected: [] });
});

// A Run does not read the first line, so a message goes while a change of the default first line waits.
it("sends a message to the writing assistant while a change of the default first line waits", async () => {
  const { workspace, model, end } = await start([], (server) => { server.acceptRuns = true; });
  click('[data-first-line-choice="flush"]');
  await expect.poll(() => model.sent.length).toBe(1);
  click("[data-return-to-writing]");
  const message = document.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(message, "Help.");
  message.dispatchEvent(new Event("input", { bubbles: true }));
  message.focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => workspace.server.requests.includes(RUN_START)).toBe(true);
  const waits = model.open;
  end();
  await settled(model);
  expect({ waits, unexpected: workspace.server.unexpected }).toEqual({ waits: 1, unexpected: [] });
});

// A close while a change waits closes at the click. A failure of the change shows the card again at 正文 with its
// sentence, also when the author selected another section before the close. After an unknown result, the close comes
// while the read of the Project waits: a read that gives the asked value keeps the card closed, and a read that gives
// another value or fails shows it again (#2395, decision A).
it.each([
  { name: "a refusal", faults: ["invalid", "invalid"] as Fault[], refuseRead: false, card: true,
    shown: { manuscript: "indented", pressed: ["indented"], failure: "段落首行未保存。请重试。" } },
  { name: "a 503 and a read of the earlier value", faults: ["refused", "refused"] as Fault[], refuseRead: false,
    card: true, shown: { manuscript: "indented", pressed: ["indented"], failure: "无法确认是否已保存，请再试一次。" } },
  { name: "a 503 and a read that fails", faults: ["refused", "refused"] as Fault[], refuseRead: true, card: true,
    shown: { manuscript: "indented", pressed: ["indented"], failure: "无法确认是否已保存，请再试一次。" } },
  { name: "a lost answer and a read of the asked value", faults: ["lost", "unreachable"] as Fault[],
    refuseRead: false, card: false, shown: { manuscript: "flush", pressed: ["flush"], failure: undefined } },
])("shows the card again at 正文 after a close when the change ends with $name", async ({ faults, refuseRead, card,
  shown: expected }) => {
  const { workspace, model, end } = await start(faults);
  const unknown = faults[0] !== "invalid";
  if (refuseRead) workspace.server.refuse.add(`GET ${P}`);
  else if (unknown) workspace.server.holdAnswer(`GET ${P}`);
  click('[data-first-line-choice="flush"]');
  await expect.poll(() => model.sent.length).toBe(1);
  click('[data-settings-item="memory"]');
  if (unknown && !refuseRead) {
    end();
    await expect.poll(() => workspace.server.isHeld(`GET ${P}`)).toBe(true);
    click("[data-return-to-writing]");
    await expect.poll(cardShown).toBe(false);
    workspace.server.release(`GET ${P}`);
  } else {
    // The card knows the wait after the next frame. Before issue 2669, the Challenge request gave it that time.
    await new Promise(requestAnimationFrame);
    click("[data-return-to-writing]");
    await expect.poll(cardShown).toBe(false);
    end();
  }
  await settled(model);
  await expect.poll(() => shown().manuscript).toBe(expected.manuscript);
  await expect.poll(cardShown).toBe(card);
  if (card) await expect.poll(() => shown().failure).toBe(expected.failure);
  // A closed card stays mounted, and hidden, until the read of the Project ends its wait (issue 2560).
  else await expect.poll(() => document.querySelector("[data-project-settings]")).toBeNull();
  expect({ card: document.querySelector("[data-project-settings]") !== null,
    panel: document.querySelector("[data-settings-panel]:not([hidden])")?.getAttribute("data-settings-panel"),
    shown: shown(), unexpected: workspace.server.unexpected }).toEqual({ card,
    panel: card ? "body" : undefined, shown: card ? expected
      : { manuscript: expected.manuscript, pressed: [], failure: undefined }, unexpected: [] });
});

// The Activity event has only the title and the revision, so the tab reads the Project for the default. A read that
// fails is owed: the next Activity read reads the Project again.
it.each([{ refused: false, projectReads: 1 }, { refused: true, projectReads: 2 }])(
  "shows the default of another tab after the Activity event of its change, with a failed first read: $refused",
  async ({ refused, projectReads }) => {
    const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
    await expect.poll(() => workspace.root.querySelector("[data-activity-processed-through]")
      ?.getAttribute("data-activity-processed-through")).toBe("0");
    workspace.server.firstLine = "flush";
    workspace.server.projectRevision = 2;
    workspace.server.activity = [await projectUpdatedEvent("Project A", "2")];
    if (refused) workspace.server.refuse.add(`GET ${P}`);
    const reads = () => workspace.server.requests.filter((name) => name === `GET ${P}`).length;
    const before = reads();
    // A save of the manuscript gives a new Revision, and the tab reads the Activity after it.
    await workspace.typeAtEnd("!");
    await expect.poll(workspace.saveState).toBe("saved");
    await expect.poll(reads).toBe(before + 1);
    // The page shows the answer of the read some time after the request.
    if (!refused) await expect.poll(() => shown().manuscript).toBe("flush");
    const afterFirstRead = shown().manuscript;
    if (refused) {
      workspace.server.refuse.delete(`GET ${P}`);
      workspace.server.activity = [];
      await workspace.typeAtEnd("?");
      await expect.poll(workspace.saveState).toBe("saved");
    }
    await expect.poll(() => shown().manuscript).toBe("flush");
    expect({ afterFirstRead, projectReads: reads() - before, unexpected: workspace.server.unexpected })
      .toEqual({ afterFirstRead: refused ? "indented" : "flush", projectReads, unexpected: [] });
  });

// The export pins the default of the Project when the Server takes its command (#2366). A click of 导出 after a press
// waits for the answer of the change, so the file has the default that the page shows. When the change does not reach
// the Server, the export does not start, as after a failed save.
it.each([
  { name: "applies", faults: [] as Fault[], sent: ["flush"], outcome: "ready", sentence: "" },
  // The command sends one retry, so the change fails at the second refusal.
  { name: "fails", faults: ["refused", "refused"] as Fault[], sent: [], outcome: "not_saved", sentence: NOT_SAVED_SENTENCE },
])("waits at 导出 for a change of the default first line that $name", async ({ name: _name, faults, ...expected }) => {
  const { workspace, model, end } = await start(faults);
  const sent = exportRoutes(workspace.server);
  click('[data-first-line-choice="flush"]');
  await expect.poll(() => model.sent.length).toBe(1);
  click("[data-return-to-writing]");
  await expect.poll(cardShown).toBe(false);
  await clickExport();
  await new Promise(requestAnimationFrame);
  const held = sent.length;
  end();
  await settled(model);
  await expect.poll(outcome).toBe(expected.outcome);
  expect({ held, sent, outcome: outcome(), sentence: exportSentence(), unexpected: workspace.server.unexpected })
    .toEqual({ held: 0, ...expected, unexpected: [] });
});

// A create of a Chapter and a change of the default first line wait at the click of 导出, and the change fails before
// the create ends. The export takes the changes at the click, so the failed change stops it (#2395).
it("does not export when a change of the default first line fails while a create waits", async () => {
  // The fake applies the tree commands, also a create.
  const { workspace, model, end } = await start(["refused", "refused"], (server) => { server.deleteChapter = true; });
  const sent = exportRoutes(workspace.server);
  const create = `POST ${P}/volumes/${VOLUME}/chapters`;
  click('[data-first-line-choice="flush"]');
  await expect.poll(() => model.sent.length).toBe(1);
  click("[data-return-to-writing]");
  await expect.poll(cardShown).toBe(false);
  workspace.server.holdAnswer(create);
  click("[data-add-chapter]");
  await expect.poll(() => document.querySelector('[data-chapter-placement="append"]')).not.toBeNull();
  click('[data-chapter-placement="append"]');
  await expect.poll(() => document.querySelector("form[data-create-chapter] input")).not.toBeNull();
  const input = document.querySelector<HTMLInputElement>("form[data-create-chapter] input")!;
  input.value = "Chapter D";
  input.form!.requestSubmit();
  await expect.poll(() => workspace.server.isHeld(create)).toBe(true);
  await clickExport();
  const atClick = shown().manuscript;
  end();
  // The 503 leaves the result unknown, so the change ends at the read of the Project after it, while the create still
  // waits: the manuscript shows the earlier first line again.
  await expect.poll(() => shown().manuscript).toBe("indented");
  const atFailure = { atClick, create: workspace.server.isHeld(create), outcome: outcome() };
  workspace.server.release(create);
  await expect.poll(outcome).toBe("not_saved");
  expect({ atFailure, sent, sentence: exportSentence(), unexpected: workspace.server.unexpected }).toEqual({
    atFailure: { atClick: "flush", create: true, outcome: "waiting" }, sent: [], sentence: NOT_SAVED_SENTENCE, unexpected: [] });
});
