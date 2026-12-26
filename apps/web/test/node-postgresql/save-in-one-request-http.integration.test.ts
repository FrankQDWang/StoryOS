// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { afterAll, test } from "vitest";

import { applyAuthorEdit, closeAuthorEditKey, digestApplyAuthorEdit, getApplyAuthorEditOutcome,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ApplyAuthorEditRequest } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { archivedTables, drainLeftoverWork, freshNamespace, id, problemOf, serverForFile,
} from "../support/http-harness.ts";
import type { TestStory } from "../support/http-harness.ts";
import { queryStoryOSPostgres } from "../support/node-integration.ts";
import { NOTHING_STORED, named, storedCommand, writer } from "../support/stored-command.ts";

// ADR 0163: a save is one transaction with no Command Challenge, and a close ends its key.
const server = serverForFile();
afterAll(() => drainLeftoverWork());

const CLOSED = { outcome_kind: "rejected", reason: "challenge_expired_unconsumed" };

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

// A page of an earlier release that is open during the upgrade sends the header (ADR 0163).
test("a save ignores the anti-forgery header, and its Admission has no Command Challenge", async () => {
  const forms = [];
  for (const header of [{ antiForgery: "0".repeat(64) }, {}]) {
    const { story, save } = await writer(server, "One Request Novel");
    const request = save("雨落。");
    const key = story.key();
    const again = () => applyAuthorEdit({ ...scope(story), idempotencyKey: key, request, ...header });
    const response = await again();
    assert.equal(response.effect.kind, "authoritative_applied");
    const stored = await storedCommand(story, key);
    assert.deepEqual([stored.challenge, stored.issued], [null, null]);
    const [admission] = stored.admission as Record<string, unknown>[];
    assert.deepEqual([admission!.challenge_consumed_at, admission!.challenge_expires_at], [null, null]);
    // The stored Receipt has no Session state (ADR 0106), and the second send writes nothing.
    const { editor_session_state: _state, ...receipt } = response;
    assert.deepEqual(await again(), receipt);
    assert.deepEqual(await storedCommand(story, key), stored);
    assert.deepEqual(await outcome(story, key), { outcome_kind: "committed", response: receipt });
    assert.deepEqual(await refusal(send(story, key, save("雪落。"))), [409, "idempotency_binding_conflict"]);
    const table = await archivedTables(story);
    forms.push(named({ response, stored,
      exported: [table("author_command_admissions"), table("command_idempotency"), table("domain_receipts")] }));
  }
  assert.deepEqual(forms[1], forms[0]);
});

test("a malformed save writes no row", async () => {
  const { story, save } = await writer(server, "Malformed Save Novel");
  const mixed = { observed_ownership_partition: "mixed", expected_proposal_head_revision_ids: ["no-id"] };
  for (const part of [{ local_intent_sequence: "one" }, { compensated_source_sequence: "one" }, mixed,
    { author_edit_units: save("雨\0落。").author_edit_units }]) {
    const key = story.key();
    assert.equal((await problemOf(send(story, key, { ...save("雨落。"), ...part }))).status, 400, JSON.stringify(part));
    assert.deepEqual(await storedCommand(story, key), NOTHING_STORED);
  }
});

// ADR 0163: these three checks are the only ones against a save of another site.
test("a save with no Origin, from another Origin, or with a form content type writes no row", async () => {
  const { story, save } = await writer(server, "Other Site Novel");
  const body = JSON.stringify(save("雨落。"));
  const json = "application/json";
  for (const [headers, answer] of [[{ "content-type": json }, [403, "request_site_refused"]],
    [{ origin: "https://elsewhere.example", "content-type": json }, [403, "request_site_refused"]],
    [{ origin: story.baseUrl, "content-type": "application/x-www-form-urlencoded" }, [415, "unsupported_content_type"]]] as const) {
    const key = story.key();
    const response = await fetch(`${story.baseUrl}/api/v1/projects/${story.projectId}/manuscript/author-edits`, { method: "POST", body,
      headers: { cookie: "storyos_session=session-a", "idempotency-key": key, ...headers } });
    assert.deepEqual([response.status, (await response.json()).code], answer);
    assert.deepEqual(await storedCommand(story, key), NOTHING_STORED);
  }
});

test("a close checks the Origin and the digest, refuses the late save, and gives the Receipt of a used key", async () => {
  const { story, save } = await writer(server, "Closed Key Novel");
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

test("a save and a close give 503 when the store fails, and the same save then applies", async () => {
  const { story, save } = await writer(server, "Failed Store Novel");
  const request = save("雨落。");
  const key = story.key();
  await queryStoryOSPostgres(`CREATE FUNCTION storyos.test_key_fault() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.project_id = '${story.projectId}'::uuid THEN
        RAISE EXCEPTION 'key fault' USING ERRCODE = 'serialization_failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER test_key_fault BEFORE INSERT ON storyos.command_idempotency
      FOR EACH ROW EXECUTE FUNCTION storyos.test_key_fault();`);
  try {
    for (const failed of [send, close]) {
      const before = server.stderr.length;
      assert.deepEqual(await refusal(failed(story, key, request)), [503, "author_edit_store_unavailable"]);
      assert.match(server.stderr.slice(before), /the store is unavailable.*40001|40001.*the store is unavailable/);
    }
  } finally {
    await queryStoryOSPostgres(`DROP TRIGGER test_key_fault ON storyos.command_idempotency;
      DROP FUNCTION storyos.test_key_fault();`);
  }
  assert.deepEqual(await storedCommand(story, key), NOTHING_STORED);
  assert.equal((await send(story, key, request)).effect.kind, "authoritative_applied");
});

test("a save and a close for a Project that is not there or of another User give 404", async () => {
  const { story, save } = await writer(server, "Missing Project Novel");
  const request = save("无处。");
  for (const target of [{ ...scope(story), projectId: id(`${freshNamespace()}01`) },
    { ...scope(story), fetchImpl: server.fetch("session-b") }]) {
    const command = { ...target, idempotencyKey: story.key() };
    assert.deepEqual(await refusal(applyAuthorEdit({ ...command, request })), [404, "resource_unavailable"]);
    assert.deepEqual(await refusal(closeAuthorEditKey({ ...command,
      request: { canonical_command_digest: await digestApplyAuthorEdit(request) } })), [404, "resource_unavailable"]);
  }
});
