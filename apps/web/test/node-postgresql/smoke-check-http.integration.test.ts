// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { afterAll, test } from "vitest";

import * as client from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { CreateEditorSessionResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { bootProtectedWebClient } from "../../src/boot.ts";
import { BINDING, USER_A, addVolume, createProject, createStory, deleteChapterInput, deleteMemoryEntryInput, drainLeftoverWork,
  freshNamespace, id, openProposal, problemOf, seedMemoryEntry, serverForFile, settleOnce, updateMemoryEntryInput,
} from "../support/http-harness.ts";
import type { CommandInput, ProjectCommandId, TestProject, TestStory } from "../support/http-harness.ts";
import { suggested } from "../support/replacement-suggestion.ts";
import { queryStoryOSPostgres } from "../support/node-integration.ts";
import { uuidV7 } from "../../src/client-identity.ts";

// The Smoke Check table. Each row proves only that its route answers: the route exists, a request with no
// session is refused, a project command of another User is refused, and the response has the declared schema. A row
// expects a declared refusal only when a Profile Probe or a kept file proves the success path. A read that is bound to
// the latest Project Snapshot also proves its expired-Snapshot answer. Each state-changing route also refuses the
// requests that another site can make a browser send, and a repeat of a command gives its stored answer (ADR 0165).
const server = serverForFile();
afterAll(() => drainLeftoverWork());

const CATALOG = (JSON.parse(readFileSync(new URL(
  "../../../../generated/route-catalog/versioned-protocol-release-1-route-catalog.json", import.meta.url), "utf8")) as {
  operations: { operation_id: string; method: string; response_schema: string }[];
}).operations;
const RESPONSE_SCHEMA = new Map(CATALOG.map((operation) => [operation.operation_id, operation.response_schema]));
/** Each route that is no GET changes state, but the two queries with a body. */
const STATE_CHANGING = new Set(CATALOG.filter((operation) => operation.method !== "GET"
  && operation.operation_id !== "searchManuscript" && operation.operation_id !== "readReplacementPlaces").map((operation) => operation.operation_id));

const JSON_TYPE = "application/json";
/** The Origin headers, the content type, and the answer of each request. */
const OTHER_SITE: [string, string[], string, [number, string]][] = [
  ["no Origin", [], JSON_TYPE, [403, "request_site_refused"]],
  ["another Origin", ["https://elsewhere.example"], JSON_TYPE, [403, "request_site_refused"]],
  ["an opaque Origin", ["null"], JSON_TYPE, [403, "request_site_refused"]],
  ["two Origins", ["PAGE", "PAGE"], JSON_TYPE, [403, "request_site_refused"]],
  ["a form", ["PAGE"], "application/x-www-form-urlencoded", [415, "unsupported_content_type"]],
];

/** A fetch with the session of the author. The Referer is always that of the page, because it permits a read only. */
function otherSiteFetch(origins: string[], contentType: string): typeof fetch {
  return (input, init) => new Promise((resolve, reject) => {
    const page = server.baseUrl;
    const body = String(init?.body ?? "");
    // `fetch` joins two headers of one name, so this request sends the raw headers.
    const headers = ["host", new URL(page).host, "cookie", "storyos_session=session-a", "referer", `${page}/`,
      "content-type", contentType, "content-length", String(Buffer.byteLength(body)),
      ...origins.flatMap((origin) => ["origin", origin === "PAGE" ? page : origin])];
    new Headers(init?.headers).forEach((value, name) => {
      if (name !== "content-type") headers.push(name, value);
    });
    const request = httpRequest(String(input), { method: init?.method, headers }, (response) => {
      response.setEncoding("utf8");
      let text = "";
      response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => resolve(new Response(text, { status: response.statusCode ?? 0,
        headers: { "content-type": response.headers["content-type"] ?? "" } })));
    });
    request.on("error", reject);
    request.end(body);
  });
}

/** Proves that the route of `call` refuses each request of `OTHER_SITE` and writes no row. */
async function refusesOtherSites(call: (fetchImpl: typeof fetch) => Promise<unknown>): Promise<void> {
  const rows = () => queryStoryOSPostgres(`SELECT json_build_array(
    (SELECT count(*) FROM storyos.projects), (SELECT count(*) FROM storyos.editor_sessions),
    (SELECT count(*) FROM storyos.command_idempotency), (SELECT count(*) FROM storyos.create_project_idempotency),
    (SELECT count(*) FROM storyos.author_command_admissions), (SELECT count(*) FROM storyos.domain_receipts))::text`);
  const before = await rows();
  const answers = [];
  for (const [name, origins, contentType] of OTHER_SITE) {
    const { status, code } = await problemOf(call(otherSiteFetch(origins, contentType)));
    answers.push([name, [status, code]]);
  }
  assert.deepEqual(answers, OTHER_SITE.map(([name, , , answer]) => [name, answer]));
  assert.equal(await rows(), before);
}

// Fixtures

