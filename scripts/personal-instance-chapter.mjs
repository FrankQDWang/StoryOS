// The writer and the reader of the restore drill of the personal instance
// (scripts/verify-personal-instance-restore.sh).
//
// write <baseUrl> <session> <text>: makes one Project with one Volume and one Chapter through the public commands,
// puts <text> into the Chapter, and prints the Project ID and the Chapter ID.
// read <baseUrl> <session> <projectId> <chapterId>: prints the text of the Chapter.
// resume <baseUrl> <session> <projectId> <chapterId> <oldText> <addition>: saves and prints the export ID.
// verify <baseUrl> <session> <projectId> <exportId> <expected>: checks the text of the export.
import {
  applyAuthorEdit, createChapter, createEditorSession, createProject, createProjectChallenge,
  createProjectCommandChallenge, createVolume, digestApplyAuthorEdit, digestCreateChapter, digestCreateEditorSession,
  digestCreateVolume, digestExportHumanReadableManuscript, exportHumanReadableManuscript, getChapter,
  getHumanReadableManuscriptExport, getProject,
} from "../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../generated/typescript/storyos-public-release-1/release-profile.mjs";

const BINDING = {
  client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
  security_policy_revision: "storyos.web-security-policy.release-1.v1",
};
const key = (suffix) => `018f0000-0000-7001-8000-0000000f${suffix}`;

function sessionFetch(baseUrl, sessionHandle) {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("origin", baseUrl);
    headers.set("cookie", `storyos_session=${sessionHandle}`);
    return fetch(input, { ...init, headers });
  };
}

/** Solves the Command Challenge of one Project command and sends the command one time. */
async function challenged(command, method, route, request, digest, idempotencyKey, send, expected = "authoritative_applied") {
  const challenge = await createProjectCommandChallenge({
    baseUrl: command.baseUrl, projectId: command.projectId, fetchImpl: command.fetchImpl,
    request: {
      method, route_template: route, command_schema: request.command_schema,
      canonical_command_digest: await digest(request), idempotency_key: idempotencyKey,
    },
  });
  const response = await send({ ...command, idempotencyKey, antiForgery: challenge.nonce, request });
  if (response.effect && response.effect.kind !== expected) {
    throw new Error(`${request.command_schema} did not apply: ${response.effect.kind}`);
  }
  return response;
}

async function write(baseUrl, fetchImpl, text) {
  const createRequest = {
    command_schema: "storyos.command.create-project.request.v1",
    create_project_input: { title: "Restore drill", ...BINDING, correlation_id: key("0001") },
    idempotency_key: key("0002"),
  };
  const projectChallenge = await createProjectChallenge({ baseUrl, request: createRequest, fetchImpl });
  const created = await createProject({
    baseUrl, fetchImpl, idempotencyKey: createRequest.idempotency_key, antiForgery: projectChallenge.nonce,
    request: {
      command_schema: createRequest.command_schema,
      prospective_project_id: projectChallenge.prospective_project_id,
      create_project_input: createRequest.create_project_input,
    },
  });
  const command = { baseUrl, fetchImpl, projectId: created.project.project_id };
  const volume = await challenged(command, "POST", "/api/v1/projects/{project_id}/volumes", {
    command_schema: "storyos.command.create-volume.request.v1",
    create_volume_input: { title: "Volume", expected_tree_revision: "1", ...BINDING, correlation_id: key("0003") },
  }, digestCreateVolume, key("0004"), createVolume);
  const chapter = await challenged(command, "POST", "/api/v1/projects/{project_id}/volumes/{volume_id}/chapters", {
    command_schema: "storyos.command.create-chapter.request.v1",
    create_chapter_input: { title: "Chapter", expected_tree_revision: "2", ...BINDING, correlation_id: key("0005") },
  }, digestCreateChapter, key("0006"), (options) => createChapter({ ...options, volumeId: volume.effect.volume_id }));
  await append(command, chapter.effect.chapter_id, text, "000");
  return `${command.projectId}\n${chapter.effect.chapter_id}\n`;
}

