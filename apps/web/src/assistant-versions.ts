import type { RequestReference, RequestSnapshot } from "./assistant-request-record.ts";
import { commandRefusalCode } from "./refused-command.ts";

// The versions of a turn (ADR 0137) and the refusals of a command: pure rules. The request record is their one writer.

export const REGENERATE_FAILED_SENTENCE = "没能重新生成，请稍后再试。";
const CONVERSATION_MOVED_SENTENCE = "这段对话有了新的消息，已显示最新内容。";
const MESSAGE_RETURNED_SENTENCE = "你的消息已放回输入框。";
const OTHER_CHAPTER_SENTENCE = "这一轮是在另一章提问的，请回到那一章后再重新生成。";
const TARGET_CHANGED_SENTENCE = "这一轮引用的段落已经改过，无法重新生成。请重新选中后发一条新消息。";
export const VERSION_READ_FAILED_SENTENCE = "无法切换到这个版本，请稍后再试。";
export const ASSISTANCE_UNAVAILABLE_SENTENCE = "写作助手当前不可用。你仍可以直接写作。";
const MESSAGE_REFUSED_SENTENCE = "本次请求未被接收。请检查当前章节和写作助手状态。";

type Versioned = Pick<RequestReference, "runId" | "conversationId" | "versions" | "versionOf">;

/** A turn has versions, and a counter, only when it has two or more. */
const hasVersions = (versions: readonly unknown[] | undefined): boolean => (versions?.length ?? 0) >= 2;

/** The Runs of the versions of a turn of a Conversation read, only when it has versions. */
export function shownVersions(versions: readonly string[] | undefined): { versions?: string[] } {
  return hasVersions(versions) ? { versions: [...versions!] } : {};
}

/** `ref` with the Run of its admission. A 重新生成 adds that Run to the versions of its turn. */
export function withRun<R extends Versioned>(ref: R, runId: string, conversationId?: string): R {
  return { ...ref, runId, ...(conversationId === undefined ? {} : { conversationId }),
    ...(ref.versionOf === undefined || ref.versions?.includes(runId) === true ? {}
      : { versions: [...ref.versions ?? [ref.versionOf], runId] }) };
}

/** The record of a 重新生成 of the shown turn: its next version with no Run, and its references (ADR 0138). */
export function versionExchange(previous: RequestReference & { runId: string }, sentAt: string)
  : Omit<RequestReference, "scope" | "correlationId"> {
  const { message, chapterId, opened, conversationId, history, references, referenceLabels, skillNames, branchedFrom }
    = previous;
  return { message, chapterId, sentAt, ...(previous.sentAt === undefined ? {} : { earlierSentAt: previous.sentAt }),
    history: history ?? [], ...(branchedFrom === undefined ? {} : { branchedFrom }),
    ...(opened === undefined ? {} : { opened }), ...(conversationId === undefined ? {} : { conversationId }),
    ...(references === undefined ? {} : { references }),
    ...(referenceLabels === undefined ? {} : { referenceLabels }), ...(skillNames === undefined ? {} : { skillNames }),
    versions: previous.versions ?? [previous.runId], versionOf: previous.runId };
}

/** The counter of a turn: its versions (`undefined` for one with no Run yet) and the shown index, or `switching`. */
export function turnVersions({ runId, versions, versionOf }: Pick<Versioned, "runId" | "versions" | "versionOf">,
  switching: string | undefined): { all: readonly (string | undefined)[]; shown: number } | undefined {
  const known = versions ?? (versionOf === undefined ? [] : [versionOf]);
  const all = versionOf !== undefined && (runId === undefined || !known.includes(runId)) ? [...known, runId] : known;
  if (!hasVersions(all)) return undefined;
  const shown = switching !== undefined && all.includes(switching) ? switching : runId;
  return { all, shown: all.indexOf(shown) };
}

/** The record of the earlier version of a 重新生成 that has no Run: the shown Run of its turn, with no new version. */
export function earlierVersion(version: RequestReference, correlationId: string): RequestReference {
  const { versionOf, versions, idempotencyKey: _key, snapshotId: _snapshot, sentAt: _click, earlierSentAt, ...rest }
    = version;
  // The earlier version has the time of its own message, not the time of the click.
  return { ...rest, correlationId, ...(earlierSentAt === undefined ? {} : { sentAt: earlierSentAt }),
    ...(versionOf === undefined ? {} : { runId: versionOf }), ...shownVersions(versions) };
}

/**
 * The versions whose candidates a 重新生成 hides from the start of its send to its outcome (ADR 0139). A 重新生成 that
 * waits for the save or for a decision hides nothing yet (#2425). After the outcome only the editor hides them, until
 * its Proposal read of the outcome answers; a record with an outcome hides nothing.
 */
export function replacedVersions({ reference, shownSend, sending, exitsLocked }:
  Pick<RequestSnapshot, "reference" | "shownSend" | "sending" | "exitsLocked">): readonly string[] | undefined {
  if (shownSend?.versionOf !== undefined) return sending ? shownSend.versions ?? [shownSend.versionOf] : undefined;
  if (reference?.versionOf === undefined || reference.runId !== undefined || !exitsLocked) return undefined;
  return reference.versions ?? [reference.versionOf];
}

/**
 * True when the outcome of a 重新生成 that hid `hidden` is an admission, whose admission closed them (ADR 0139): the
 * record after the outcome shows a new Run. A refusal, a failure, and no Run found show a Run of `hidden`.
 */
export function admittedOutcome({ reference }: Pick<RequestSnapshot, "reference">, hidden: readonly string[]): boolean {
  return reference?.runId !== undefined && !hidden.includes(reference.runId);
}

/** A refused command: its sentence, `moved` when the shown path is old, and the reads of `onRefused`. */
export type Refusal = { sentence: string; moved: boolean; reads: "skills" | "command" };

/** The refusal of a 重新生成: its earlier version shows again with the sentence. Gives `undefined` for no refusal. */
export function versionRefusal(error: unknown): Refusal | undefined {
  const code = commandRefusalCode(error);
  if (code === undefined) return undefined;
  const sentence = code === "run_has_following_turn" ? CONVERSATION_MOVED_SENTENCE
    : code === "invalid_chapter_join" ? OTHER_CHAPTER_SENTENCE
    : code === "working_target_unavailable" ? TARGET_CHANGED_SENTENCE
    : code === "assistance_unavailable" ? ASSISTANCE_UNAVAILABLE_SENTENCE
    : REGENERATE_FAILED_SENTENCE;
  return { sentence, moved: code === "run_has_following_turn",
    reads: code === "skill_selection_unavailable" ? "skills" : "command" };
}

/** The refusal of a message after the check of its Skills. Gives `undefined` for no refusal. */
export function messageRefusal(error: unknown): Refusal | undefined {
  const code = commandRefusalCode(error);
  if (code === undefined) return undefined;
  const moved = code === "run_has_following_turn";
  return { moved, reads: "command", sentence: moved ? `${CONVERSATION_MOVED_SENTENCE}${MESSAGE_RETURNED_SENTENCE}`
    : code === "assistance_unavailable" ? ASSISTANCE_UNAVAILABLE_SENTENCE : MESSAGE_REFUSED_SENTENCE };
}