async function chapter(story: TestStory, index = 0) {
  return (await client.getChapter({ baseUrl: story.baseUrl, projectId: story.projectId,
    chapterId: story.chapterIds[index] ?? "", fetchImpl: story.fetchImpl })).chapter;
}

/** A Project with an open Proposal on its first Chapter and a writer Editor Session. */
async function proposed(title: string) {
  await drainLeftoverWork();
  const story = await createStory(server, { title, assistance: true });
  const target = (await chapter(story)).current_revision.revision_id;
  const proposal = (await openProposal(story)).proposal;
  const session = await story.openEditorSession();
  return { story, target, proposal, editorSessionId: session.editor_session.editor_session_id };
}

type Proposed = Awaited<ReturnType<typeof proposed>>;

function rejection({ story, target, proposal, editorSessionId }: Proposed): CommandInput<"rejectProposalOperations"> {
  return { request: {
    command_schema: "storyos.command.reject-proposal-operations.request.v1",
    reject_proposal_operations_input: { proposal_revision_id: proposal.revision_id,
      selected_pending_operation_ids: [proposal.operation_id], expected_target_revisions: [target],
      rejection_reason: { kind: "author_declined", note: { kind: "omitted" } }, editor_session_id: editorSessionId,
      ...story.binding() },
  }, path: { proposalId: proposal.proposal_id } };
}

function withdrawal({ story, target, proposal, editorSessionId }: Proposed): CommandInput<"withdrawProposal"> {
  return { request: {
    command_schema: "storyos.command.withdraw-proposal.request.v1",
    withdraw_proposal_input: { cause: "author", proposal_revision_id: proposal.revision_id, expected_closure: "open",
      expected_target_revisions: [target], withdrawal_reason: { kind: "author_withdrew", note: { kind: "omitted" } },
      editor_session_id: editorSessionId, ...story.binding() },
  }, path: { proposalId: proposal.proposal_id } };
}

/** A Project with an assistance-enabled Chapter and one admitted AgentRun that no Worker settled. */
async function admittedRun(title: string) {
  const story = await createStory(server, { title, assistance: true });
  const run = await story.send("createAgentRun", agentRun(story));
  if (run.response.effect.kind !== "admitted") throw new Error("expected an admitted AgentRun");
  return { story, runId: run.response.effect.run_id, conversationId: run.response.conversation_id };
}

function agentRun(story: TestStory, text = "Revise this passage."): CommandInput<"createAgentRun"> {
  return { request: {
    command_schema: "storyos.command.create-agent-run.request.v2",
    create_agent_run_input: { conversation: { kind: "new" }, author_message: { text },
      working_target: { kind: "current_chapter", chapter_id: story.chapterIds[0] ?? "" },
      instruction: { kind: "absent" }, cause: { kind: "author_request" }, ...story.binding() },
  } };
}

async function authorEdit(story: TestStory,
  session?: CreateEditorSessionResponse): Promise<CommandInput<"applyAuthorEdit">> {
  session ??= await story.openEditorSession();
  return { request: {
    command_schema: "storyos.command.apply-author-edit.request.v2", ...story.binding(),
    editor_session_id: session.editor_session.editor_session_id,
    chapter_id: session.base_snapshot.chapter_id,
    expected_authoritative_revision_id: session.base_snapshot.authoritative_head_revision_id,
    expected_proposal_head_revision_ids: [], target_refs: session.base_snapshot.target_refs,
    observed_ownership_partition: "authoritative", editor_contract_revision: "storyos.editor-contract.release-1.v3",
    undo_group_id: story.key(), completed_intent_record_id: story.key(), local_intent_sequence: "1",
    author_edit_units: [{ normalized_primitives: [{ kind: "replace_block_selection",
      manuscript_block_id: session.base_snapshot.materialized_revision.blocks[0]!.manuscript_block_id, from: 0, to: 0, text: "Smoke" }],
      selection_snapshot: { coordinate_profile: "storyos.editor.utf16-code-unit.v1", from: 0, to: 0 } }],
  } };
}

/** One Project with a record for each query: a Proposal, an AgentRun with a Subrun (the Subrun script of the fake model),
 * an Author Edit, and two ready exports. */
