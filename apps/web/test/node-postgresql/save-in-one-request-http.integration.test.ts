// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { afterAll, test } from "vitest";

import { applyAuthorEdit, closeAuthorEditKey, digestApplyAuthorEdit, getApplyAuthorEditOutcome,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ApplyAuthorEditRequest } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { archivedTables, createStory, drainLeftoverWork, freshNamespace, id, problemCode, problemOf, serverForFile,
} from "../support/http-harness.ts";
import type { TestStory } from "../support/http-harness.ts";
import { queryStoryOSPostgres, requireStoryOSProtocolError } from "../support/node-integration.ts";

// ADR 0160: a save with no anti-forgery header gets its Command Challenge from the Server, and a close ends its key.
const server = serverForFile();
afterAll(() => drainLeftoverWork());

const CLOSED = { outcome_kind: "rejected", reason: "challenge_expired_unconsumed" };
const POLICY = "storyos.project-command-challenge-rate.author-edit.fixed-window.v1";

/** A Project with an Editor Session, and the save of `text` on its first Chapter. */
async function writer(title: string) {
  const story = await createStory(server, { title });
  const { base_snapshot: base, editor_session: session } = await story.openEditorSession();
  const save = (text: string): ApplyAuthorEditRequest => ({
    command_schema: "storyos.command.apply-author-edit.request.v2", ...story.binding(),
    editor_session_id: session.editor_session_id, chapter_id: base.chapter_id,
    expected_authoritative_revision_id: base.authoritative_head_revision_id, expected_proposal_head_revision_ids: [],
    target_refs: base.target_refs, observed_ownership_partition: "authoritative",
    editor_contract_revision: "storyos.editor-contract.release-1.v3", undo_group_id: story.key(),
    completed_intent_record_id: story.key(), local_intent_sequence: "1",
    author_edit_units: [{ normalized_primitives: [{ kind: "replace_block_selection",
      manuscript_block_id: base.materialized_revision.blocks[0]!.manuscript_block_id, from: 0, to: 0, text }],
    selection_snapshot: { coordinate_profile: "storyos.editor.utf16-code-unit.v1", from: 0, to: 0 } }],
  });
  return { story, save };
}

const scope = ({ baseUrl, projectId, fetchImpl }: TestStory) => ({ baseUrl, projectId, fetchImpl });
const send = (story: TestStory, idempotencyKey: string, request: ApplyAuthorEditRequest) =>
  applyAuthorEdit({ ...scope(story), idempotencyKey, request });
const outcome = async (story: TestStory, idempotencyKey: string) =>
  (await getApplyAuthorEditOutcome({ ...scope(story), idempotencyKey })).outcome;
const close = async (story: TestStory, idempotencyKey: string, request: ApplyAuthorEditRequest) =>
  (await closeAuthorEditKey({ ...scope(story), idempotencyKey,
    request: { canonical_command_digest: await digestApplyAuthorEdit(request) } })).outcome;
const refusal = async (response: Promise<unknown>) => {
  const { status, code } = await problemOf(response);
  return [status, code];
};

/** The rows of the save in the store. */
async function rows(story: TestStory, key: string): Promise<Record<string, unknown>> {
  const of = (table: string) => `(SELECT json_agg(row_to_json(row)) FROM storyos.${table} AS row
    WHERE project_id = '${story.projectId}'::uuid AND idempotency_key = '${key}'::uuid)`;
  return JSON.parse(await queryStoryOSPostgres(`SELECT json_build_object('challenge', ${of("project_command_challenges")},
    'key', ${of("command_idempotency")}, 'admission', ${of("author_command_admissions")},
    'issued', (SELECT sum(issued_count) FROM storyos.project_command_challenge_rate_windows
      WHERE project_id = '${story.projectId}'::uuid AND policy_revision = '${POLICY}'))::text`)) as Record<string, unknown>;
}

