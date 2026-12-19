import { expect, it } from "vitest";

import {
  StoryOSProtocolError, type SelectionReference,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { RequestReference, RequestSnapshot } from "../../src/assistant-request-record.ts";
import {
  messageRefusal, replacedVersions, turnVersions, versionExchange, versionRefusal,
} from "../../src/assistant-versions.ts";
import { replacedAway } from "../../src/replaced-answer-candidates.ts";

// The pure rules of the versions of a turn (#2407, ADR 0137 to ADR 0139). The request record is their one writer.
const [R1, R2, R3] = ["run-1", "run-2", "run-3"];
const scope = { owner_user_id: "owner", project_id: "project" };
const turn = (fields: Partial<RequestReference>): RequestReference => ({ scope, message: "Help.", chapterId: "chapter",
  correlationId: "record", ...fields });
const snapshot = (reference: RequestReference | undefined, exitsLocked = false,
  shownSend?: RequestReference): Pick<RequestSnapshot, "reference" | "shownSend" | "exitsLocked"> =>
  ({ reference, shownSend, exitsLocked });

it.each([
  ["no 重新生成", snapshot(turn({ runId: R1 })), undefined],
  ["a 重新生成 from the click to the store of its record", snapshot(turn({ runId: R1 }), false,
    turn({ versions: [R1], versionOf: R1 })), { runIds: [R1], pending: true }],
  ["a stored 重新生成 with no answer", snapshot(turn({ versions: [R1, R2], versionOf: R2 }), true),
    { runIds: [R1, R2], pending: true }],
  ["the admission or the found Run", snapshot(turn({ runId: R3, versions: [R1, R2, R3], versionOf: R2 })),
    { runIds: [R1, R2], pending: false }],
  ["a 重新生成 whose Run the search did not find", snapshot(turn({ versions: [R1], versionOf: R1 }), false),
    undefined],
  ["a message after the admission", snapshot(turn({ runId: R2, versions: [R1, R2], versionOf: R1 }), false,
    turn({ message: "Next." })), { runIds: [R1], pending: false }],
] as const)("gives the replaced versions of %s", (_, given, expected) => {
  expect(replacedVersions(given)).toEqual(expected);
});

it("takes away only an open Block edit candidate of a replaced version", () => {
  const replaced = { runIds: [R1], pending: true };
  const proposal = (kind: string, closure: string, run_id: string) => ({ kind, closure, source: { run_id } });
  expect([proposal("block_edit", "open", R1), proposal("reversal", "open", R1), proposal("block_edit", "superseded", R1),
    proposal("block_edit", "open", R2)].map((item) => replacedAway(replaced, item))).toEqual([true, false, false, false]);
});

it("makes the record of a 重新生成 from the shown turn, with its references and with no Run", () => {
  const references: SelectionReference[] = [{ kind: "chapter_text", chapter_id: "chapter",
    base_authoritative_revision_id: "revision", coordinate_profile: "storyos.editor.utf16-code-unit.v1",
    start: { manuscript_block_id: "block", offset: 0 }, end: { manuscript_block_id: "block", offset: 2 } }];
  const { sentAt, ...exchange } = versionExchange({ ...turn({ runId: R2, versions: [R1, R2], conversationId: "c",
    references, referenceLabels: ["A"], guidance: [], referenceKeys: ["k"] }), runId: R2 });
  expect({ exchange, time: typeof sentAt }).toEqual({ time: "string", exchange: { message: "Help.",
    chapterId: "chapter", conversationId: "c", history: [], references, referenceLabels: ["A"], versions: [R1, R2],
    versionOf: R2 } });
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