async function buildReadFixture() {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Smoke Read Novel", assistance: true });
  const session = await story.openEditorSession();
  const edit = story.prepare("applyAuthorEdit", await authorEdit(story, session));
  assert.equal((await edit.send()).response.effect.kind, "authoritative_applied");
  const proposal = (await openProposal(story)).proposal;
  const archive = await story.send("exportProjectArchive", archiveExport(story));
  const readable = await story.send("exportHumanReadableManuscript", readableExport(story));
  const parent = await story.send("createAgentRun", agentRun(story, "SCRIPT:start_subrun"));
  if (archive.response.effect.kind !== "admitted" || readable.response.effect.kind !== "admitted"
    || parent.response.effect.kind !== "admitted") {
    throw new Error("expected admitted exports and an admitted AgentRun");
  }
  await settleOnce();
  await drainLeftoverWork();
  const subrunId = await queryStoryOSPostgres(`SELECT subrun_run_id::text FROM storyos.subrun_requests
    WHERE parent_run_id = '${parent.response.effect.run_id}'::uuid`);
  const tree = await client.getManuscriptTree({ baseUrl: story.baseUrl, projectId: story.projectId,
    fetchImpl: story.fetchImpl });
  const { conversation_id: conversationId } = await client.getAgentRun({ baseUrl: story.baseUrl,
    projectId: story.projectId, runId: proposal.source.run_id, fetchImpl: story.fetchImpl });
  return { story, proposal, session, snapshotId: tree.snapshot.snapshot_id, conversationId, subrunId,
    archiveId: archive.response.effect.export_id, readableId: readable.response.effect.export_id,
    researchArtifactId: await researchArtifact(proposal.source.run_id) };
}

/** One Source Snapshot of a refused ToolCall of the Run, and one Research Artifact that cites it. The ToolCall takes the
 * next position after the Host Tool calls of the Attempt. This file has no
 * research Tool server, so the rows write the records that a settled research ToolCall and a synthesis write; the
 * store tests prove the capture and the synthesis. */
async function researchArtifact(runId: string): Promise<string> {
  return await queryStoryOSPostgres(`
    WITH attempt AS (
      SELECT owner_user_id, project_id, run_id, decision_position, model_attempt_id
        FROM storyos.model_attempts WHERE run_id = '${runId}'::uuid ORDER BY model_attempt_id LIMIT 1),
    call AS (
      INSERT INTO storyos.tool_calls (owner_user_id, project_id, tool_call_id, run_id, decision_position,
        model_attempt_id, decision_id, call_id, call_position, caller_route, function_name, registration_id,
        tool_registration_revision, tool_spec_revision, arguments, argument_digest, state, refusal)
      SELECT owner_user_id, project_id, gen_random_uuid(), run_id, decision_position, model_attempt_id,
             gen_random_uuid(), 'call_01', (SELECT count(*) FROM storyos.tool_calls AS earlier
               WHERE earlier.model_attempt_id = attempt.model_attempt_id), 'model', 'web_fetch', 'web_research',
             gen_random_uuid(),
             'storyos.tool.web-fetch.v1', '{}'::jsonb, 'sha256:' || repeat('0', 64), 'refused', 'tool_not_enabled'
        FROM attempt
      RETURNING owner_user_id, project_id, run_id, tool_call_id),
    snapshot AS (
      INSERT INTO storyos.source_snapshots (owner_user_id, project_id, source_snapshot_id, run_id, tool_call_id,
        entry_position, kind, locator, title, published, text, text_bytes, result_offset, content_digest)
      SELECT owner_user_id, project_id, gen_random_uuid(), run_id, tool_call_id, 0, 'page',
             'https://example.org/tides', 'Tide table', NULL, 'High water at 10.42.', 20, 0,
             'sha256:' || encode(sha256(convert_to('High water at 10.42.', 'UTF8')), 'hex')
        FROM call
      RETURNING owner_user_id, project_id, run_id, tool_call_id, source_snapshot_id),
    artifact AS (
      INSERT INTO storyos.research_artifacts (owner_user_id, project_id, research_artifact_id, run_id,
        decision_position, operation_requirement_id, model_attempt_id, decision_id, tool_call_ids, content,
        content_digest)
      SELECT snapshot.owner_user_id, snapshot.project_id, gen_random_uuid(), snapshot.run_id,
             attempt.decision_position, requirement.operation_requirement_id, attempt.model_attempt_id,
             gen_random_uuid(), ARRAY[snapshot.tool_call_id],
             jsonb_build_object('summary', 'High water was at 10.42.', 'claims', jsonb_build_array(
               jsonb_build_object('text', 'High water was at 10.42.', 'citations', jsonb_build_array(
                 jsonb_build_object('kind', 'snapshot', 'source_snapshot_id', snapshot.source_snapshot_id::text))))),
             'sha256:' || repeat('0', 64)
        FROM snapshot
        JOIN attempt USING (owner_user_id, project_id, run_id)
        JOIN storyos.operation_requirements AS requirement
          ON (requirement.owner_user_id, requirement.project_id, requirement.run_id, requirement.decision_position)
           = (attempt.owner_user_id, attempt.project_id, attempt.run_id, attempt.decision_position)
         AND requirement.requirement_role = 'primary'
      RETURNING research_artifact_id)
    SELECT research_artifact_id::text FROM artifact;`);
}

let readFixture: ReturnType<typeof buildReadFixture> | undefined;
const reads = () => (readFixture ??= buildReadFixture());
type ReadFixture = Awaited<ReturnType<typeof buildReadFixture>>;