/** The value with each ID as its order of appearance, and with no digest and no time. */
function named(value: unknown): unknown {
  const ids = new Map<string, string>();
  return JSON.parse(JSON.stringify(value)
    .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, (uuid) =>
      ids.get(uuid) ?? ids.set(uuid, `id ${ids.size}`).get(uuid)!)
    .replace(/[0-9a-f]{64}/g, "digest")
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)/g, "time"));
}

test("a save with no header gives the Receipt, the rows, and the Export of a save with a Challenge request", async () => {
  const forms = [];
  for (const form of ["with a Challenge request", "with no header"] as const) {
    const { story, save } = await writer("One Request Novel");
    const request = save("雨落。");
    const command = form === "with no header" ? undefined : await story.challenge("applyAuthorEdit", { request });
    const key = command?.key ?? story.key();
    const again = () => command === undefined ? send(story, key, request) : command.send().then(({ response }) => response);
    const response = await again();
    assert.equal(response.effect.kind, "authoritative_applied");
    const stored = await rows(story, key);
    assert.ok(Object.values(stored).every((row) => row !== null));
    // The stored Receipt has no Session state (ADR 0106), and the second send counts nothing.
    const { editor_session_state: _state, ...receipt } = response;
    assert.deepEqual(await again(), receipt);
    assert.deepEqual(await rows(story, key), stored);
    assert.deepEqual(await outcome(story, key), { outcome_kind: "committed", response: receipt });
    assert.deepEqual(await refusal(send(story, key, save("雪落。"))), [409, "idempotency_binding_conflict"]);
    const table = await archivedTables(story);
    forms.push(named({ response, stored,
      exported: [table("author_command_admissions"), table("command_idempotency"), table("domain_receipts")] }));
  }
  assert.deepEqual(forms[1], forms[0]);
});

test("a malformed save with no header writes no row and counts nothing", async () => {
  const { story, save } = await writer("Malformed Save Novel");
  const mixed = { observed_ownership_partition: "mixed", expected_proposal_head_revision_ids: ["no-id"] };
  for (const part of [{ local_intent_sequence: "one" }, { compensated_source_sequence: "one" }, mixed,
    { author_edit_units: save("雨\0落。").author_edit_units }]) {
    const key = story.key();
    assert.equal((await problemOf(send(story, key, { ...save("雨落。"), ...part }))).status, 400, JSON.stringify(part));
    assert.deepEqual(await rows(story, key), { challenge: null, key: null, admission: null, issued: null });
  }
});

test("a close checks the Origin and the digest, refuses the late save, and gives the Receipt of a used key", async () => {
  const { story, save } = await writer("Closed Key Novel");
  const [lost, used] = [save("迟到。"), save("保存。")];
  const lostKey = story.key();
  const wrongOrigin: typeof fetch = (url, init) => {
    const headers = new Headers(init?.headers);
    headers.set("origin", "https://elsewhere.example");
    return fetch(url, { ...init, headers });
  };
  assert.deepEqual(await refusal(closeAuthorEditKey({ ...scope(story), fetchImpl: wrongOrigin, idempotencyKey: lostKey,
    request: { canonical_command_digest: await digestApplyAuthorEdit(lost) } })), [403, "request_site_refused"]);
  assert.deepEqual(await refusal(outcome(story, lostKey)), [404, "resource_unavailable"]);
  assert.deepEqual(await close(story, lostKey, lost), CLOSED);
  assert.deepEqual(await refusal(close(story, lostKey, used)), [409, "idempotency_binding_conflict"]);
  assert.deepEqual(await refusal(send(story, lostKey, lost)), [422, "challenge_invalid"]);

  const usedKey = story.key();
  const { editor_session_state: _state, ...receipt } = await send(story, usedKey, used);
  assert.deepEqual(await close(story, usedKey, used), { outcome_kind: "committed", response: receipt });
});