async function append(command, chapterId, text, prefix) {
  const session = await challenged(command, "POST", "/api/v1/projects/{project_id}/editor-sessions", {
    command_schema: "storyos.command.create-editor-session.request.v1", ...BINDING, correlation_id: key(prefix + "7"),
  }, digestCreateEditorSession, key(prefix + "8"), createEditorSession);
  const snapshot = session.base_snapshot;
  if (snapshot.chapter_id !== chapterId) {
    throw new Error("the Editor Session did not open the current Chapter");
  }
  // The drill keeps both edits in the same Block.
  const [block] = snapshot.materialized_revision.blocks;
  if (block === undefined) {
    throw new Error("the current Chapter has no Block");
  }
  const from = block.text.length;
  await challenged(command, "POST", "/api/v1/projects/{project_id}/manuscript/author-edits", {
    command_schema: "storyos.command.apply-author-edit.request.v2", ...BINDING, correlation_id: key(prefix + "9"),
    editor_session_id: session.editor_session.editor_session_id,
    chapter_id: snapshot.chapter_id,
    expected_authoritative_revision_id: snapshot.authoritative_head_revision_id,
    expected_proposal_head_revision_ids: snapshot.proposal_head_revision_ids,
    target_refs: snapshot.target_refs,
    observed_ownership_partition: snapshot.observed_ownership_partition,
    editor_contract_revision: "storyos.editor-contract.release-1.v3",
    undo_group_id: key(prefix + "a"),
    completed_intent_record_id: key(prefix + "b"),
    local_intent_sequence: "1",
    author_edit_units: [{
      normalized_primitives: [{ kind: "replace_block_selection", manuscript_block_id: block.manuscript_block_id, from,
        to: from, text }],
      selection_snapshot: { coordinate_profile: "storyos.editor.utf16-code-unit.v1", from, to: from },
    }],
  }, digestApplyAuthorEdit, key(prefix + "c"), applyAuthorEdit);
}

async function resume(command, chapterId, oldText, addition) {
  const { project } = await getProject(command);
  if (project.open.kind !== "current_chapter" || project.open.current_chapter_id !== chapterId) {
    throw new Error("the restored Project did not open at its Chapter");
  }
  await append(command, chapterId, addition, "001");
  const read = await getChapter({ ...command, chapterId });
  if (read.chapter.current_revision.body !== oldText + addition) {
    throw new Error("the saved Chapter did not keep both edits");
  }
  const result = await challenged(command, "POST", "/api/v1/projects/{project_id}/manuscript/exports", {
    command_schema: "storyos.command.export-human-readable-manuscript.request.v1",
    export_human_readable_manuscript_input: { ...BINDING, correlation_id: key("001d") },
  }, digestExportHumanReadableManuscript, key("001e"), exportHumanReadableManuscript, "admitted");
  return result.effect.export_id;
}

const [mode, baseUrl, sessionHandle, ...rest] = process.argv.slice(2);
const fetchImpl = sessionFetch(baseUrl, sessionHandle);
if (mode === "write" && rest.length === 1) {
  process.stdout.write(await write(baseUrl, fetchImpl, rest[0]));
} else if (mode === "read" && rest.length === 2) {
  const read = await getChapter({ baseUrl, fetchImpl, projectId: rest[0], chapterId: rest[1] });
  process.stdout.write(read.chapter.current_revision.body);
} else if (mode === "resume" && rest.length === 4) {
  const [projectId, chapterId, oldText, addition] = rest;
  process.stdout.write(await resume({ baseUrl, fetchImpl, projectId }, chapterId, oldText, addition));
} else if (mode === "verify" && rest.length === 3) {
  const [projectId, exportId, expected] = rest;
  const result = await getHumanReadableManuscriptExport({ baseUrl, fetchImpl, projectId, exportId });
  if (result.status !== "ready" || !result.manuscript_utf8.includes(expected)) {
    throw new Error("the export did not contain the saved Chapter");
  }
} else {
  throw new Error("usage: personal-instance-chapter.mjs write <baseUrl> <session> <text> | "
    + "read <baseUrl> <session> <projectId> <chapterId> | "
    + "resume <baseUrl> <session> <projectId> <chapterId> <oldText> <addition> | "
    + "verify <baseUrl> <session> <projectId> <exportId> <expected>");
}