function archiveExport(story: TestProject): CommandInput<"exportProjectArchive"> {
  return { request: {
    command_schema: "storyos.command.export-project-archive.request.v1",
    export_project_archive_input: { ...story.binding(), archive_profile: "storyos.project-export.v1",
      archive_path_profile: "storyos.archive-path.utf8-nfc-unicode-16.0.0.v1" },
  } };
}

function readableExport(story: TestProject): CommandInput<"exportHumanReadableManuscript"> {
  return { request: {
    command_schema: "storyos.command.export-human-readable-manuscript.request.v1",
    export_human_readable_manuscript_input: story.binding(),
  } };
}


// Rows

/** A project command row: the arranged Project, the input, and the expected part of the response. */
interface CommandRow<Op extends ProjectCommandId> {
  arrange(): Promise<{ project: TestProject; input: CommandInput<Op> }>;
  expected: object;
}

type CommandRows = { [Op in ProjectCommandId]: CommandRow<Op> };

const COMMANDS: CommandRows = {
  updateProject: {
    arrange: async () => {
      const project = await createProject(server, { title: "Smoke Rename Novel" });
      return { project, input: { request: {
        command_schema: "storyos.command.update-project.request.v1",
        update_project_input: { title: "Smoke Renamed Novel", expected_project_revision: "1", ...project.binding() },
      } } };
    },
    expected: { effect: { kind: "authoritative_applied", title: "Smoke Renamed Novel", revision: "2" } },  },
  deleteProject: {
    arrange: async () => {
      const project = await createProject(server, { title: "Smoke Delete Novel" });
      return { project, input: { request: {
        command_schema: "storyos.command.delete-project.request.v1",
        delete_project_input: { expected_project_revision: "1", ...project.binding() },
      } } };
    },
    expected: { effect: { kind: "deleted" } },
  },
  updateProjectAssistance: {
    arrange: async () => {
      const project = await createProject(server, { title: "Smoke Assistance Novel" });
      return { project, input: { request: {
        command_schema: "storyos.command.update-project-assistance.request.v1",
        update_project_assistance_input: { availability: "available", expected_assistance_revision: "0",
          ...project.binding() },
      } } };
    },
    expected: { effect: { kind: "initialized", availability: "available", revision: "1" } },  },
  updateProjectInstruction: {
    arrange: async () => {
      const project = await createProject(server, { title: "Smoke Instruction Novel" });
      return { project, input: { request: {
        command_schema: "storyos.command.update-project-instruction.request.v1",
        update_project_instruction_input: { text: "Smoke instruction.", expected_instruction_revision: "0",
          ...project.binding() },
      } } };
    },
    expected: { effect: { kind: "authoritative_applied", revision: "1" } },
  },
  deleteMemoryEntry: {
    arrange: async () => {
      const project = await createStory(server, { title: "Smoke Memory Delete Novel" });
      return { project, input: deleteMemoryEntryInput(project, await seedMemoryEntry(project.projectId), "1") };
    },
    expected: { effect: { kind: "authoritative_applied", version: "2", memory_revision: "2" } },
  },
  updateMemoryEntry: {
    arrange: async () => {
      const project = await createStory(server, { title: "Smoke Memory Update Novel" });
      const entry = await seedMemoryEntry(project.projectId, "other");
      return { project, input: updateMemoryEntryInput(project, entry, "1", "渡口", "渡口在桥的上游。") };
    },
    expected: { effect: { kind: "authoritative_applied", version: "2", memory_revision: "2" } },
  },
  createEditorSession: {
    arrange: async () => {
      const project = await createStory(server, { title: "Smoke Session Novel" });
      return { project, input: { request: {
        command_schema: "storyos.command.create-editor-session.request.v1", ...project.binding(),
      } } };
    },
    expected: { editor_session: { disposition: "open" } },
  },
  createVolume: {
    arrange: async () => {
      const project = await createProject(server, { title: "Smoke Volume Novel" });
      return { project, input: { request: {
        command_schema: "storyos.command.create-volume.request.v1",
        create_volume_input: { title: "Volume A", expected_tree_revision: "1", ...project.binding() },
      } } };
    },
    expected: { effect: { kind: "authoritative_applied" } },
  },
  updateVolume: {
    arrange: async () => {
      const project = await createStory(server, { title: "Smoke Volume Rename Novel" });
      return { project, input: { request: {
        command_schema: "storyos.command.update-volume.request.v1",
        update_volume_input: { title: "Volume B", order: "1", expected_tree_revision: await project.treeRevision(),
          ...project.binding() },
      }, path: { volumeId: project.volumeId } } };
    },
    expected: { effect: { kind: "authoritative_applied", title: "Volume B", order: "1" } },  },
  deleteVolume: {
    arrange: async () => {
      const project = await addVolume(await createProject(server, { title: "Smoke Volume Delete Novel" }), []);
      return { project, input: { request: {
        command_schema: "storyos.command.delete-volume.request.v1",
        delete_volume_input: { expected_tree_revision: await project.treeRevision(), ...project.binding() },
      }, path: { volumeId: project.volumeId } } };
    },
    expected: { effect: { kind: "authoritative_applied" } },
  },
  createChapter: {
    arrange: async () => {
      const project = await addVolume(await createProject(server, { title: "Smoke Chapter Novel" }), []);
      return { project, input: { request: {
        command_schema: "storyos.command.create-chapter.request.v1",
        create_chapter_input: { title: "Chapter A", expected_tree_revision: await project.treeRevision(),
          ...project.binding() },
      }, path: { volumeId: project.volumeId } } };
    },
    expected: { effect: { kind: "authoritative_applied", title: "Chapter A", order: "1" } },  },
  updateChapter: {
    arrange: async () => {
      const project = await createStory(server, { title: "Smoke Chapter Rename Novel" });
      return { project, input: { request: {
        command_schema: "storyos.command.update-chapter.request.v1",
        update_chapter_input: { title: "Chapter B", order: "1", expected_tree_revision: await project.treeRevision(),
          ...project.binding() },
      }, path: { chapterId: project.chapterIds[0] ?? "" } } };
    },
    expected: { effect: { kind: "authoritative_applied", title: "Chapter B", order: "1" } },  },
  deleteChapter: {
    arrange: async () => {
      const project = await createStory(server, { title: "Smoke Chapter Delete Novel" });
      return { project, input: { request: {
        command_schema: "storyos.command.delete-chapter.request.v1",
        delete_chapter_input: { expected_tree_revision: await project.treeRevision(), ...project.binding() },
      }, path: { chapterId: project.chapterIds[0] ?? "" } } };
    },
    expected: { effect: { kind: "authoritative_applied" } },
  },
  restoreManuscriptObject: {
    arrange: async () => {
      const project = await createStory(server, { title: "Smoke Chapter Restore Novel" });
      const manuscriptObjectId = project.chapterIds[0] ?? "";
      await project.send("deleteChapter", deleteChapterInput(project, manuscriptObjectId, await project.treeRevision()));
      return { project, input: { request: {
        command_schema: "storyos.command.restore-manuscript-object.request.v1",
        restore_manuscript_object_input: { expected_tree_revision: await project.treeRevision(), ...project.binding() },
      }, path: { manuscriptObjectId } } };
    },
    expected: { effect: { kind: "authoritative_applied" } },
  },
  replaceAllMatches: {
    arrange: async () => {
      const project = await createStory(server, { title: "Smoke Replace Novel" });
      const session = await project.openEditorSession();
      return { project, input: { request: {
        command_schema: "storyos.command.replace-all-matches.request.v1",
        replace_all_matches_input: { editor_session_id: session.editor_session.editor_session_id, source: { kind: "search", text: "林舟", replacement: "林晚", choices: [] },
          ...project.binding() },
      } } };
    },
    // `replace-all-matches-http.integration.test.ts` proves the applied path.
    expected: { effect: { kind: "no_effect", reason: "no_match_replaced", kept_block_ids: [] } },
  },
  setCurrentChapter: {
    arrange: async () => {
      const project = await createStory(server, { title: "Smoke Current Novel", chapters: ["Chapter A", "Chapter B"] });
      const session = await project.openEditorSession();
      return { project, input: { request: {
        command_schema: "storyos.command.set-current-chapter.request.v1",
        set_current_chapter_input: { chapter_id: project.chapterIds[1] ?? "",
          expected_current_chapter_id: project.chapterIds[0] ?? "",
          expected_target_revision_id: (await chapter(project, 1)).current_revision.revision_id,
          editor_session_id: session.editor_session.editor_session_id, ...project.binding() },
      } } };
    },
    expected: { effect: { kind: "authoritative_applied" } },
  },
  applyAuthorEdit: {
    arrange: async () => {
      const project = await createStory(server, { title: "Smoke Edit Novel" });
      return { project, input: await authorEdit(project) };
    },
    expected: { effect: { kind: "authoritative_applied" } },
  },
  acceptProposal: {
    arrange: async () => {
      const { story, target, proposal, editorSessionId } = await proposed("Smoke Accept Novel");
      if (proposal.validation_receipt.kind !== "present") throw new Error("expected a Validation Receipt");
      return { project: story, input: { request: {
        command_schema: "storyos.command.accept-proposal.request.v1",
        accept_proposal_input: { proposal_revision_id: proposal.revision_id,
          validation_receipt_id: proposal.validation_receipt.validation_receipt_id,
          selected_operation_ids: [proposal.operation_id], expected_authoritative_revision_id: target,
          editor_session_id: editorSessionId, ...story.binding() },
      }, path: { proposalId: proposal.proposal_id } } };
    },
    expected: { effect: { kind: "applied", target_resolution: "exact_base" } },  },
  rejectProposalOperations: {
    arrange: async () => {
      const opened = await proposed("Smoke Reject Novel");
      return { project: opened.story, input: rejection(opened) };
    },
    expected: { effect: { kind: "resolved", undo_disposition: "forward", prior_resolution: "pending",
      resulting_resolution: "rejected", preserved_generation: "ready", preserved_validation: "valid",
      preserved_closure: "open" } },  },
  withdrawProposal: {
    arrange: async () => {
      const opened = await proposed("Smoke Withdraw Novel");
      return { project: opened.story, input: withdrawal(opened) };
    },
    expected: { effect: { kind: "resolved", undo_disposition: "forward", prior_closure: "open",
      resulting_closure: "withdrawn", preserved_generation: "ready", preserved_validation: "valid" } },  },
  refuseReplacement: {
    arrange: async () => {
      const { story, refusal } = await suggested(server, "Smoke Refuse Replacement Novel");
      return { project: story, input: refusal };
    },
    expected: { effect: { kind: "authoritative_applied" } },
  },
  chooseReplacementPlace: {
    arrange: async () => {
      const { story, choice } = await suggested(server, "Smoke Replacement Place Novel");
      return { project: story, input: await choice(0, false) };
    },
    expected: { effect: { kind: "authoritative_applied" } },
  },
  undoLatestAuthorAction: {
    arrange: async () => {
      const project = await createStory(server, { title: "Smoke Undo Novel" });
      const session = await project.openEditorSession();
      const editorSessionId = session.editor_session.editor_session_id;
      const frontier = (await client.getEditorSession({ baseUrl: project.baseUrl, projectId: project.projectId,
        editorSessionId, fetchImpl: project.fetchImpl })).author_undo_frontier_sequence ?? "";
      return { project, input: { request: {
        command_schema: "storyos.command.undo-latest-author-action.request.v1",
        undo_latest_author_action_input: { expected_author_undo_frontier_sequence: frontier,
          expected_authoritative_revision_id: session.base_snapshot.authoritative_head_revision_id,
          editor_session_id: editorSessionId, ...project.binding() },
      } } };
    },
    expected: { effect: { kind: "compensated" } },
  },
  createAgentRun: {
    arrange: async () => {
      const project = await createStory(server, { title: "Smoke Run Novel", assistance: true });
      return { project, input: agentRun(project) };
    },
    expected: { effect: { kind: "admitted" } },
  },
  steerAgentRun: {
    arrange: async () => {
      const { story, runId, conversationId } = await admittedRun("Smoke Steer Novel");
      return { project: story, input: { request: {
        command_schema: "storyos.command.steer-agent-run.request.v1",
        steer_agent_run_input: { conversation_id: conversationId, author_message: { text: "Keep it short." },
          ...story.binding() },
      }, path: { runId } } };
    },
    expected: { effect: { kind: "retained" } },
  },
  pauseAgentRun: {
    arrange: async () => {
      const { story, runId } = await admittedRun("Smoke Pause Novel");
      return { project: story, input: { request: {
        command_schema: "storyos.command.pause-agent-run.request.v1", pause_agent_run_input: story.binding(),
      }, path: { runId } } };
    },
    expected: { effect: { kind: "applied", status: "paused" } },  },
  cancelAgentRun: {
    arrange: async () => {
      const { story, runId } = await admittedRun("Smoke Cancel Novel");
      return { project: story, input: { request: {
        command_schema: "storyos.command.cancel-agent-run.request.v1", cancel_agent_run_input: story.binding(),
      }, path: { runId } } };
    },
    expected: { effect: { kind: "applied", status: "cancelled" } },  },
  exportProjectArchive: {
    arrange: async () => {
      const project = await createStory(server, { title: "Smoke Archive Export Novel" });
      return { project, input: archiveExport(project) };
    },
    expected: { effect: { kind: "admitted", archive_profile: "storyos.project-export.v1" } },  },
  exportHumanReadableManuscript: {
    arrange: async () => {
      const project = await createStory(server, { title: "Smoke Readable Export Novel" });
      return { project, input: readableExport(project) };
    },
    expected: { effect: { kind: "admitted", export_profile: "storyos.readable-export.utf8-lf.v2" } },  },
};