test("a close gives 503 when the store fails after its two steps, and the next close gives the outcome", async () => {
  const { story, save } = await writer("Failed Outcome Novel");
  const request = save("雨落。");
  const key = story.key();
  // The save stops after its Admission, and the close cannot complete it.
  await queryStoryOSPostgres(`CREATE FUNCTION storyos.test_settle_fault() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.project_id = '${story.projectId}'::uuid THEN
        RAISE EXCEPTION 'settle fault' USING ERRCODE = 'serialization_failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER test_settle_fault BEFORE INSERT ON storyos.domain_receipts
      FOR EACH ROW EXECUTE FUNCTION storyos.test_settle_fault();`);
  try {
    assert.equal((await problemOf(send(story, key, request))).status, 503);
    const before = server.stderr.length;
    assert.deepEqual(await refusal(close(story, key, request)), [503, "challenge_store_unavailable"]);
    assert.match(server.stderr.slice(before), /the store is unavailable.*40001|40001.*the store is unavailable/);
    assert.deepEqual(await refusal(outcome(story, key)), [404, "resource_unavailable"]);
  } finally {
    await queryStoryOSPostgres(`DROP TRIGGER test_settle_fault ON storyos.domain_receipts;
      DROP FUNCTION storyos.test_settle_fault();`);
  }
  assert.equal((await close(story, key, request)).outcome_kind, "committed");
});

test("a save and a close at the rate limit get the refusal of a Challenge request, and a known key goes on", async () => {
  const { story, save } = await writer("Full Window Novel");
  const known = save("第一。");
  const { key: knownKey } = await story.challenge("applyAuthorEdit", { request: known });
  const lost = save("迟到。");
  const { key: lostKey } = await story.challenge("applyAuthorEdit", { request: lost });
  // The present window and the next one, so that a new minute does not open the limit.
  await queryStoryOSPostgres(`INSERT INTO storyos.project_command_challenge_rate_windows AS windows
      (owner_user_id, project_id, client_session_generation, policy_revision, window_started_at, issued_count)
    SELECT owner_user_id, project_id, client_session_generation, policy_revision,
        to_timestamp(floor(extract(epoch FROM clock_timestamp()) / 60) * 60 + later), 120
      FROM storyos.project_command_challenge_rate_guards, (VALUES (0), (60)) AS next (later)
      WHERE project_id = '${story.projectId}'::uuid AND policy_revision = '${POLICY}'
    ON CONFLICT (owner_user_id, project_id, client_session_generation, policy_revision, window_started_at)
      DO UPDATE SET issued_count = 120`);
  const newKey = story.key();
  for (const refused of [send, close]) {
    const error = requireStoryOSProtocolError(
      await refused(story, newKey, save("第二。")).catch((reason: unknown) => reason));
    assert.deepEqual([error.status, problemCode(error)], [429, "challenge_rate_limited"]);
    assert.match(String(error.retryAfterSeconds), /^(?:[1-9]|[1-5][0-9]|60)$/);
  }
  assert.deepEqual(await refusal(outcome(story, newKey)), [404, "resource_unavailable"]);
  const { issued } = await rows(story, lostKey);
  assert.deepEqual(await close(story, lostKey, lost), CLOSED);
  assert.equal((await rows(story, lostKey)).issued, issued);
  assert.equal((await send(story, knownKey, known)).effect.kind, "authoritative_applied");
});

test("a save and a close for a Project that is not there or of another User give 404", async () => {
  const { story, save } = await writer("Missing Project Novel");
  const request = save("无处。");
  for (const target of [{ ...scope(story), projectId: id(`${freshNamespace()}01`) },
    { ...scope(story), fetchImpl: server.fetch("session-b") }]) {
    const command = { ...target, idempotencyKey: story.key() };
    assert.deepEqual(await refusal(applyAuthorEdit({ ...command, request })), [404, "resource_unavailable"]);
    assert.deepEqual(await refusal(closeAuthorEditKey({ ...command,
      request: { canonical_command_digest: await digestApplyAuthorEdit(request) } })), [404, "resource_unavailable"]);
  }
});
