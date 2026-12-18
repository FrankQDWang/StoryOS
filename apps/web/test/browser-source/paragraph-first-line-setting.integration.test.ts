import { afterEach, beforeEach, expect, it } from "vitest";

import updateProjectFixture from "../../../../generated/golden-wire/storyos-public-release-1/update-project.json";
import { ACTIVITY, P, openWorkspace, sha256, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { OWNER, PROJECT, REVISION, createAppliedActivityEvent, jsonResponse } from "./scenario.ts";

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
/** Serves the reads of the settings card, and gives each Update Project the next answer of `answers`. */
function settingsRoutes(server: Server, answers: Promise<Response>[], bodies: unknown[]) {
  server.assistance = true;
  server.routes.set(`GET ${P}/instruction`, () => jsonResponse({
    schema_id: "storyos.query.project-instruction.response.v1", correlation_id: "018f0000-0000-7001-8000-0000002365a1",
    project_scope: SCOPE, instruction: { instruction_revision_id: "018f0000-0000-7001-8000-0000002365a2",
      revision: "1", text: "" } }));
  server.routes.set(`GET ${P}/memory-entries`, () => jsonResponse({ schema_id: "storyos.query.memory-entries.response.v1",
    correlation_id: "018f0000-0000-7001-8000-0000002365a3", project_scope: SCOPE, entries: [] }));
  server.routes.set(UPDATE, (init) => {
    bodies.push((JSON.parse(String(init?.body)) as { update_project_input: unknown }).update_project_input);
    return answers.shift()!;
  });
}

/** The answer of the Server to an Update Project that ends with `end`. */
function answer(end: "applied" | "conflicted" | "failure", revision = "2"): Response {
  if (end === "failure") {
    return jsonResponse({ schema_id: "storyos.problem.v1", code: "project_store_unavailable",
      message: "The Project store is unavailable." }, 503);
  }
  const effect = end === "conflicted" ? { kind: "conflicted", reason: "stale_project_revision" }
    : { ...updateProjectFixture.effect, title: "Project A", revision };
  return jsonResponse({ ...updateProjectFixture, project_scope: SCOPE,
    receipt: { ...updateProjectFixture.receipt, project_scope: SCOPE,
      result: end === "applied" ? "authoritative_applied" : "conflicted" },
    project: { project_id: PROJECT, title: "Project A", open: { kind: "current_chapter" } }, effect });
}

const click = (selector: string) => document.querySelector<HTMLElement>(selector)!.click();
/** The default that the manuscript shows, the pressed choice, and the sentence of the section. */
const shown = () => ({
  manuscript: document.querySelector("[data-manuscript-editor]")?.getAttribute("data-paragraph-first-line"),
  pressed: [...document.querySelectorAll("[data-paragraph-first-line][aria-pressed='true']")]
    .map((button) => button.getAttribute("data-paragraph-first-line")),
  failure: document.querySelector("[data-paragraph-first-line-failure]")?.textContent,
});
async function openSection() {
  click("[data-project-settings-link]");
  await expect.poll(() => document.querySelector('[data-settings-item="body"]')).not.toBeNull();
  click('[data-settings-item="body"]');
}
/** An answer that the test gives later. */
function later() {
  let give!: (response: Response) => void;
  return { answer: new Promise<Response>((resolve) => { give = resolve; }), give };
}

it("shows a choice of 正文 in the manuscript at the click, keeps it after the answer, and sends the next one at the "
  + "new revision", async () => {
  const first = later();
  const bodies: unknown[] = [];
  const workspace = await openWorkspace((server) => {
    settingsRoutes(server, [first.answer, Promise.resolve(answer("applied", "3"))], bodies);
  });
  await openSection();
  const before = shown();
  click('[data-paragraph-first-line="flush"]');
  // The answer waits, so this is the page from the click to the answer.
  await expect.poll(() => workspace.server.requests.includes(UPDATE)).toBe(true);
  await new Promise(requestAnimationFrame);
  const clicked = shown();
  first.give(answer("applied"));
  await expect.poll(() => workspace.server.answered.filter((name) => name === UPDATE).length).toBe(1);
  await new Promise(requestAnimationFrame);
  const applied = shown();
  click('[data-paragraph-first-line="indented"]');
  await expect.poll(() => workspace.server.answered.filter((name) => name === UPDATE).length).toBe(2);
  await new Promise(requestAnimationFrame);

  const ask = (firstLine: string, revision: string) => ({ title: "Project A", paragraph_first_line: firstLine,
    expected_project_revision: revision });
  expect({ before, clicked, applied, last: shown(), bodies, unexpected: workspace.server.unexpected }).toEqual({
    before: { manuscript: "indented", pressed: ["indented"], failure: undefined },
    clicked: { manuscript: "flush", pressed: ["flush"], failure: undefined },
    applied: { manuscript: "flush", pressed: ["flush"], failure: undefined },
    last: { manuscript: "indented", pressed: ["indented"], failure: undefined },
    bodies: [expect.objectContaining(ask("flush", "1")), expect.objectContaining(ask("indented", "2"))],
    unexpected: [] });
});

it.each([
  { end: "failure" as const, sentence: "段落首行未保存。请重试。" },
  { end: "conflicted" as const, sentence: "项目已在别处更改，请刷新后重试。" },
])("puts the earlier choice back and shows a sentence in 正文 when the change ends with $end", async ({ end,
  sentence }) => {
  const bodies: unknown[] = [];
  const workspace = await openWorkspace((server) => { settingsRoutes(server, [Promise.resolve(answer(end))], bodies); });
  await openSection();
  click('[data-paragraph-first-line="flush"]');
  await expect.poll(() => shown().failure).toBe(sentence);
  expect({ shown: shown(), sent: bodies.length > 0, unexpected: workspace.server.unexpected }).toEqual({
    shown: { manuscript: "indented", pressed: ["indented"], failure: sentence }, sent: true, unexpected: [] });
});

/** The event of an Update Project of another tab that gives the Project the revision 2. */
async function projectUpdated() {
  const payload = { kind: "project_updated", title: "Project A", revision: "2" };
  const base = await createAppliedActivityEvent({ eventId: "018f0000-0000-7001-8000-0000002365b1",
    commandId: "018f0000-0000-7001-8000-0000002365b2", receiptId: "018f0000-0000-7001-8000-0000002365b3",
    correlationId: "018f0000-0000-7001-8000-0000002365b4", revisionId: REVISION,
    commitId: "018f0000-0000-7001-8000-0000002365b5", sequence: "1", occurredAt: "2026-08-20T04:00:01.000Z" });
  return { ...base, event_schema: "storyos.event.project-updated.v1", event_kind: "project_updated",
    aggregate_ref: { kind: "project", id: PROJECT }, payload,
    payload_digest: { ...base.payload_digest, value_hex_lowercase: await sha256(JSON.stringify(payload)) } };
}

// The Activity event has only the title and the revision, so the tab reads the Project for the default.
it("shows the default of another tab after the Activity event of its change", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  await expect.poll(() => workspace.root.querySelector("[data-activity-processed-through]")
    ?.getAttribute("data-activity-processed-through")).toBe("0");
  workspace.server.firstLine = "flush";
  workspace.server.activity = [await projectUpdated()];
  const reads = workspace.server.requests.filter((name) => name === `GET ${P}`).length;
  const activityReads = workspace.server.requests.filter((name) => name === ACTIVITY).length;
  // A save of the manuscript gives a new Revision, and the tab reads the Activity after it.
  await workspace.typeAtEnd("!");
  await expect.poll(workspace.saveState).toBe("saved");
  await expect.poll(() => shown().manuscript).toBe("flush");
  expect({ projectReads: workspace.server.requests.filter((name) => name === `GET ${P}`).length - reads,
    activityRead: workspace.server.requests.filter((name) => name === ACTIVITY).length > activityReads,
    unexpected: workspace.server.unexpected }).toEqual({ projectReads: 1, activityRead: true, unexpected: [] });
});