async function checkCommand<Op extends ProjectCommandId>(operation: Op, row: CommandRow<Op>): Promise<void> {
  const { project, input } = await row.arrange();
  const anonymous = await problemOf(project.as("").send(operation, input));
  const foreign = await problemOf(project.as("session-b").send(operation, input));
  assert.deepEqual([anonymous.status, anonymous.code, foreign.status], [401, "authentication_required", 404]);
  assert.ok(!foreign.body.includes(USER_A));
  const command = project.prepare(operation, input);
  await refusesOtherSites((fetchImpl) => command.send({ fetchImpl }));
  const { response } = await command.send();
  if (operation !== "deleteProject") {
    // A repeat gives no Editor Session state (ADR 0106). A delete also removes its key.
    const { editor_session_state: _state, ...stored } = response as object & { editor_session_state?: unknown };
    assert.deepEqual((await command.send()).response, stored);
  }
  assert.partialDeepStrictEqual(response, { schema_id: RESPONSE_SCHEMA.get(operation), ...row.expected });
}

/** A row of a query, a stream, or Create Project. `call` sends the request with this fetch. */
interface ReadRow {
  call(fixture: ReadFixture, fetchImpl: typeof fetch): Promise<unknown>;
  /** The shape check of a response that has no schema ID. */
  shape?(response: unknown): void;
  /** The route needs no session (`public`) or only a session (`user`). Otherwise it is in Project Scope. */
  access?: "public" | "user";
  /** The route reads the latest Project Snapshot and answers 409 `snapshot_expired` when that Snapshot expires. */
  snapshotBound?: true;
}

