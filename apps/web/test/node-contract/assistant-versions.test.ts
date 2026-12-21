import { expect, it } from "vitest";

import {
  StoryOSProtocolError, type SelectionReference,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { RequestReference, RequestSnapshot } from "../../src/assistant-request-record.ts";
import {
  admittedOutcome, earlierVersion, messageRefusal, replacedVersions, turnVersions, versionExchange, versionRefusal,
} from "../../src/assistant-versions.ts";
import { authorEditHeads, replacedAway } from "../../src/replaced-answer-candidates.ts";

// The pure rules of the versions of a turn (#2407, ADR 0137 to ADR 0139). The request record is their one writer.
const [R1, R2, R3] = ["run-1", "run-2", "run-3"];
const scope = { owner_user_id: "owner", project_id: "project" };
const turn = (fields: Partial<RequestReference>): RequestReference => ({ scope, message: "Help.", chapterId: "chapter",
  correlationId: "record", ...fields });
const snapshot = (reference: RequestReference | undefined, exitsLocked = false,
  shownSend?: RequestReference, sending = shownSend !== undefined)
  : Pick<RequestSnapshot, "reference" | "shownSend" | "sending" | "exitsLocked"> =>
  ({ reference, shownSend, sending, exitsLocked });

it.each([
  ["no 重新生成", snapshot(turn({ runId: R1 })), undefined],
  ["a 重新生成 from the start of its send to the store of its record", snapshot(turn({ runId: R1 }), false,
    turn({ versions: [R1], versionOf: R1 })), [R1]],
  ["a 重新生成 that waits for the save or for a decision (#2425)", snapshot(turn({ runId: R1 }), false,
    turn({ versions: [R1], versionOf: R1 }), false), undefined],
  ["a stored 重新生成 with no answer", snapshot(turn({ versions: [R1, R2], versionOf: R2 }), true), [R1, R2]],
  ["the admission or the found Run", snapshot(turn({ runId: R3, versions: [R1, R2, R3], versionOf: R2 })), undefined],
  ["a 重新生成 whose Run the search did not find", snapshot(turn({ versions: [R1], versionOf: R1 }), false),
    undefined],
  ["a message after the admission", snapshot(turn({ runId: R2, versions: [R1, R2], versionOf: R1 }), false,
    turn({ message: "Next." })), undefined],
] as const)("gives the versions that %s hides", (_, given, expected) => {
  expect(replacedVersions(given)).toEqual(expected);
});

it("hides only an open Block edit candidate of a hidden version", () => {
  const proposal = (kind: string, closure: string, run_id: string) => ({ kind, closure, source: { run_id } });
  expect([proposal("block_edit", "open", R1), proposal("reversal", "open", R1), proposal("block_edit", "superseded", R1),
    proposal("block_edit", "open", R2)].map((item) => replacedAway([R1], item))).toEqual([true, false, false, false]);
  expect(replacedAway(undefined, proposal("block_edit", "open", R1))).toBe(false);
});

// The order of the outcome: the record after the outcome, and the versions that the 重新生成 hid.
it.each([
  ["the admission of a first 重新生成", turn({ runId: R2, versions: [R1, R2], versionOf: R1 }), [R1], true],
  ["a found Run", turn({ runId: R3, versions: [R1, R2, R3], versionOf: R2 }), [R1, R2], true],
  ["a refused second 重新生成 after an admitted one", turn({ runId: R2, versions: [R1, R2], versionOf: R1 }), [R1, R2],
    false],
  ["the earlier version after no Run found", turn({ runId: R1 }), [R1], false],
  ["a 重新生成 with no Run", turn({ versions: [R1], versionOf: R1 }), [R1], false],
] as const)("tells whether the outcome is an admission: %s", (_, reference, hidden, admitted) => {
  expect(admittedOutcome({ reference }, hidden)).toBe(admitted);
});

it.each([
  ["the read of a refusal", false, ["head-other", "head-replaced"]],
  ["the read of an admission", true, ["head-other"]],
] as const)("gives the Proposal heads of an Author Edit before %s answers", (_, admitted, heads) => {
  const head = (revision_id: string, run_id: string, closure = "open", resolution = "pending") => ({
    chapter_id: "chapter", closure, kind: "block_edit", revision_id, source: { run_id },
    operations: [{ resolution, reservation_state: resolution === "pending" ? "unresolved" : "resolved" }] });
  expect(authorEditHeads([head("head-replaced", R1), head("head-other", R2), head("head-closed", R2, "superseded"),
    head("head-rejected", R2, "open", "rejected"), undefined], "chapter", { hidden: [R1], admitted })).toEqual(heads);
  expect(authorEditHeads([head("head-replaced", R1)], "chapter", { hidden: undefined, admitted })).toEqual(["head-replaced"]);
});

it.each([
  ["one earlier version", [R1], R1, {}],
  ["two earlier versions", [R1, R2], R2, { versions: [R1, R2] }],
] as const)("makes the record of the earlier version of a 重新生成 with no Run, with %s", (_, versions, versionOf, shown) => {
  const version = turn({ versions: [...versions], versionOf, conversationId: "c", idempotencyKey: "key",
    snapshotId: "snapshot", referenceLabels: ["A"] });
  expect(earlierVersion(version, "earlier")).toEqual({ scope, message: "Help.", chapterId: "chapter",
    correlationId: "earlier", conversationId: "c", referenceLabels: ["A"], runId: versionOf, ...shown });
});

it("makes the record of a 重新生成 from the shown turn, with its references and with no Run", () => {
  const references: SelectionReference[] = [{ kind: "chapter_text", chapter_id: "chapter",
    base_authoritative_revision_id: "revision", coordinate_profile: "storyos.editor.utf16-code-unit.v1",
    start: { manuscript_block_id: "block", offset: 0 }, end: { manuscript_block_id: "block", offset: 2 } }];
  expect(versionExchange({ ...turn({ runId: R2, versions: [R1, R2], conversationId: "c", references,
    referenceLabels: ["A"], guidance: [], referenceKeys: ["k"] }), runId: R2 }, "2026-12-19T09:00:00.000Z")).toEqual({
    message: "Help.", chapterId: "chapter", sentAt: "2026-12-19T09:00:00.000Z", conversationId: "c", history: [],
    references, referenceLabels: ["A"], versions: [R1, R2], versionOf: R2 });
});

it.each<[string, Parameters<typeof turnVersions>[0], string | undefined, ReturnType<typeof turnVersions>]>([
  ["a settled version", { runId: R2, versions: [R1, R2] }, undefined, { all: [R1, R2], shown: 1 }],
  ["a 重新生成 with no Run", { versions: [R1, R2], versionOf: R2 }, undefined, { all: [R1, R2, undefined], shown: 2 }],
  ["a click on an arrow", { runId: R2, versions: [R1, R2] }, R1, { all: [R1, R2], shown: 0 }],
  ["a turn with one version", { runId: R1, versions: [R1] }, undefined, undefined],
])("gives the counter of %s", (_, given, switching, expected) => {
  expect(turnVersions(given, switching)).toEqual(expected);
});

const refused = (status: number, code: string) => Object.assign(new StoryOSProtocolError(), {
  code: "command_http_error", status, responseBody: JSON.stringify({ schema_id: "storyos.problem.v1", code, message: "No." }) });

it.each([
  ["run_has_following_turn", 409, { sentence: "这段对话有了新的消息，已显示最新内容。", moved: true, reads: "command" },
    { sentence: "这段对话有了新的消息，已显示最新内容。你的消息已放回输入框。", moved: true, reads: "command" }],
  ["assistance_unavailable", 422, { sentence: "写作助手当前不可用。你仍可以直接写作。", moved: false, reads: "command" },
    { sentence: "写作助手当前不可用。你仍可以直接写作。", moved: false, reads: "command" }],
  ["skill_selection_unavailable", 422, { sentence: "没能重新生成，请稍后再试。", moved: false, reads: "skills" },
    { sentence: "本次请求未被接收。请检查当前章节和写作助手状态。", moved: false, reads: "command" }],
  ["a 5xx", 503, undefined, undefined],
] as const)("classes the refusal %s of a 重新生成 and of a message", (code, status, version, message) => {
  expect([versionRefusal(refused(status, code)), messageRefusal(refused(status, code))]).toEqual([version, message]);
});