const READS: Record<string, ReadRow> = {
  getProtocolProfile: {
    call: (_, fetchImpl) => bootProtectedWebClient({ baseUrl: server.baseUrl, fetchImpl }),
    shape: (boot) => assert.equal((boot as { kind: string }).kind, "protected-ready"),
    access: "public",
  },
  createProject: {
    call: async (_, fetchImpl) => {
      const key = id(freshNamespace());
      return client.createProject({ baseUrl: server.baseUrl, fetchImpl, idempotencyKey: key, request: {
        command_schema: "storyos.command.create-project.request.v1", prospective_project_id: uuidV7(),
        create_project_input: { title: "Smoke Created Novel", ...BINDING, correlation_id: id(freshNamespace()) } } });
    },
    access: "user",
  },
  listProjects: {
    call: async (_, fetchImpl) => {
      const listed = await client.listProjects({ baseUrl: server.baseUrl, fetchImpl });
      assert.equal(listed.owner_user_id, USER_A);
      return listed;
    },
    access: "user",
  },
  getProject: { call: ({ story }, fetchImpl) => client.getProject({ ...scope(story), fetchImpl }) },
  getProjectAssistance: {
    call: ({ story }, fetchImpl) => client.getProjectAssistance({ ...scope(story), fetchImpl }),
  },
  getProjectInstruction: {
    call: ({ story }, fetchImpl) => client.getProjectInstruction({ ...scope(story), fetchImpl }),
  },
  listMemoryEntries: {
    call: ({ story }, fetchImpl) => client.listMemoryEntries({ ...scope(story), fetchImpl }),
  },
  listSkills: { call: ({ story }, fetchImpl) => client.listSkills({ ...scope(story), fetchImpl }) },
  getEditorSession: {
    call: ({ story, session }, fetchImpl) => client.getEditorSession({ ...scope(story), fetchImpl,
      editorSessionId: session.editor_session.editor_session_id }),
  },
  getAgentRun: {
    call: ({ story, proposal }, fetchImpl) => client.getAgentRun({ ...scope(story), fetchImpl,
      runId: proposal.source.run_id }),
  },
  // The Run of the Proposal works no more, so the watch gives one answer and ends.
  watchAgentRun: {
    call: async ({ story, proposal }, fetchImpl) => {
      const answers: unknown[] = [];
      await client.watchAgentRun({ ...scope(story), fetchImpl, runId: proposal.source.run_id,
        onAnswer: (answer) => { answers.push(answer); } });
      assert.equal(answers.length, 1);
      return answers[0];
    },
  },
  getSubrun: {
    call: ({ story, subrunId }, fetchImpl) => client.getSubrun({ ...scope(story), fetchImpl, subrunId }),
  },
  listProjectConversations: {
    call: ({ story }, fetchImpl) => client.listProjectConversations({ ...scope(story), fetchImpl }),
  },
  getProjectConversation: {
    call: ({ story, conversationId }, fetchImpl) => client.getProjectConversation({ ...scope(story), fetchImpl,
      conversationId }),
  },
  getResearchArtifact: {
    call: ({ story, researchArtifactId }, fetchImpl) => client.getResearchArtifact({ ...scope(story), fetchImpl,
      researchArtifactId }),
  },
  getManuscriptTree: {
    call: ({ story }, fetchImpl) => client.getManuscriptTree({ ...scope(story), fetchImpl }),
    snapshotBound: true,
  },
  getChapter: {
    call: ({ story }, fetchImpl) => client.getChapter({ ...scope(story), fetchImpl,
      chapterId: story.chapterIds[0] ?? "" }),
    snapshotBound: true,
  },
  getStatistics: { call: ({ story }, fetchImpl) => client.getStatistics({ ...scope(story), fetchImpl }) },
  getProposal: {
    call: ({ story, proposal }, fetchImpl) => client.getProposal({ ...scope(story), fetchImpl,
      proposalId: proposal.proposal_id }),
  },
  listChapterOpenProposals: {
    call: ({ story }, fetchImpl) => client.listChapterOpenProposals({ ...scope(story), fetchImpl,
      chapterId: story.chapterIds[0] ?? "" }),
  },
  closeAuthorEditKey: {
    call: ({ story }, fetchImpl) => client.closeAuthorEditKey({ ...scope(story), fetchImpl, idempotencyKey: story.key(),
      request: { canonical_command_digest: { algorithm: "sha256", profile: "storyos.command.applyAuthorEdit.jcs.v1",
        value_hex_lowercase: "c".repeat(64) } } }),
  },
  closeAgentRunKey: {
    call: ({ story }, fetchImpl) => client.closeAgentRunKey({ ...scope(story), fetchImpl, idempotencyKey: story.key(),
      request: { canonical_command_digest: { algorithm: "sha256", profile: "storyos.command.createAgentRun.jcs.v1",
        value_hex_lowercase: "c".repeat(64) } } }),
  },
  getSnapshot: {
    call: ({ story, snapshotId }, fetchImpl) => client.getSnapshot({ ...scope(story), fetchImpl, snapshotId }),
  },
  activityStream: {
    call: ({ story, snapshotId }, fetchImpl) => client.activityStream({ ...scope(story), fetchImpl, snapshotId,
      protocolRelease: "storyos.public.release.1" }),
    shape: (body) => assert.equal(typeof body, "string"),
  },
  searchManuscript: {
    call: ({ story }, fetchImpl) => client.searchManuscript({ ...scope(story), fetchImpl, request: {
      schema_id: "storyos.query.manuscript-search.request.v1", selection: "manuscript", query_text: "Smoke",
      required_watermark: null } }),
  },
  readReplacementPlaces: {
    call: ({ story }, fetchImpl) => client.readReplacementPlaces({ ...scope(story), fetchImpl, request: {
      schema_id: "storyos.query.replacement-places.request.v1", source: { kind: "search", text: "Smoke", replacement: "", choices: [] } } }),
  },
  getExportOperation: {
    call: ({ story, archiveId }, fetchImpl) => client.getExportOperation({ ...scope(story), fetchImpl,
      exportId: archiveId }),
  },
  getHumanReadableManuscriptExport: {
    call: ({ story, readableId }, fetchImpl) => client.getHumanReadableManuscriptExport({ ...scope(story), fetchImpl,
      exportId: readableId }),
  },
};

function scope(story: TestProject) {
  return { baseUrl: story.baseUrl, projectId: story.projectId };
}

async function checkRead(operation: string, row: ReadRow): Promise<void> {
  const fixture = await reads();
  if (row.access !== "public") {
    const anonymous = await problemOf(row.call(fixture, server.fetch("")));
    assert.deepEqual([anonymous.status, anonymous.code], [401, "authentication_required"]);
  }
  if (row.access === undefined) {
    const foreign = await problemOf(row.call(fixture, server.fetch("session-b")));
    assert.equal(foreign.status, 404);
    assert.ok(!foreign.body.includes(USER_A));
  }
  if (STATE_CHANGING.has(operation)) await refusesOtherSites((fetchImpl) => row.call(fixture, fetchImpl));
  const response = await row.call(fixture, server.fetch());
  if (row.shape === undefined) {
    assert.equal((response as { schema_id?: string }).schema_id, RESPONSE_SCHEMA.get(operation));
  } else {
    row.shape(response);
  }
  if (row.snapshotBound === true) {
    const story = await createStory(server, { title: "Smoke Expired Novel" });
    await row.call({ ...fixture, story }, server.fetch());
    await queryStoryOSPostgres(`
      UPDATE storyos.project_snapshots SET expires_at = clock_timestamp() - interval '1 second'
       WHERE owner_user_id = '${USER_A}'::uuid AND project_id = '${story.projectId}'::uuid`);
    const expired = await problemOf(row.call({ ...fixture, story }, server.fetch()));
    assert.deepEqual([expired.status, expired.code], [409, "snapshot_expired"]);
  }
}

test("the Smoke Check table has one row for each operation of the Route Catalog", () => {
  assert.deepEqual([...Object.keys(COMMANDS), ...Object.keys(READS)].sort(),
    CATALOG.map((operation) => operation.operation_id).sort());
  assert.ok(Object.keys(COMMANDS).every((operation) => STATE_CHANGING.has(operation)));
});

for (const [operation, row] of Object.entries(COMMANDS)) {
  test(`${operation} answers`, () => checkCommand(operation as ProjectCommandId, row as CommandRow<ProjectCommandId>));
}
for (const [operation, row] of Object.entries(READS)) {
  test(`${operation} answers`, () => checkRead(operation, row));
}

test("a Chapter and a Proposal of another Project of the same User are unavailable", async () => {
  const { story, proposal } = await reads();
  const other = await createProject(server, { title: "Smoke Other Novel" });
  const of = (projectId: string) => ({ baseUrl: story.baseUrl, projectId, fetchImpl: server.fetch() });
  const named = [
    (projectId: string) => client.getChapter({ ...of(projectId), chapterId: story.chapterIds[0] ?? "" }),
    (projectId: string) => client.getProposal({ ...of(projectId), proposalId: proposal.proposal_id }),
  ];
  for (const read of named) {
    await read(story.projectId);
    assert.equal((await problemOf(read(other.projectId))).status, 404);
  }
});
