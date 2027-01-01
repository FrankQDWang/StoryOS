// The fake Server and the workspace of the Chapter switch tests (ADR 0168). A test file that uses `openWorkspace`
// calls `useArrivalWorkspace` one time at its top.
import { afterEach, beforeEach, expect } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import cancelFixture from "../../../../generated/golden-wire/storyos-public-release-1/cancel-agent-run.json";
import steerFixture from "../../../../generated/golden-wire/storyos-public-release-1/steer-agent-run.json";
import listConversationsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-project-conversations.json";
import createRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import createChapterFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-chapter.json";
import createVolumeFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-volume.json";
import deleteChapterFixture from "../../../../generated/golden-wire/storyos-public-release-1/delete-chapter.json";
import deleteVolumeFixture from "../../../../generated/golden-wire/storyos-public-release-1/delete-volume.json";
import replaceFixture from "../../../../generated/golden-wire/storyos-public-release-1/replace-all-matches.json";
import restoreFixture from "../../../../generated/golden-wire/storyos-public-release-1/restore-manuscript-object.json";
import setCurrentChapterFixture from "../../../../generated/golden-wire/storyos-public-release-1/set-current-chapter.json";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import updateChapterFixture from "../../../../generated/golden-wire/storyos-public-release-1/update-chapter.json";
import updateVolumeFixture from "../../../../generated/golden-wire/storyos-public-release-1/update-volume.json";
import type { AgentRunStatus, AuthorEditPrimitive, FirstLine, ManuscriptBlock, ProjectConversationEntry, ReplaceAllMatchesRequest } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ProjectActivityEvent } from "../../src/editor-types.ts";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { loadStoryOSWebState } from "../../src/app.ts";
import { applyAuthorEditPrimitive } from "../../src/author-edit-primitive.ts";
import { undoClock } from "../../src/chapter-edit-history.ts";
import { pageTexts } from "../../src/unsaved-texts.ts";
import { endPage, pageFetch } from "./page-end.ts";
import { paragraphsEqual } from "../../src/manuscript-doc.ts";
import { POINTER_STAY_MS } from "../../src/chapter-copies.ts";
import { uuidV7 } from "../../src/client-identity.ts";
import { AUTHOR_EDIT_BATCH_IDLE_MS } from "../../src/author-edit-limit.ts";
import { SEARCH_PAUSE_MS } from "../../src/manuscript-search.tsx";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { focusManuscriptEnd, manuscriptBody, manuscriptEditor, manuscriptIsEditable } from "../support/manuscript-surface.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import {
  BLOCK, CHAPTER, OWNER, PROJECT, REVISION, SESSION, activityStream, chapterRevision, closeTrackedDatabases,
  createAppliedActivityEvent, createAppliedAuthorEditResponse, createBrowserScenario, deleteJournal, jsonResponse, requestHeaders,
  requireDigestValue, trackDatabase, saveDigest,
} from "./scenario.ts";
import { withoutNumber } from "../support/chapter-name.ts";

// The Arriving Chapter of a selection in the contents (ADR 0168).
export const CHAPTER_B = "018f0000-0000-7001-8000-000000000803";
export const CHAPTER_C = "018f0000-0000-7001-8000-000000000804";
export const VOLUME = "018f0000-0000-7001-8000-000000000815";
export const P = `/api/v1/projects/${PROJECT}`;
export const READ_B = `GET ${P}/chapters/${CHAPTER_B}`;
export const READ_C = `GET ${P}/chapters/${CHAPTER_C}`;
export const SWITCH = `PUT ${P}/current-chapter`;
export const AUTHOR_EDITS = `POST ${P}/manuscript/author-edits`;
export const ACTIVITY = `GET ${P}/activity`;
export const SEARCH = `POST ${P}/queries/manuscript-search`;
export const SESSION_READ = `GET ${P}/editor-sessions/${SESSION}`;
export const UNDO = `POST ${P}/author-actions/undo`;
type Replacement = ReplaceAllMatchesRequest["replace_all_matches_input"];
export const REPLACE = `POST ${P}/manuscript/replacements`;
export const RUN_START = `POST ${P}/agent-runs`;
export const openProposals = (chapterId: string) => `GET ${P}/chapters/${chapterId}/open-proposals`;
export const PROPOSAL = "018f0000-0000-7001-8000-000000000471";

/** The restore of a deleted Chapter or Volume. */
export const restoreOf = (id: string) => `POST ${P}/manuscript/objects/${id}/restorations`;
export type Text = { revision: string; title: string; body: string;
  blocks?: { manuscript_block_id: string; text: string; first_line?: FirstLine; block_kind?: "paragraph" | "heading" }[];
  firstLine?: FirstLine };
export type Primitive = { kind: string; from: number; to: number; text: string; manuscript_block_id: string;
  offset: number; new_manuscript_block_id: string; left_manuscript_block_id: string; right_manuscript_block_id: string;
  first_line?: FirstLine };
export type Timer = { callback: () => void; cleared: boolean; fired: boolean };

export async function sha256(body: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The Revision of `text`: one Block `BLOCK`, or the Blocks of `text.blocks`. */
export function revisionOf(text: Text) {
  return text.blocks === undefined ? chapterRevision(text.revision, text.body, undefined, text.firstLine)
    : { revision_id: text.revision,
    body: text.body, blocks: text.blocks.map(({ manuscript_block_id, ...rest }) => ({ manuscript_block_id, block_kind: "paragraph" as const, ...rest })) };
}

/** A search match as the Server gives it, with no text before and after the match unless `sides` gives it. */
export function searchMatch(chapterId: string, blockId: string, start: number, end: number, sides: Record<string, unknown> = {}) {
  return { chapter_id: chapterId, manuscript_block_id: blockId, start: String(start), end: String(end),
    before_text: "", before_truncated: false, after_text: "", after_truncated: false, ...sides };
}

/**
 * A fake Server with Chapters A (current), B, and C. It serves only the requests of these tests, records each request
 * with no filter, and throws on each other request. `hold(name)` holds the next request of that name until
 * `release(name)`, which releases the earliest held request of that name. `refuse` answers each request of the given names with a refusal. A switch settles a new Snapshot,
 * which the Editor Session base and the switch response name. `activity` has the events of the Activity stream. With
 * `assistance`, the writing assistant is available. With `undo`, the Editor Session has an Author Action to undo, and
 * the Server refuses the Undo, or answers it with `undoAnswer`, which can be a function that also changes the fake.
 * `lists` gives, for a Chapter, the Revision of the one open Proposal `PROPOSAL` in its
 * list. The Server does not find the Proposal itself. `effect` is the effect of each switch, which then changes nothing.
 * With `emptyAfterSwitch`, the switch response names its Chapter, and each later
 * read of the Project gives a Project with no Current Chapter. With `truncated`, each list of open suggestions is not
 * complete.
 * `answered` has each request whose response is complete. With `acceptEdits`, each Author Edit applies the primitives of
 * its units, in their order, to the text of the Current Chapter, and `editRequests` has its request.
 * With `undoEdits`, an Undo compensates the latest Author Action that no Undo compensated, as the Server does: an Author
 * Edit of `acceptEdits`, a command of the tree, or a switch. A name in `refuse` of the open
 * suggestions of a Chapter fails its read. `moveTo` changes the Current Chapter as another tab does. `switches` has the
 * expected and the new Current Chapter of each Set Current Chapter command. As the Server does, the fake refuses a command
 * whose expected Current Chapter is not the Current Chapter with the conflict `stale_current_chapter`. With
 * `lostSwitch`, the next `lostSwitch` responses of a switch do not arrive, after the fake answered each one. A repeat
 * with the same idempotency key gets the response of the first one. The Server does not get the next `unreachableSwitch`
 * switch requests. A switch to a Chapter in `conflicts` has the conflict `wrong_target_head`. With `deleteChapter`, the
 * removal of a Chapter applies as `deleteElsewhere` does, and a create of a Chapter applies with the ids of its request. As on the Server
 * (`create_chapter.rs` of `storyos-core`), the create conflicts on an earlier tree revision, and keeps the Current
 * Chapter (`CreateChapterCurrent::PreserveExisting`). `createRevisions` has the tree revision of each create, and `created` the id of each new Chapter. Each applied
 * tree command gives the next tree revision.
 * `holdAnswer(name)` holds the response of the next request of that name, after the fake answered it, until
 * `release(name)`. The responses of the next `lostUndo` Undos of `undoEdits` do not arrive. A repeat
 * with the same idempotency key gets the response of the first one. With no Chapter, the tree read has the Author Undo
 * Frontier, and only then an Undo with no Editor Session applies, to a command of the tree (ADR 0155). A name in `refuse` of an Undo, the Activity read, the Project read, or the Editor Session read
 * has no answer. `search` has the matches of each search of the manuscript scope.
 * With `sessionBases`, the fake keeps one base and one identity for each Editor Session, as the Server does: a creation
 * gives a new identity on the Current Chapter, and an applied Author Edit or switch moves only the base of its own Editor Session
 * (`crates/storyos-adapter-postgres/src/command_sequence/authoritative_revision.rs:352`). An Author Edit applies to the
 * Chapter of its request, and an Author Edit on a stale head has the conflict `stale_authoritative_head` with no Editor
 * Session state (`crates/storyos-core/src/manuscript_payload.rs:72`). `editElsewhere` is an applied edit of another
 * Editor Session. `deleteElsewhere` is a Delete Chapter of another Editor Session: when the Chapter is current, the
 * next Chapter, or else the previous one, becomes current with a new Snapshot (`successor` of
 * `crates/storyos-core/src/delete_chapter.rs`), and each base on the Chapter moves to the Current Chapter
 * (`crates/storyos-adapter-postgres/src/command_sequence/structural.rs:38`). A base keeps the last Chapter of the
 * Project. An Author Edit of a removed Chapter is refused with `target_mismatch`, or it has the conflict of a stale head.
 * With `undoEdits`, 全部替换 changes each Chapter, apart from the Blocks of `candidateBlocks`. `replacedBlock` gives the new text
 * of one Block with the count of its places, and `replacedAll` gets the Blocks that stay and gives the undo of its own state.
 * `deleteAsAction` is that removal as an Author Action of `undoEdits`. The tree read gives the removed Chapters and Volumes, and a
 * restore puts one back before the first Chapter that was after it. `deletedAt` has the time of each delete. A close of the key of a save with no answer
 * has the answer `closeAnswer`, or the proof that the save cannot apply later (ADR 0159). While `hidesOutcomes` is true, no
 * answer to a repeat of an applied save arrives.
 */
export function arrivalServer() {
  const scenario = createBrowserScenario();
  const scope = scenario.project.project_scope;
  const texts: Record<string, Text> = {
    [CHAPTER]: { revision: REVISION, title: "Chapter A", body: "Base" },
    [CHAPTER_B]: { revision: "018f0000-0000-7001-8000-000000000805", title: "Chapter B", body: "Beta" },
    [CHAPTER_C]: { revision: "018f0000-0000-7001-8000-000000000806", title: "Chapter C", body: "Gamma" },
  };
  /** The removed Chapters with their last text, the latest one last. */
  const removed = new Map<string, Text>();
  /** The ids after each removed Chapter or Volume, the latest one last. */
  const removals = new Map<string, readonly string[]>();
  const removedVolumes: { id: string; title: string }[] = [];
  const removal = (id: string, after: readonly string[]) => {
    removals.delete(id);
    removals.set(id, after);
    server.deletedAt[id] ??= new Date().toISOString();
  };
  /** The place in `ids` of a removed item that comes back. */
  const placeOf = (id: string, ids: readonly string[]) => {
    const next = ids.findIndex((each) => removals.get(id)!.includes(each));
    return next < 0 ? ids.length : next;
  };
  let current = CHAPTER;
  let treeRevision = 3;
  let snapshot = { id: scenario.session.base_snapshot.snapshot_id, position: "0" };
  const holding = new Set<string>();
  const holdingAnswers = new Set<string>();
  const held = new Map<string, (() => void)[]>();
  const wait = (name: string) => new Promise<void>((resolve) => { held.set(name, [...held.get(name) ?? [], resolve]); });
  // The body of the first try of each idempotency key of an Author Edit.
  const firstBodies = new Map<string, unknown>();
  // The idempotency keys of the Author Edit commands that the network refused.
  const editKeys = new Set<string>();
  // The idempotency keys of all Author Edit commands that the page sent.
  const sentKeys = new Set<string>();
  /** The answer of each Author Edit that the Server refused, for a repeat and for the close of its key. */
  const committed = new Map<string, unknown>();
  // The digest of the latest Author Edit.
  let editDigest: ReturnType<typeof requireDigestValue> | undefined;
  // The response of each applied switch, by its idempotency key.
  const switchReplies = new Map<string, unknown>();
  // The response of each 全部替换, by its idempotency key.
  const replaceReplies = new Map<string, object>();
  // The response of each Undo with no Editor Session, by its idempotency key.
  const undoReplies = new Map<string, Response>();
  const server = { requests: [] as string[], unexpected: [] as string[], texts, refuse: new Set<string>(),
    activity: [] as ProjectActivityEvent[], assistance: false, undo: false, undoAnswer: undefined as unknown,
    editKeys, lists: {} as Record<string, string>,
    effect: undefined as unknown, emptyAfterSwitch: false,
    answered: [] as string[], acceptEdits: false,
    /** The Chapter that refuses 全部替换, because its new text is too large. */
    tooLarge: undefined as string | undefined,
    /** The idempotency key of each send of a save, also of one with no answer. */
    saveKeys: [] as string[],
    /** The answer of each save, in place of its effect. */
    saveAnswer: undefined as (() => Response) | undefined,
    /** Changes the answer of each save on its way to the page. */
    changeAnswer: undefined as ((answer: Response) => Promise<Response>) | undefined,
    closeAnswer: undefined as ((outcome: () => Promise<Response>) => Response | Promise<Response>) | undefined,
    /** The key of each close, with the digest that it names. */
    closes: [] as { key: string; digest: unknown }[],
    /** The answers of the next `lostEdits` Author Edits do not arrive, after the Server did them. */
    lostEdits: 0, editRequests: [] as Record<string, unknown>[], truncated: false,
    /** The Server answers each Author Edit with a conflict of this reason, and the Chapter does not change. */
    editConflict: undefined as string | undefined,
    editRefusal: undefined as string | undefined, removedConflict: undefined as string | undefined, undoEdits: false,
    /** False when another action is between a letter and its undo: each save is then an ordinary edit (ADR 0150). */
    compensates: true,
    /** The Volumes after Volume A. */
    laterVolumes: [] as { id: string; title: string }[],
    deletedAt: {} as Record<string, string>,
    /** The later Volume of each Chapter that is not in the first one. */
    volumeOf: {} as Record<string, string>,
    /**
     * The text of the candidate of `operationId` before and after `primitives`, with the Revision of its Proposal now.
     * `revise` puts the text there, and gives the new Revision and its undo.
     */
    candidateEdit: undefined as undefined | ((operationId: string, primitives: readonly Primitive[]) => Promise<{
      before: string; after: string; head: string; revise: () => { revision: string; back: () => void } }>),
    /** The Blocks of Chapter A with an open candidate. */
    candidateBlocks: async (): Promise<string[]> => [],
    replacedBlock: ({ source }: Replacement, _chapterId: string, { text }: { manuscript_block_id: string; text: string }): readonly [string, number] =>
      source.kind === "search" ? [text.replaceAll(source.text, () => source.replacement), text.split(source.text).length - 1] : [text, 0],
    replacedAll: (_request: Replacement, _kept: readonly string[]): (() => void) => () => {},
    /** The state of the Editor Session, as the answer of an applied command has it. */
    sessionState: () => stateFor(undefined),
    stateOf: (id: string) => stateFor(id),
    run: undefined as ({ run_id: string; status: AgentRunStatus } & Record<string, unknown>) | undefined, switches: [] as string[][],
    lostUndo: 0, undoKeys: [] as string[], undoInputs: [] as Record<string, unknown>[],
    lostSwitch: 0, unreachableSwitch: 0, conflicts: new Set<string>(), deleteChapter: false, createRevisions: [] as string[], created: [] as string[],
    // Another browser deleted the Project (ADR 0120): the list does not name it, and each route of it gives 404.
    deleted: false,
    // The other Projects of the list read, and the list reads that `refuse` refused.
    refusedLists: 0,
    volumeTitle: "Volume A",
    // The title, the revision, and the default first line of the paragraphs of the Project, which the Project read and
    // the list give (ADR 0126).
    projectTitle: "Project A",
    projectRevision: 1,
    firstLine: "indented" as FirstLine,
    otherProjects: [] as { project_scope: { owner_user_id: string; project_id: string }; title: string;
      revision: string; open: { kind: "empty" }; archived: boolean }[],
    /** The Conversations of the Project, the newest first. */
    conversations: [] as ProjectConversationEntry[],
    acceptRuns: false, admitRuns: false, watch: runWatchFake(),
    /** The identity of each next Run that `admitRuns` admits. With no item, the Run is `RUN`. */
    runIds: [] as string[],
    /** The Runs before the last one that `admitRuns` admitted. */
    earlierRuns: new Map<string, { run_id: string; status: AgentRunStatus } & Record<string, unknown>>(),
    /** The answer of each next 停止 that is not the one of a Server that gets it and can do it. */
    cancelAnswers: [] as ("lost" | "refused")[],
    /** The Proposals of Chapter A, with their Revisions, that an Undo of an Acceptance made. */
    derived: [] as (readonly [proposalId: string, revisionId: string, chapterId?: string])[],
    /** The answer of an Acceptance has no state of the Editor Session, so the page opens the Project again. */
    noSessionState: false,
    /** An open card of another Proposal has the paragraph, so the Undo of a Rejection gives no card. */
    reserved: false,
    listedProposal: PROPOSAL, sessionBases: false, hidesOutcomes: false,
    search: [searchMatch(CHAPTER_B, BLOCK, 0, 4)],
    // The query of each search, and the completeness of its answer.
    searchQueries: [] as string[], searchCompleteness: "complete" as "complete" | "truncated",
    runRequests: [] as { body: Record<string, unknown>; answered: string[] }[],
    /** The answer to each read of an Editor Session. */
    sessionAnswer: undefined as (() => Response) | undefined,
    /** More routes of a test, as the settings card needs. */
    routes: new Map<string, (init: RequestInit | undefined) => Response | Promise<Response>>(),
    /** The requests that get no answer, also not later: the Server can drop the work of a request that the page ended. */
    silent: undefined as ((name: string) => boolean) | undefined,
    /** The requests whose answers wait until `releaseAll`. */
    holdsAnswers: undefined as ((name: string) => boolean) | undefined,
    releaseAll() {
      server.holdsAnswers = undefined;
      for (const waits of held.values()) for (const go of waits.splice(0)) go();
    },
    hold(name: string) { holding.add(name); },
    holdAnswer(name: string) { holdingAnswers.add(name); },
    /** The Project has no Chapter. */
    removeChapters() {
      for (const id of Object.keys(texts)) Reflect.deleteProperty(texts, id);
      empty = true;
    },
    /** The Editor Session gets a new base Snapshot with no other change. */
    moveSnapshot() { snapshot = { id: uuidV7(crypto), position: String(Number(snapshot.position) + 1) }; },
    /** Another tab makes `chapterId` the Current Chapter. */
    moveTo(chapterId: string) { current = chapterId; },
    currentChapter: () => current,
    /**
     * The readable manuscript of the state now in the profile v3, as `render_readable_manuscript` and
     * `readable_chapter_body` of `crates/storyos-core/src/readable_export.rs` make it: each Chapter, or only
     * `chapterIds`. A paragraph that is not empty starts with two U+3000 when its first line, or the default of the
     * Project, is indented.
     */
    manuscript: (chapterIds?: readonly string[]) => `${server.volumeTitle}${Object.entries(texts)
      .filter(([id]) => chapterIds?.includes(id) ?? true)
      .map(([, text]) => `\n\n${text.title}\n\n${(text.blocks ?? [{ text: text.body, first_line: text.firstLine }])
        .map((block) => block.text !== "" && (block.first_line ?? server.firstLine) === "indented"
          ? `\u3000\u3000${block.text}` : block.text).join("\n")}`).join("")}\n`,
    /** `lines` has the text of each Block after it, or the last Block gets one more letter. */
    editElsewhere(chapterId: string, lines?: readonly string[]) {
      const { blocks, body } = texts[chapterId]!;
      const after = lines ?? `${body}~`.split("\n");
      texts[chapterId] = { ...texts[chapterId]!, revision: uuidV7(crypto), body: after.join("\n"), ...blocks === undefined ? {}
        : { blocks: blocks.map((block, index) => ({ ...block, text: after[index]! })) } };
      snapshot = { id: uuidV7(crypto), position: String(Number(snapshot.position) + 1) };
    },
    /** The page will not know the Revision after `head`, so an edit of `head` gets a conflict and is no unexpected request. */
    leavesHead(head: string) { earlierHeads.add(head); },
    /**
     * Another tab puts `text` before the text of a candidate, or a Run puts it in the place of `replaced`. An edit of the
     * Revision from before it then conflicts.
     */
    async editCandidateElsewhere(operationId: string, text: string, replaced = "") {
      const { head, revise } = await server.candidateEdit!(operationId,
        [{ kind: "replace_selection", from: 0, to: replaced.length, text } as Primitive]);
      earlierHeads.add(head);
      return { head, revision: revise().revision };
    },
    /**
     * An Author Action that is no edit of the Chapter, over the text `prior` of the Current Chapter. `back` is its undo.
     * The Undo of an Acceptance has a Revision, and the Undo of a command of the tree has only a commit. A `plain` action
     * is a Withdrawal, a Rejection, or an edit of a candidate, and its Undo has none of the two (`UndoRecords` of
     * `crates/storyos-server/src/undo_latest_author_action.rs`). It has a Proposal Revision, but the Undo of a
     * Rejection whose card cannot come back has none: then `back` gives "no_card".
     */
    act(act: "tree" | "acceptance" | "plain" | "barrier" | "replace", back?: () => unknown, prior = texts[current]!): string {
      actions.push({ sequence: String(nextAction()), prior, act, ...back === undefined ? {} : { back },
        ...act === "tree" || act === "barrier" || act === "replace" ? {} : { chapter: current } });
      return actions.at(-1)!.sequence;
    },
    /** Another tab does a command of the tree that the tree of this fake does not show. */
    treeElsewhere() { treeRevision += 1; server.act("tree"); },
    /** Another tab takes the latest action of the tree back. */
    undoElsewhere() { actions.pop()!.back!(); treeRevision += 1; },
    /** The base of the Editor Session `id` moves to its Chapter now, as at a command of that Session. */
    moveBase(id: string) {
      const base = bases.get(id);
      if (base === undefined) return;
      bases.set(id, { ...base, text: { ...texts[base.chapter]! }, snapshot: snapshot.id, position: snapshot.position });
    },
    deleteElsewhere(chapterId: string) {
      // A repeat of the same delete changes nothing.
      if (texts[chapterId] === undefined) return;
      const order = Object.keys(texts);
      const at = order.indexOf(chapterId);
      removed.delete(chapterId);
      removed.set(chapterId, texts[chapterId]!);
      removal(chapterId, order.slice(at + 1));
      Reflect.deleteProperty(texts, chapterId);
      if (current === chapterId) current = order[at + 1] ?? order[at - 1] ?? Object.keys(texts)[0]!;
      snapshot = { id: uuidV7(crypto), position: String(Number(snapshot.position) + 1) };
      for (const [id, base] of bases) {
        if (base.chapter === chapterId && order.length > 1) {
          bases.set(id, { ...base, chapter: current, text: { ...texts[current]! }, snapshot: uuidV7(crypto),
            position: snapshot.position });
        }
      }
    },
    deleteAsAction(chapterId: string) {
      const [prior, entries] = [current, Object.entries(texts)];
      const author_action_sequence = treeAction(() => {
        order(entries.map(([id, text]) => [id, texts[id] ?? text]));
        // As the Server does, only in place of the Chapter that the removal opened.
        if (current === opened) current = prior;
      });
      server.deleteElsewhere(chapterId);
      const opened = current;
      treeRevision += 1;
      return author_action_sequence;
    },
    /** The Server has the Editor Session `id` with this base, and the Chapter has the text of the base. No save of `keys` arrived. */
    adoptSession(id: string, base: { chapter_id: string; snapshot_id: string; project_activity_position: string;
      materialized_revision: { revision_id: string; body: string; blocks: ManuscriptBlock[] } }, keys: readonly string[]) {
      for (const key of keys) sentKeys.add(key);
      const { revision_id: revision, body, blocks } = base.materialized_revision;
      const text = texts[base.chapter_id] = { ...texts[base.chapter_id]!, revision, body, blocks };
      snapshot = { id: base.snapshot_id, position: base.project_activity_position };
      bases.set(id, { chapter: base.chapter_id, text: { ...text }, snapshot: snapshot.id, position: snapshot.position });
    },
    /** The Editor Sessions of `sessionBases` that the Server no longer has. */
    closedSessions: new Set<string>(),
    /** The identity of each Editor Session, in the order of creation. */
    sessionIds: () => [...bases.keys()],
    isHeld(name: string) { return (held.get(name)?.length ?? 0) > 0; },
    release(name: string) { held.get(name)?.shift()?.(); },
    releaseLast(name: string) { held.get(name)?.pop()?.(); } };
  /** As the Server gives it, the latest Author Action that no Undo compensated (`crates/storyos-adapter-postgres/src/editor_session.rs`). */
  const undoFrontier = () => {
    const frontier = actions.at(-1)?.sequence ?? (server.undo ? "1" : undefined);
    const chapter = actions.at(-1)?.chapter;
    return { ...frontier === undefined ? {} : { author_undo_frontier_sequence: frontier },
      ...chapter === undefined ? {} : { author_undo_frontier_chapter_id: chapter } };
  };
  const session = async () => {
    const [chapterId, text] = texts[current] === undefined ? [...removed].at(-1)! : [current, texts[current]!] as const;
    const base = { ...scenario.session.base_snapshot, chapter_id: chapterId, authoritative_head_revision_id: text.revision,
      target_refs: [`manuscript:${chapterId}`], materialized_revision: revisionOf(text),
      materialized_payload_digest: { ...scenario.session.base_snapshot.materialized_payload_digest,
        value_hex_lowercase: await sha256(text.body) } };
    return { ...scenario.session, ...undoFrontier(), base_snapshot: { ...base, snapshot_id: snapshot.id, project_activity_position: snapshot.position } };
  };
  const bases = new Map<string, { chapter: string; text: Text; snapshot: string; position: string; frontier?: string }>();
  /** The Author Actions of `acceptEdits` that no Undo compensated, with the text of the Chapter before each one. */
  const actions: { sequence: string; prior: Text; act?: "tree" | "acceptance" | "plain" | "barrier" | "replace"; back?: () => unknown;
    chapter?: string; candidate?: { operation: string; before: string } }[] = [];
  // As on the Server, a later Author Action has a higher number, also after a rename, which keeps the base.
  let lastAction = 0;
  const nextAction = () => { lastAction = Math.max(lastAction, Number(snapshot.position)) + 1; return lastAction; };
  /** The state of the Editor Session `id` of `sessionBases`. */
  const stateOf = async (id: string) => {
    const base = bases.get(id)!;
    return { ...scenario.session, editor_session: { ...scenario.session.editor_session, editor_session_id: id },
      // An edit of `sessionBases` is no entry of `actions`.
      ...actions.length === 0 && base.frontier !== undefined ? { author_undo_frontier_sequence: base.frontier } : undoFrontier(),
      base_snapshot: { ...scenario.session.base_snapshot, snapshot_id: base.snapshot, chapter_id: base.chapter,
        project_activity_position: base.position, authoritative_head_revision_id: base.text.revision,
        target_refs: [`manuscript:${base.chapter}`], materialized_revision: revisionOf(base.text),
        materialized_payload_digest: { ...scenario.session.base_snapshot.materialized_payload_digest,
          value_hex_lowercase: await sha256(base.text.body) } } };
  };
  /** The state of the Editor Session `id`, as an answer has it. */
  const stateFor = async (id: string | undefined) => {
    const { schema_id: _schema, correlation_id: _correlation, project_scope: _scope, ...state }
      = id !== undefined && bases.has(id) ? await stateOf(id) : await session();
    return state;
  };
  /** The first answer to an Undo, or to a save of a candidate, has the state of its Editor Session (ADR 0106). */
  const withState = async (response: Response, id: string | undefined): Promise<Response> => jsonResponse({
    ...await response.json() as object,
    ...id === undefined || Object.keys(texts).length === 0 ? {} : { editor_session_state: await stateFor(id) } });
  /** The Chapters of the tree in this order. */
  const order = (entries: readonly (readonly [string, Text])[]) => {
    for (const id of Object.keys(texts)) Reflect.deleteProperty(texts, id);
    Object.assign(texts, Object.fromEntries(entries));
  };
  const chaptersOf = (volumeId: string | undefined) => Object.keys(texts).filter((id) => server.volumeOf[id] === volumeId)
    .map((id, index) => ({ chapter_id: id, title: texts[id]!.title, order: String(index + 1) }));
  /** With `undoEdits`, a command of the tree is an Author Action, and its Undo gives the Chapters from before it. */
  const treeAction = (back?: () => void) => {
    if (!server.undoEdits) return null;
    const [before, prior] = [Object.entries(texts), current];
    return server.act("tree", back ?? (() => {
      order(before.map(([id, text]) => [id, texts[id] ?? text]));
      // The Undo of a creation opens the Chapter from before it.
      if (texts[current] === undefined) current = prior;
    }));
  };
  /** The page does not see a fault of its request as "no network". */
  const apply = (blocks: ManuscriptBlock[], primitives: readonly Primitive[]) => {
    for (const primitive of primitives) {
      try { applyAuthorEditPrimitive(blocks, primitive as AuthorEditPrimitive); } catch (error) {
        server.unexpected.push(`${AUTHOR_EDITS} of ${JSON.stringify(primitive)}`);
        throw error;
      }
    }
  };
  /** Each replacement is in the text of the candidate. */
  const inText = (text: string, primitives: readonly Primitive[]) => {
    let { length } = text;
    for (const { from, to, text: put } of primitives) {
      if (from < 0 || to < from || to > length) server.unexpected.push(`${AUTHOR_EDITS} of ${from} to ${to} in ${length} characters`);
      length += put.length - (to - from);
    }
  };
  /** Each Revision of a candidate that another tab changed (`crates/storyos-core/src/manuscript_payload.rs:101`). */
  const earlierHeads = new Set<string>();
  /** The answer of an Author Edit on an earlier Chapter Head than `head`, or of a conflict with another `reason`. */
  const staleHead = (request: Record<string, unknown>, init: RequestInit | undefined, head: string,
    reason = "stale_authoritative_head") => {
    const answer = createAppliedAuthorEditResponse({ request, priorRevisionId: head, commandDigest: editDigest!,
      idempotencyKey: requestHeaders(init).get("idempotency-key") ?? "" });
    return jsonResponse({ ...answer, schema_id: "storyos.command.apply-author-edit.response.v3",
      editor_session_state: null,
      effect: { kind: "conflicted", reason, current_authoritative_revision_id: head },
      receipt: { ...answer.receipt, result: "conflicted", expected_heads: [request.expected_authoritative_revision_id],
        prior_heads: [head], resulting_heads: [head], authoritative_revision_ids: [], authoritative_commit_ids: [],
        author_action_sequence: null } });
  };
  // With `emptyAfterSwitch`, the Project becomes empty after the response of the switch.
  let empty = false;
  const open = () => empty || Object.keys(texts).length === 0 ? { kind: "empty" as const }
    : { kind: "current_chapter" as const, current_chapter_id: current };
  const answer = async (name: string, init: RequestInit | undefined): Promise<Response> => {
    if (name === "GET /api/v1/protocol") return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
    if (name === "GET /api/v1/projects") {
      if (server.refuse.has(name)) {
        server.refusedLists += 1;
        throw new TypeError("Failed to fetch");
      }
      return jsonResponse({ schema_id: "storyos.query.project-list.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000000013", owner_user_id: OWNER,
        projects: server.deleted ? [] : [{ project_scope: scope, title: server.projectTitle,
          revision: String(server.projectRevision), open: open(),
          archived: false },
          ...server.otherProjects] });
    }
    const sessionRead = [...bases.keys()].find((id) => name === `GET ${P}/editor-sessions/${id}`);
    if (server.deleted) {
      if (![`GET ${P}`, `GET ${P}/chapters/${current}`, ACTIVITY, AUTHOR_EDITS, SESSION_READ].includes(name) && sessionRead === undefined) {
        server.unexpected.push(name);
        throw new Error(`unexpected request: ${name}`);
      }
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404);
    }
    if (name === `GET ${P}` && server.refuse.has(name)) throw new TypeError("Failed to fetch");
    if (name === `GET ${P}`) {
      return jsonResponse({ ...scenario.project,
        project: { ...scenario.project.project, title: server.projectTitle, open: open() },
        revision: String(server.projectRevision), paragraph_first_line: server.firstLine });
    }
    const chapterId = Object.keys(texts).find((id) => name === `GET ${P}/chapters/${id}`);
    if (chapterId !== undefined) {
      if (server.refuse.has(name)) {
        return jsonResponse({ schema_id: "storyos.problem.v1", code: "snapshot_expired",
          message: "The Snapshot is no longer available." }, 409);
      }
      const text = texts[chapterId]!;
      return jsonResponse({ ...scenario.chapter, project_activity_position: snapshot.position,
        chapter: { chapter_id: chapterId, title: text.title, current_revision: revisionOf(text) } });
    }
    // The Server does not find a deleted Chapter.
    if ([...removed.keys()].some((id) => texts[id] === undefined
      && (name === `GET ${P}/chapters/${id}` || name === openProposals(id)))) {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404);
    }
    const listed = server.routes.has(name) ? undefined : Object.keys(texts).find((id) => name === openProposals(id));
    if (listed !== undefined && server.refuse.has(name)) {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404);
    }
    if (listed !== undefined) {
      return jsonResponse({ schema_id: "storyos.query.chapter-open-proposals.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000000c71", project_scope: scope, chapter_id: listed,
        completeness: server.truncated ? "truncated" : "complete", proposals: [
          ...server.lists[listed] === undefined ? [] : [[server.listedProposal, server.lists[listed]!] as const],
          ...server.derived.filter(([, , chapter = CHAPTER]) => chapter === listed)].map(([proposal_id, revision_id]) => ({ kind: "block_edit", proposal_id,
          revision_id, source: { kind: "agent_run_decision",
            run_id: "018f0000-0000-7001-8000-000000000472", decision_id: "018f0000-0000-7001-8000-000000000473" } })) });
    }
    if (name === `GET ${P}/proposals/${PROPOSAL}` && !server.routes.has(name)
      && (Object.keys(server.lists).length > 0 || server.run !== undefined)) {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404);
    }
    if (name === `GET ${P}/manuscript/tree`) {
      if (server.refuse.has(name)) throw new TypeError("Failed to fetch");
      const next = (id: string) => removals.get(id)![0];
      const gone = [...removals.keys()].reverse();
      const chapters = gone.filter((id) => removed.has(id) && texts[id] === undefined).map((id) => ({ chapter_id: id,
        volume_id: server.volumeOf[id] ?? VOLUME, title: removed.get(id)!.title, character_count: String(removed.get(id)!.body.replaceAll("\n", "").length),
        deleted_at: server.deletedAt[id]!, ...next(id) === undefined ? {} : { next_chapter_id: next(id) } }));
      const volumes = gone.flatMap((id) => removedVolumes.filter((volume) => volume.id === id)).map(({ id, title }) => ({ volume_id: id, title,
        ...next(id) === undefined ? {} : { next_volume_id: next(id) } }));
      return jsonResponse({ schema_id: "storyos.query.manuscript-tree.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000000014", project_scope: scope, tree_revision: String(treeRevision),
        snapshot: { snapshot_id: "018f0000-0000-7001-8000-000000000032", project_scope: scope },
        ...open().kind === "empty" && server.undoEdits && actions.length > 0
          ? { author_undo_frontier_sequence: actions.at(-1)!.sequence } : {},
        volumes: [{ volume_id: VOLUME, title: server.volumeTitle, order: "1", chapters: chaptersOf(undefined) },
        ...server.laterVolumes.map(({ id, title }, index) => ({ volume_id: id, title, order: String(index + 2),
          chapters: chaptersOf(id) }))], ...chapters.length + volumes.length === 0 ? {} : { deleted: { chapters, volumes } } });
    }
    if (name === AUTHOR_EDITS) {
      server.saveKeys.push(requestHeaders(init).get("idempotency-key") ?? "");
      editDigest = await saveDigest(init);
    }
    // With no network, the Author Edit command fails.
    if (name === AUTHOR_EDITS && server.refuse.has(name)) {
      editKeys.add(new Headers(init?.headers).get("idempotency-key") ?? "");
      throw new TypeError("Failed to fetch");
    }
    if (name === AUTHOR_EDITS && server.saveAnswer !== undefined) return server.saveAnswer();
    // As the Server does, a save whose key has an answer gets that answer again, with no state of the Editor Session.
    const stored = name !== AUTHOR_EDITS ? undefined
      : committed.get(server.saveKeys.at(-1) ?? "") as object | undefined;
    if (stored !== undefined && server.hidesOutcomes) throw new TypeError("Failed to fetch");
    if (stored !== undefined) return jsonResponse({ ...stored, editor_session_state: null });
    // A close changes no key that has an answer (`close_key` of `idempotency_key.rs`).
    if (name === AUTHOR_EDITS && server.closes.some(({ key }) => key === server.saveKeys.at(-1))) {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "command_not_applied",
        message: "The command did not apply." }, 422);
    }
    // The admission of a new key needs an open Editor Session (`crates/storyos-adapter-postgres/src/author_edit/reads.rs`).
    if (name === AUTHOR_EDITS && server.closedSessions.has((JSON.parse(String(init?.body)) as { editor_session_id: string }).editor_session_id)) {
      return jsonResponse(BINDING_CONFLICT, 409);
    }
    const closing = [...sentKeys].find((key) => name === `POST ${P}/manuscript/author-edit-outcomes/${key}/close`);
    if (closing !== undefined) {
      const read = async () => {
        server.closes.push({ key: closing, digest: (JSON.parse(String(init?.body)) as Record<string, unknown>).canonical_command_digest });
        const outcome = committed.has(closing)
          ? { outcome_kind: "committed", response: committed.get(closing) }
          : { outcome_kind: "rejected", reason: "key_closed" };
        return jsonResponse({ schema_id: "storyos.command.close-author-edit-key.response.v2",
          correlation_id: "018f0000-0000-7001-8000-000000199405", project_scope: scope, outcome });
      };
      return server.closeAnswer === undefined ? read() : server.closeAnswer(read);
    }
    if (name === `POST ${P}/editor-sessions` && server.refuse.has(name)) throw new TypeError("Failed to fetch");
    if (name === `POST ${P}/editor-sessions` && server.sessionBases) {
      const id = uuidV7(crypto);
      bases.set(id, { chapter: current, text: { ...texts[current]! }, snapshot: uuidV7(crypto),
        position: snapshot.position });
      return jsonResponse(await stateOf(id));
    }
    if ((sessionRead !== undefined || name === SESSION_READ) && server.sessionAnswer !== undefined) return server.sessionAnswer();
    if (sessionRead !== undefined && server.refuse.has(name)) throw new TypeError("Failed to fetch");
    if (sessionRead !== undefined && server.closedSessions.has(sessionRead)) {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404);
    }
    if (sessionRead !== undefined) {
      return jsonResponse({ ...await stateOf(sessionRead), schema_id: "storyos.query.editor-session.response.v2" });
    }
    if (name === `POST ${P}/editor-sessions`) return jsonResponse(await session());
    if (name === UNDO && server.undo && server.undoAnswer !== undefined) {
      return jsonResponse(typeof server.undoAnswer === "function" ? server.undoAnswer() : server.undoAnswer);
    }
    if (name === UNDO && server.undoEdits) {
      const request = JSON.parse(String(init?.body)) as { correlation_id: string;
        undo_latest_author_action_input: { expected_author_undo_frontier_sequence: string } };
      const action = actions.at(-1)!;
      const latest = actions.at(-1)?.sequence ?? null;
      // An Undo that changes nothing has no Revision, no commit, and no Author Action.
      const unchanged = (result: "refused" | "conflicted", effect: object) => jsonResponse({ ...undoFixture,
        project: { ...undoFixture.project, open: open() }, effect,
        receipt: { ...undoFixture.receipt, result, author_action_sequence: null, authoritative_revision_ids: [],
          authoritative_commit_ids: [] } });
      if (open().kind !== "empty" && !("editor_session_id" in request.undo_latest_author_action_input)) {
        return unchanged("refused", { kind: "unavailable", reason: "editor_session_required" });
      }
      if (request.undo_latest_author_action_input.expected_author_undo_frontier_sequence !== latest) {
        return unchanged("conflicted",
          { kind: "conflicted", reason: "frontier_mismatch", current_author_undo_frontier_sequence: latest });
      }
      if (action.act === "barrier") return unchanged("refused", { kind: "unavailable", reason: "barrier" });
      if (open().kind === "empty" && action.act !== "tree") {
        return unchanged("conflicted", { kind: "conflicted", reason: "wrong_target_head" });
      }
      actions.pop();
      const shown = current;
      const back = action.back?.();
      if (current !== shown) server.moveSnapshot();
      const author_undo_frontier_sequence = actions.at(-1)?.sequence ?? null;
      if (action.act === "replace") {
        const { authoritative_revision: _none, authoritative_commit_id: _commit, ...effect } = undoFixture.effect;
        server.moveBase(String((request.undo_latest_author_action_input as { editor_session_id?: string }).editor_session_id));
        // Its commits are only in the receipt.
        return jsonResponse({ ...undoFixture, project: { ...undoFixture.project, open: open() },
          receipt: { ...undoFixture.receipt, ...back as object },
          effect: { ...effect, author_undo_frontier_sequence, source_sequence: action.sequence } });
      }
      if (action.act === "tree" || action.act === "plain") {
        const { authoritative_revision: _none, authoritative_commit_id: commit, ...effect } = undoFixture.effect;
        const tree = action.act === "tree";
        if (tree) treeRevision += 1;
        return jsonResponse({ ...undoFixture, project: { ...undoFixture.project, open: open() },
          ...tree || back === "no_card" ? {} : { proposal_revision_id: typeof back === "string" ? back : "018f0000-0000-7001-8000-000000256301" },
          receipt: { ...undoFixture.receipt, authoritative_revision_ids: [], ...tree ? {} : { authoritative_commit_ids: [] } },
          effect: { ...effect, ...tree ? { authoritative_commit_id: commit } : {}, author_undo_frontier_sequence, source_sequence: action.sequence } });
      }
      const prior = texts[current]!.revision;
      const revision = `018f0000-0000-7001-8000-00000000097${actions.length}`;
      texts[current] = { ...action.prior, revision };
      const position = String(nextAction());
      snapshot = { id: `018f0000-0000-7001-8000-00000000098${actions.length}`, position };
      server.moveBase(String((request.undo_latest_author_action_input as { editor_session_id?: string }).editor_session_id));
      return jsonResponse({ ...undoFixture, correlation_id: request.correlation_id, project_scope: scope,
        ...action.act === "acceptance" ? { proposal_id: typeof back === "string" ? back : PROPOSAL,
          proposal_revision_id: server.derived.find(([id]) => id === back)?.[1] ?? server.lists[current] } : {},
        project: { ...undoFixture.project, open: { kind: "current_chapter", current_chapter_id: current } },
        receipt: { ...undoFixture.receipt, project_scope: scope, idempotency_key: requestHeaders(init)
          .get("idempotency-key") ?? "", expected_heads: [prior], prior_heads: [prior], resulting_heads: [revision],
          authoritative_revision_ids: [revision], author_action_sequence: position },
        effect: { ...undoFixture.effect, authoritative_revision: revisionOf(texts[current]!),
          author_undo_frontier_sequence, author_action_sequence: position, project_activity_position: position,
          source_sequence: action.sequence } });
    }
    if (name === UNDO && server.undo) {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404);
    }
    if (name === SESSION_READ && server.refuse.has(name)) throw new TypeError("Failed to fetch");
    if (name === SESSION_READ) {
      return jsonResponse({ ...await session(), schema_id: "storyos.query.editor-session.response.v2" });
    }
    if (name === ACTIVITY && server.routes.has(name)) return server.routes.get(name)!(init);
    if (name === ACTIVITY && server.refuse.has(name)) throw new TypeError("Failed to fetch");
    // As the Server does, the read gives each event after the position of its cursor, or after the Snapshot
    // (`crates/storyos-server/src/snapshot.rs:73-83`).
    if (name === ACTIVITY) return activityStream(server.activity, init);
    if (name === SEARCH && (JSON.parse(String(init?.body)) as { selection?: string }).selection === "manuscript") {
      server.searchQueries.push((JSON.parse(String(init?.body)) as { query_text: string }).query_text);
      if (server.refuse.has(name)) throw new TypeError("Failed to fetch");
      return jsonResponse({ schema_id: "storyos.query.manuscript-search.response.v1",
        completeness: server.searchCompleteness,
        items: server.search, lag: "0", projection_watermark: "1",
        source_snapshot: { snapshot_id: "018f0000-0000-7001-8000-000000000032", project_scope: scope } });
    }
    // With `editRefusal`, the Server refuses each Author Edit with this reason, and the Chapter does not change.
    const edited = name === AUTHOR_EDITS
      ? JSON.parse(String(init?.body)) as Record<string, unknown> & { chapter_id: string } : undefined;
    const gone = edited === undefined || texts[edited.chapter_id] !== undefined ? undefined : removed.get(edited.chapter_id);
    if (edited !== undefined && server.editConflict !== undefined) {
      server.editRequests.push(edited);
      return staleHead(edited, init, texts[current]!.revision, server.editConflict);
    }
    if (edited !== undefined && (server.editRefusal !== undefined || gone !== undefined)) {
      const request = edited;
      server.editRequests.push(request);
      const head = (gone ?? texts[current]!).revision;
      if (gone !== undefined && (server.removedConflict !== undefined || request.expected_authoritative_revision_id !== head)) {
        return staleHead(request, init, head, server.removedConflict);
      }
      const idempotencyKey = requestHeaders(init).get("idempotency-key") ?? "";
      const answer = createAppliedAuthorEditResponse({ request, priorRevisionId: head, commandDigest: editDigest!, idempotencyKey });
      const refusal = { ...answer, schema_id: "storyos.command.apply-author-edit.response.v3",
        editor_session_state: null, effect: { kind: "refused", reason: server.editRefusal ?? "target_mismatch" },
        receipt: { ...answer.receipt, result: "refused", resulting_heads: [head], authoritative_revision_ids: [],
          authoritative_commit_ids: [], author_action_sequence: null } };
      const { editor_session_state: _state, ...stored } = refusal;
      committed.set(idempotencyKey, stored);
      return jsonResponse(refusal);
    }
    if (name === AUTHOR_EDITS && server.acceptEdits && server.sessionBases
      && (JSON.parse(String(init?.body)) as { proposal_target?: unknown }).proposal_target == null) {
      const request = JSON.parse(String(init?.body)) as Record<string, unknown> & { chapter_id: string;
        editor_session_id: string; expected_authoritative_revision_id: string };
      server.editRequests.push(request);
      const idempotencyKey = requestHeaders(init).get("idempotency-key") ?? "";
      const head = texts[request.chapter_id]!.revision;
      if (request.expected_authoritative_revision_id !== head) {
        return staleHead(request, init, head);
      }
      const units = request.author_edit_units as { normalized_primitives: Primitive[] }[];
      // The places of a primitive are in its Block, and the one Block of a text with no `blocks` is its body.
      const prior = texts[request.chapter_id]!;
      const blocks = (prior.blocks ?? [{ manuscript_block_id: BLOCK, text: prior.body }]).map((block) => ({ ...block }));
      apply(blocks as ManuscriptBlock[], units.flatMap((unit) => unit.normalized_primitives).map((primitive) =>
        prior.blocks === undefined ? { ...primitive, manuscript_block_id: BLOCK } : primitive));
      const body = blocks.map((block) => block.text).join("\n");
      // As the Server does, an edit that leaves the text as it is has no effect (`manuscript_payload.rs:117`).
      if (body === texts[request.chapter_id]!.body) {
        const answer = createAppliedAuthorEditResponse({ request, priorRevisionId: head, commandDigest: editDigest!,
          idempotencyKey });
        return jsonResponse({ ...answer, schema_id: "storyos.command.apply-author-edit.response.v3",
          editor_session_state: null, effect: { kind: "no_effect", reason: "content_unchanged" },
          receipt: { ...answer.receipt, result: "no_effect", resulting_heads: [head], authoritative_revision_ids: [],
            authoritative_commit_ids: [], author_action_sequence: null } });
      }
      const revision = uuidV7(crypto);
      texts[request.chapter_id] = { ...prior, revision, body, ...prior.blocks === undefined ? {} : { blocks } };
      snapshot = { id: uuidV7(crypto), position: String(Number(snapshot.position) + 1) };
      const own = bases.get(request.editor_session_id)!;
      const moved = own.chapter === request.chapter_id && own.text.revision === head;
      if (moved) {
        bases.set(request.editor_session_id, { chapter: own.chapter, text: { ...texts[request.chapter_id]! },
          snapshot: snapshot.id, position: snapshot.position, frontier: snapshot.position });
      }
      const applied = createAppliedAuthorEditResponse({ request, body, ...prior.blocks === undefined ? {} : { blocks },
        priorRevisionId: head, authoritativeRevisionId: revision, projectActivityPosition: snapshot.position, commandDigest: editDigest!,
        idempotencyKey });
      return jsonResponse({ ...applied, schema_id: "storyos.command.apply-author-edit.response.v3",
        editor_session_state: moved ? await stateFor(request.editor_session_id) : null });
    }
    if (name === AUTHOR_EDITS && server.acceptEdits) {
      const request = JSON.parse(String(init?.body)) as Record<string, unknown>;
      server.editRequests.push(request);
      const now = texts[String(request.chapter_id)]!.revision;
      if (server.undoEdits && request.expected_authoritative_revision_id !== now) return staleHead(request, init, now);
      const units = request.author_edit_units as { normalized_primitives: Primitive[] }[];
      if (request.proposal_target != null) {
        if (server.candidateEdit === undefined) {
          server.unexpected.push(`${name} of a candidate`);
          throw new Error("unexpected candidate edit");
        }
        const { operation_id: operation, revision_id: target } = request.proposal_target as Record<string, string>;
        const { before, after, head: latest, revise } = await server.candidateEdit(operation!,
          units.flatMap((unit) => unit.normalized_primitives));
        inText(before, units.flatMap((unit) => unit.normalized_primitives));
        // The Server answers an earlier Revision with a conflict, and the page then needs the author.
        const heads = request.expected_proposal_head_revision_ids as string[];
        if (earlierHeads.has(target!)) return staleHead(request, init, now, "proposal_head_present");
        if (target !== latest || !heads.includes(latest)) server.unexpected.push(`${name} of an earlier Revision of a candidate`);
        const head = now;
        const answer = createAppliedAuthorEditResponse({ request, priorRevisionId: head, commandDigest: editDigest!,
          idempotencyKey: requestHeaders(init).get("idempotency-key") ?? "" });
        // The rule of a save of the Chapter below, for the candidate (`candidate_disposition` of `takes_back.rs`).
        const named = actions.findIndex(({ sequence }) => sequence === request.compensated_source_sequence);
        const takesBack = named !== -1 && server.compensates && actions[named]!.candidate?.before === after
          && actions.slice(named).every(({ candidate }) => candidate?.operation === operation);
        if (!takesBack && before === after) {
          return jsonResponse({ ...answer, schema_id: "storyos.command.apply-author-edit.response.v3",
            editor_session_state: null, effect: { kind: "no_effect", reason: "content_unchanged" },
            receipt: { ...answer.receipt, result: "no_effect", resulting_heads: [head], authoritative_revision_ids: [],
              authoritative_commit_ids: [], author_action_sequence: null } });
        }
        const { revision, back } = revise();
        const author_action_sequence = server.act("plain", back);
        if (takesBack) actions.length = named;
        else actions.at(-1)!.candidate = { operation: operation!, before };
        return jsonResponse({ ...answer, schema_id: "storyos.command.apply-author-edit.response.v3",
          editor_session_state: null,
          effect: { kind: "proposal_revised", proposal_revision_id: revision, author_action_sequence },
          receipt: { ...answer.receipt, result: "proposal_revised", resulting_heads: [head],
            proposal_revision_ids: [revision], authoritative_revision_ids: [], authoritative_commit_ids: [],
            author_action_sequence } });
      }
      // As the Server does, it refuses an edit that names a Block with an open candidate (ADR 0125).
      const held = current === CHAPTER ? await server.candidateBlocks() : [];
      if (units.some((unit) => unit.normalized_primitives.some((primitive) => Object.entries(primitive).some(([field, id]) =>
        field.endsWith("manuscript_block_id") && held.includes(id as string))))) {
        const head = texts[current]!.revision;
        const answer = createAppliedAuthorEditResponse({ request, priorRevisionId: head, commandDigest: editDigest!,
          idempotencyKey: requestHeaders(init).get("idempotency-key") ?? "" });
        return jsonResponse({ ...answer, schema_id: "storyos.command.apply-author-edit.response.v3",
          editor_session_state: null,
          effect: { kind: "conflicted", reason: "proposal_head_present", current_authoritative_revision_id: head },
          receipt: { ...answer.receipt, result: "conflicted", resulting_heads: [head], authoritative_revision_ids: [],
            authoritative_commit_ids: [], author_action_sequence: null } });
      }
      const blocks = revisionOf(texts[current]!).blocks.map((block) => ({ ...block })) as ManuscriptBlock[];
      apply(blocks, units.flatMap((unit) => unit.normalized_primitives));
      const body = blocks.map((block) => block.text).join("\n");
      const prior = texts[current]!.revision;
      const revision = `018f0000-0000-7001-8000-00000096${String(server.editRequests.length).padStart(4, "0")}`;
      const position = nextAction();
      // As the Server does (ADR 0150): a save that names an action is the Compensation of the actions from there on when
      // each one is an edit and the text is the one from before the named action. Else an equal text has no effect.
      const named = actions.findIndex(({ sequence }) => sequence === request.compensated_source_sequence);
      const same = (text: Text) => paragraphsEqual(revisionOf(text).blocks, blocks);
      if (named !== -1 && server.compensates && same(actions[named]!.prior) && !actions.slice(named).some(({ act, chapter }) => act !== undefined || chapter !== current)) {
        actions.length = named;
      } else if (same(texts[current]!)) {
        const kept = createAppliedAuthorEditResponse({ request, priorRevisionId: prior, commandDigest: editDigest!,
          idempotencyKey: requestHeaders(init).get("idempotency-key") ?? "" });
        return jsonResponse({ ...kept, schema_id: "storyos.command.apply-author-edit.response.v3",
          editor_session_state: null, effect: { kind: "no_effect", reason: "content_unchanged" },
          receipt: { ...kept.receipt, result: "no_effect", resulting_heads: [prior], authoritative_revision_ids: [],
            authoritative_commit_ids: [], author_action_sequence: null } });
      } else actions.push({ sequence: String(position), prior: texts[current]!, chapter: current });
      texts[current] = { ...texts[current]!, revision, body, blocks };
      snapshot = { id: `018f0000-0000-7001-8000-00000095${String(position).padStart(4, "0")}`, position: String(position) };
      // As the Server does, the base of the Editor Session moves to the new Revision, and the answer has that state
      // (`crates/storyos-adapter-postgres/src/command_sequence/authoritative_revision.rs`).
      const state = await server.stateOf(String(request.editor_session_id));
      return jsonResponse({ ...createAppliedAuthorEditResponse({ request, body, blocks, priorRevisionId: prior,
        authoritativeRevisionId: revision, projectActivityPosition: snapshot.position,
        commandDigest: editDigest!,
        idempotencyKey: requestHeaders(init).get("idempotency-key") ?? "" }),
        schema_id: "storyos.command.apply-author-edit.response.v3",
        editor_session_state: state });
    }
    // With `acceptRuns`, the request of each new AgentRun is recorded with the responses that the fake gave before
    // it. It gets no response. With `admitRuns` also, the fake admits it as the claimed Run of the next item of
    // `runIds`, or else `RUN`.
    if (name === RUN_START && server.acceptRuns) {
      server.runRequests.push({ body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        answered: [...server.answered] });
      if (!server.admitRuns) return new Promise<Response>(() => {});
      // As the Server answers: the correlation ID of the request, and one Run and Conversation in each field.
      const input = server.runRequests.at(-1)!.body.create_agent_run_input as { correlation_id: string;
        conversation: { conversation_id?: string } };
      const conversation = input.conversation.conversation_id
        ?? (server.run === undefined ? agentRunFixture.conversation_id : uuidV7(crypto));
      if (server.run !== undefined) server.earlierRuns.set(server.run.run_id, server.run);
      const runId = server.runIds.shift() ?? RUN;
      server.run = { ...agentRunFixture, project_scope: scope, run_id: runId, status: "claimed", decision: { kind: "absent" },
        conversation_id: conversation, started_at: new Date().toISOString() };
      return jsonResponse({ ...createRunFixture, correlation_id: input.correlation_id, project_scope: scope,
        project: { ...scenario.project.project, open: open() }, conversation_id: conversation,
        operation_ref: { kind: "agent_run", run_id: runId },
        effect: { ...createRunFixture.effect, run_id: runId, conversation_id: conversation } }, 202);
    }
    for (const run of [...server.run === undefined ? [] : [server.run], ...server.earlierRuns.values()]) {
      if (name === `GET ${P}/agent-runs/${run.run_id}`) {
        return server.refuse.has(name) ? jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable",
          message: "Not found." }, 404) : jsonResponse(run);
      }
      if (name !== `POST ${P}/agent-runs/${run.run_id}/cancel`) continue;
      const answer = server.cancelAnswers.shift();
      if (answer === "lost") throw new TypeError("Failed to fetch");
      if (answer === "refused") {
        return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404);
      }
      // As on the Server, a Run that ended stays as it is, and a repeat gets the answer of the first try.
      const ended = !["queued", "claimed", "paused", "cancelled"].includes(run.status);
      const timeline = (run.timeline ?? []) as { kind: string; subrun?: { state: string };
        steering_input?: { input_snapshot_id?: string } }[];
      // The text of the Run Preview is then a Kept Text above the inputs that no RunStep read (agent_run_texts.rs).
      const preview = run.run_preview as { work_notes?: string[]; answer_text?: string } | undefined;
      const texts = [...preview?.work_notes ?? [], ...preview?.answer_text ? [preview.answer_text] : []];
      const unread = timeline.findIndex((item) => item.kind === "steering_input" && item.steering_input?.input_snapshot_id === undefined);
      const read = unread === -1 ? timeline.length : unread;
      const after = ended ? run : { ...run, status: "cancelled" as const, run_preview: undefined, timeline: [
        ...timeline.slice(0, read).map((item) => item.subrun?.state === "working" ? { ...item, subrun: { ...item.subrun, state: "stopped" } } : item),
        ...texts.map((text) => ({ kind: "kept_text", model_attempt_id: uuidV7(), text })), ...timeline.slice(read)] };
      if (run === server.run) server.run = after;
      else server.earlierRuns.set(run.run_id, after);
      return jsonResponse({ ...cancelFixture, project_scope: scope, receipt: { ...cancelFixture.receipt, project_scope: scope,
        ...ended ? { result: "conflicted" } : {} },
        effect: ended ? { kind: "conflicted", reason: "terminal_run" } : { ...cancelFixture.effect, run_id: run.run_id } });
    }
    // The fake retains a steering input as the Server does (agent_run_steering.rs): the Run read has it as the last
    // item of the Run Timeline, and no RunStep read it.
    if (server.run !== undefined && name === `POST ${P}/agent-runs/${server.run.run_id}/steering-inputs`) {
      const { author_message: { text } } = (JSON.parse(String(init?.body)) as {
        steer_agent_run_input: { author_message: { text: string } } }).steer_agent_run_input;
      const timeline = (server.run as { timeline?: { kind: string }[] }).timeline ?? [];
      const position = String(timeline.filter((item) => item.kind === "steering_input").length + 1);
      const input = { steering_input_id: uuidV7(), input_position: position, author_message: text };
      server.run = { ...server.run, timeline: [...timeline, { kind: "steering_input", steering_input: input }] };
      return jsonResponse({ ...steerFixture, project_scope: scope, receipt: { ...steerFixture.receipt, project_scope: scope },
        effect: { ...steerFixture.effect, run_id: server.run.run_id, steering_input_id: input.steering_input_id,
          input_position: position } });
    }
    if (server.run !== undefined && name === `GET ${P}/agent-runs/${server.run.run_id}/watch`) {
      return server.watch.answer(init);
    }
    // A failed read goes again, so with no `assistance` the Server answers that the assistant is unavailable.
    if (name === `GET ${P}/assistance` && !server.routes.has(name)) {
      return jsonResponse({ ...assistanceFixture, project_scope: scope, assistance: { ...assistanceFixture.assistance,
        availability: server.assistance ? "available" : "unavailable" } });
    }
    if (name === `DELETE ${P}/chapters/${CHAPTER_C}` && server.refuse.has(name)) {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404);
    }
    if (name === `POST ${P}/volumes/${VOLUME}/chapters` && server.deleteChapter) {
      const { title, placement, identity: { chapter_id: created, first_block_id }, expected_tree_revision: expected } = (JSON.parse(String(init?.body)) as {
        create_chapter_input: { title: string; placement?: { kind: "before" | "after"; chapter_id: string }; identity: { chapter_id: string; first_block_id: string }; expected_tree_revision: string } }).create_chapter_input;
      server.createRevisions.push(expected);
      if (expected !== String(treeRevision)) return jsonResponse({ effect: { kind: "conflicted", reason: "stale_tree_revision" } });
      const author_action_sequence = treeAction();
      server.created.push(created);
      // The first Chapter of a Project becomes its Current Chapter.
      if (open().kind === "empty") current = created;
      texts[created] = { revision: uuidV7(crypto), title, body: "", blocks: [{ manuscript_block_id: first_block_id, text: "" }] };
      if (placement !== undefined) {
        const entries = Object.entries(texts);
        const own = entries.pop()!;
        entries.splice(entries.findIndex(([id]) => id === placement.chapter_id) + (placement.kind === "after" ? 1 : 0), 0, own);
        order(entries);
      }
      treeRevision += 1;
      return jsonResponse({ receipt: { ...createChapterFixture.receipt, author_action_sequence },
        effect: { ...createChapterFixture.effect, chapter_id: created, volume_id: VOLUME, title,
        order: String(chaptersOf(undefined).findIndex((chapter) => chapter.chapter_id === created) + 1), current_chapter_id: current, tree_revision: String(treeRevision) } });
    }
    if (name === `POST ${P}/volumes` && server.undoEdits) {
      const { title, volume_id: id, expected_tree_revision: expected } = (JSON.parse(String(init?.body)) as {
        create_volume_input: { title: string; volume_id: string; expected_tree_revision: string } }).create_volume_input;
      if (expected !== String(treeRevision)) return jsonResponse({ effect: { kind: "conflicted", reason: "stale_tree_revision" } });
      const created = { id, title };
      const author_action_sequence = treeAction(() => { server.laterVolumes.splice(server.laterVolumes.indexOf(created), 1); });
      server.laterVolumes.push(created);
      treeRevision += 1;
      return jsonResponse({ ...createVolumeFixture, receipt: { ...createVolumeFixture.receipt, author_action_sequence },
        effect: { ...createVolumeFixture.effect, volume_id: created.id, title, order: String(server.laterVolumes.length + 1),
          tree_revision: String(treeRevision) } });
    }
    if (name === `PATCH ${P}/volumes/${VOLUME}` && server.undoEdits) {
      const { title, expected_tree_revision: expected } = (JSON.parse(String(init?.body)) as {
        update_volume_input: { title: string; expected_tree_revision: string } }).update_volume_input;
      if (expected !== String(treeRevision)) return jsonResponse({ effect: { kind: "conflicted", reason: "stale_tree_revision" } });
      const prior = server.volumeTitle;
      const author_action_sequence = treeAction(() => { server.volumeTitle = prior; });
      server.volumeTitle = title;
      treeRevision += 1;
      return jsonResponse({ ...updateVolumeFixture, receipt: { ...updateVolumeFixture.receipt, author_action_sequence },
        effect: { ...updateVolumeFixture.effect, volume_id: VOLUME, title, order: "1", tree_revision: String(treeRevision) } });
    }
    if (name === REPLACE && server.refuse.has(name)) throw new TypeError("Failed to fetch");
    const replaceKey = requestHeaders(init).get("idempotency-key") ?? "";
    if (name === REPLACE && replaceReplies.has(replaceKey)) return jsonResponse(replaceReplies.get(replaceKey));
    if (name === REPLACE && server.undoEdits) {
      const request = (JSON.parse(String(init?.body)) as { replace_all_matches_input: Replacement }).replace_all_matches_input;
      const { editor_session_id: own } = request;
      const held = await server.candidateBlocks();
      if (server.tooLarge !== undefined) {
        return jsonResponse({ ...replaceFixture, project: { ...replaceFixture.project, open: open() },
          effect: { kind: "refused", reason: "chapter_too_large", chapter_id: server.tooLarge },
          receipt: { ...replaceFixture.receipt, result: "refused", author_action_sequence: null, authoritative_commit_ids: [], authoritative_revision_ids: [] } });
      }
      const before = Object.entries(texts);
      const kept_block_ids: string[] = [];
      let count = 0;
      for (const [id, text] of before) {
        const { blocks } = revisionOf(text);
        const after = blocks.map((block) => {
          const [text, matches] = server.replacedBlock(request, id, block);
          if (matches > 0 && id === CHAPTER && held.includes(block.manuscript_block_id)) {
            kept_block_ids.push(block.manuscript_block_id);
            return block;
          }
          count += matches;
          return { ...block, text };
        });
        if (paragraphsEqual(blocks, after)) continue;
        texts[id] = { ...text, revision: uuidV7(crypto), body: after.map((block) => block.text).join("\n"),
          blocks: after as NonNullable<Text["blocks"]> };
      }
      const { effect, receipt } = replaceFixture;
      if (count === 0) {
        return jsonResponse({ ...replaceFixture, project: { ...replaceFixture.project, open: open() },
          effect: { kind: "no_effect", reason: "no_match_replaced", kept_block_ids },
          receipt: { ...receipt, result: "no_effect", author_action_sequence: null, authoritative_commit_ids: [], authoritative_revision_ids: [] } });
      }
      const changed = before.filter(([id, text]) => text.revision !== texts[id]!.revision);
      const back = server.replacedAll(request, kept_block_ids);
      /** The records of the changed Chapters, in their order, from the Revisions `prior`. */
      const heads = (prior: readonly string[]) => {
        const revisions = changed.map(([id]) => texts[id]!.revision);
        return { prior_heads: prior, resulting_heads: revisions, authoritative_revision_ids: revisions,
          authoritative_commit_ids: revisions.map(() => uuidV7(crypto)) };
      };
      const author_action_sequence = server.act("replace", () => {
        back();
        const prior = changed.map(([id]) => texts[id]!.revision);
        for (const [id, text] of changed) texts[id] = { ...text, revision: uuidV7(crypto) };
        server.moveSnapshot();
        return heads(prior);
      });
      snapshot = { id: uuidV7(crypto), position: author_action_sequence };
      server.moveBase(own);
      const reply = { ...replaceFixture, project: { ...replaceFixture.project, open: open() }, receipt: { ...receipt, ...heads(changed.map(([, text]) => text.revision)),
        author_action_sequence }, effect: { ...effect, replaced_count: String(count), kept_block_ids, author_action_sequence, project_activity_position: snapshot.position } };
      replaceReplies.set(replaceKey, reply);
      return jsonResponse({ ...reply, editor_session_state: await stateFor(own) });
    }
    const expectedTree = () => (Object.values(JSON.parse(String(init?.body)) as object) as { expected_tree_revision?: string }[])
      .find((input) => input.expected_tree_revision !== undefined)!.expected_tree_revision;
    const volumeAt = server.laterVolumes.findIndex(({ id }) => name === `DELETE ${P}/volumes/${id}`);
    if (volumeAt >= 0 && server.deleteChapter && !server.routes.has(name)) {
      if (expectedTree() !== String(treeRevision)) return jsonResponse({ effect: { kind: "conflicted", reason: "stale_tree_revision" } });
      const volume = server.laterVolumes[volumeAt]!;
      const author_action_sequence = treeAction(() => {
        removedVolumes.splice(removedVolumes.indexOf(volume), 1);
        server.laterVolumes.splice(volumeAt, 0, volume);
      });
      removal(volume.id, server.laterVolumes.slice(volumeAt + 1).map(({ id }) => id));
      server.laterVolumes.splice(volumeAt, 1);
      removedVolumes.push(volume);
      treeRevision += 1;
      return jsonResponse({ ...deleteVolumeFixture, project: { ...deleteVolumeFixture.project, open: open() },
        receipt: { ...deleteVolumeFixture.receipt, author_action_sequence },
        effect: { ...deleteVolumeFixture.effect, volume_id: volume.id, tree_revision: String(treeRevision) } });
    }
    const restored = [...removals.keys()].find((id) => name === restoreOf(id));
    if (restored !== undefined && server.refuse.has(name)) {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404);
    }
    if (restored !== undefined) {
      const unchanged = (kind: "conflicted" | "no_effect", reason: string) => jsonResponse({ ...restoreFixture,
        project: { ...restoreFixture.project, open: open() }, effect: { kind, reason },
        receipt: { ...restoreFixture.receipt, result: kind, author_action_sequence: null } });
      const isChapter = removed.has(restored);
      const volumeId = isChapter ? server.volumeOf[restored] ?? VOLUME : restored;
      const volume = removedVolumes.find(({ id }) => id === volumeId);
      if (isChapter ? texts[restored] !== undefined : volume === undefined) return unchanged("no_effect", "not_removed");
      if (expectedTree() !== String(treeRevision)) return unchanged("conflicted", "stale_tree_revision");
      const [prior, wasEmpty] = [current, open().kind === "empty"];
      const author_action_sequence = treeAction(() => {
        if (isChapter) Reflect.deleteProperty(texts, restored);
        if (current === restored) current = prior;
        if (volume === undefined) return;
        server.laterVolumes.splice(server.laterVolumes.indexOf(volume), 1);
        removedVolumes.push(volume);
      });
      if (volume !== undefined) {
        removedVolumes.splice(removedVolumes.indexOf(volume), 1);
        server.laterVolumes.splice(placeOf(volumeId, server.laterVolumes.map(({ id }) => id)), 0, volume);
      }
      if (isChapter) {
        const entries = Object.entries(texts);
        entries.splice(placeOf(restored, entries.map(([id]) => id)), 0, [restored, removed.get(restored)!]);
        order(entries);
        if (wasEmpty) current = restored;
      }
      treeRevision += 1;
      return jsonResponse({ ...restoreFixture, project: { ...restoreFixture.project, open: open() },
        receipt: { ...restoreFixture.receipt, author_action_sequence },
        effect: { ...restoreFixture.effect, manuscript_object_id: restored, volume_id: volumeId, tree_revision: String(treeRevision) } });
    }
    const deleted = Object.keys(texts).find((id) => name === `DELETE ${P}/chapters/${id}`);
    if (deleted !== undefined && server.deleteChapter) {
      const { expected_tree_revision: expected } = (JSON.parse(String(init?.body)) as {
        delete_chapter_input: { expected_tree_revision: string } }).delete_chapter_input;
      if (expected !== String(treeRevision)) return jsonResponse({ effect: { kind: "conflicted", reason: "stale_tree_revision" } });
      const reply = JSON.parse(JSON.stringify(deleteChapterFixture).replaceAll(deleteChapterFixture.project.project_id,
        PROJECT)) as typeof deleteChapterFixture;
      const author_action_sequence = server.deleteAsAction(deleted);
      return jsonResponse({ ...reply, project: { ...reply.project, open: open() },
        receipt: { ...reply.receipt, author_action_sequence },
        effect: { ...reply.effect, chapter_id: deleted, volume_id: VOLUME, tree_revision: String(treeRevision) } });
    }
    const switchInput = name !== SWITCH ? undefined : (JSON.parse(String(init?.body)) as {
      set_current_chapter_input: { chapter_id: string; expected_current_chapter_id: string } }).set_current_chapter_input;
    if (switchInput !== undefined) server.switches.push([switchInput.expected_current_chapter_id, switchInput.chapter_id]);
    const replied = switchReplies.get(requestHeaders(init).get("idempotency-key") ?? "");
    if (switchInput !== undefined && replied !== undefined) return jsonResponse(replied);
    if (switchInput !== undefined && server.effect === undefined && switchInput.expected_current_chapter_id !== current) {
      return jsonResponse({ ...setCurrentChapterFixture, project: { ...setCurrentChapterFixture.project, open: open() },
        effect: { kind: "conflicted", reason: "stale_current_chapter" },
        receipt: { ...setCurrentChapterFixture.receipt, result: "conflicted" } });
    }
    if (switchInput !== undefined && server.conflicts.has(switchInput.chapter_id)) {
      return jsonResponse({ ...setCurrentChapterFixture, project: { ...setCurrentChapterFixture.project, open: open() },
        effect: { kind: "conflicted", reason: "wrong_target_head" },
        receipt: { ...setCurrentChapterFixture.receipt, result: "conflicted" } });
    }
    if (name === SWITCH && server.refuse.has(name)) {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404);
    }
    if (name === SWITCH && server.effect !== undefined) {
      const effect = server.effect as { kind: string };
      return jsonResponse({ ...setCurrentChapterFixture, project: { ...setCurrentChapterFixture.project, open: open() },
        effect, receipt: { ...setCurrentChapterFixture.receipt, result: effect.kind } });
    }
    if (name === SWITCH) {
      // As on the Server, a switch takes a number of the Author Actions, and no Undo takes it back (ADR 0152).
      if (server.undoEdits) nextAction();
      current = (JSON.parse(String(init?.body)) as { set_current_chapter_input: { chapter_id: string } })
        .set_current_chapter_input.chapter_id;
      const position = server.undoEdits ? lastAction : Number(snapshot.position) + 1;
      snapshot = { id: `018f0000-0000-7001-8000-0000000094${String(position).padStart(2, "0")}`, position: String(position) };
      const revision = texts[current]!.revision;
      const { editor_session_id: own } = (JSON.parse(String(init?.body)) as { set_current_chapter_input: { editor_session_id: string } })
        .set_current_chapter_input;
      if (bases.has(own)) {
        bases.set(own, { ...bases.get(own)!, chapter: current, text: { ...texts[current]! }, snapshot: snapshot.id,
          position: snapshot.position });
      }
      const reply = { ...setCurrentChapterFixture,
        project: { ...setCurrentChapterFixture.project, open: open() },
        effect: { ...setCurrentChapterFixture.effect, base_snapshot_id: snapshot.id, current_chapter_id: current,
          project_activity_position: snapshot.position },
        receipt: { ...setCurrentChapterFixture.receipt, expected_heads: [revision], prior_heads: [revision],
          resulting_heads: [revision] } };
      switchReplies.set(requestHeaders(init).get("idempotency-key") ?? "", reply);
      empty = server.emptyAfterSwitch;
      return jsonResponse(reply);
    }
    const updated = Object.keys(texts).find((id) => name === `PATCH ${P}/chapters/${id}`);
    if (updated !== undefined && !server.routes.has(name) && (updated === CHAPTER_B || server.undoEdits)) {
      const input = (JSON.parse(String(init?.body)) as {
        update_chapter_input: { title: string; order: string; volume_id?: string } })
        .update_chapter_input;
      const { title } = texts[updated]!;
      const entries = Object.entries(texts);
      const from = entries.findIndex(([id]) => id === updated);
      const prior = server.volumeOf[updated];
      const siblings = entries.map(([id]) => id).filter((id) => server.volumeOf[id] === prior);
      if (server.undoEdits && title === input.title && input.order === String(siblings.indexOf(updated) + 1) && input.volume_id === undefined) {
        return jsonResponse({ receipt: updateChapterFixture.receipt, effect: { kind: "no_effect", reason: "unchanged" } });
      }
      const inVolume = (volumeId: string | undefined) => {
        if (volumeId === undefined || volumeId === VOLUME) Reflect.deleteProperty(server.volumeOf, updated);
        else server.volumeOf[updated] = volumeId;
      };
      const author_action_sequence = treeAction(() => {
        const now = Object.entries(texts);
        now.splice(from, 0, ...now.splice(now.findIndex(([id]) => id === updated), 1));
        order(now);
        inVolume(prior);
        texts[updated] = { ...texts[updated]!, title };
      });
      if (server.undoEdits) {
        // `order` is the place in the Volume without the Chapter (`UpdateChapterInput` of `storyos-contracts`).
        const [own] = entries.splice(from, 1);
        if (input.volume_id !== undefined) inVolume(input.volume_id);
        const next = entries.map(([id]) => id).filter((id) => server.volumeOf[id] === server.volumeOf[updated])[Number(input.order) - 1];
        entries.splice(next === undefined ? entries.length : entries.findIndex(([id]) => id === next), 0, own!);
        order(entries);
      }
      texts[updated] = { ...texts[updated]!, title: input.title };
      treeRevision += 1;
      return jsonResponse({ receipt: { ...updateChapterFixture.receipt, author_action_sequence },
        effect: { ...updateChapterFixture.effect, chapter_id: updated, title: input.title,
        order: input.order, tree_revision: String(treeRevision) } });
    }
    const route = server.routes.get(name);
    if (route !== undefined) return route(init);
    if (name === `GET ${P}/conversations`) {
      return jsonResponse({ ...listConversationsFixture, project_scope: scope, conversations: server.conversations, completeness: "complete" });
    }
    // The tests are not about these panels.
    if ([`GET ${P}/manuscript/statistics`, `GET ${P}/skills`].includes(name)) {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404);
    }
    server.unexpected.push(name);
    throw new Error(`unexpected request: ${name}`);
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const name = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    server.requests.push(name);
    // No request has the header of a Command Challenge (ADR 0165).
    if (requestHeaders(init).has("x-storyos-anti-forgery")) server.unexpected.push(`${name} with a nonce`);
    if (name === AUTHOR_EDITS) {
      const key = requestHeaders(init).get("idempotency-key") ?? "";
      sentKeys.add(key);
      if (!firstBodies.has(key)) firstBodies.set(key, init?.body);
      // As on the Server, one key has one command (`crates/storyos-adapter-postgres/src/command_sequence/idempotency_key.rs`).
      // A copy that got no answer can have its row, so the rule is also for a first try that the network refused.
      if (firstBodies.get(key) !== init?.body) {
        server.unexpected.push(`${name} with another command for its key`);
        return jsonResponse(BINDING_CONFLICT, 409);
      }
    }
    const undoKey = name !== UNDO ? undefined : requestHeaders(init).get("idempotency-key") ?? "";
    if (undoKey !== undefined) {
      server.undoKeys.push(undoKey);
      server.undoInputs.push((JSON.parse(String(init?.body)) as { undo_latest_author_action_input: Record<string, unknown> })
        .undo_latest_author_action_input);
    }
    if (server.silent?.(name) === true) {
      // A request of no known route is unexpected also here. A route of `routes` can have an effect, so it does not run.
      if (!server.routes.has(name)) await answer(name, init);
      await new Promise(() => {});
    }
    if (holding.delete(name)) await wait(name);
    if (name === SWITCH && server.unreachableSwitch > 0) {
      server.unreachableSwitch -= 1;
      throw new TypeError("Failed to fetch");
    }
    if (undoKey !== undefined && server.refuse.has(name)) throw new TypeError("Failed to fetch");
    const undone = undoKey === undefined ? undefined : undoReplies.get(undoKey);
    let response = undone?.clone() ?? await answer(name, init);
    // A refusal is no Receipt, and a route of a test gives its own answers.
    if (undoKey !== undefined && undone === undefined && response.ok === true && !server.routes.has(name)) {
      undoReplies.set(undoKey, response.clone());
      response = await withState(response, server.undoInputs.at(-1)!.editor_session_id as string | undefined);
    }
    if (name === AUTHOR_EDITS && server.saveAnswer === undefined && response.ok === true) {
      const { editor_session_state: _state, ...stored } = await response.clone().json() as Record<string, unknown>;
      const key = requestHeaders(init).get("idempotency-key") ?? "";
      const first = !committed.has(key);
      committed.set(key, stored);
      const { editor_session_id: id } = JSON.parse(String(init?.body)) as { editor_session_id: string };
      if (first && !server.routes.has(name) && (stored.effect as { kind?: string } | undefined)?.kind === "proposal_revised") response = await withState(response, id);
    }
    if (undoKey !== undefined && server.lostUndo > 0) {
      server.lostUndo -= 1;
      if (holdingAnswers.delete(name)) await wait(name);
      throw new TypeError("Failed to fetch");
    }
    if (name === AUTHOR_EDITS && server.lostEdits > 0) {
      server.lostEdits -= 1;
      throw new TypeError("Failed to fetch");
    }
    if (name === SWITCH && server.lostSwitch > 0) {
      server.lostSwitch -= 1;
      throw new TypeError("Failed to fetch");
    }
    if (holdingAnswers.delete(name) || server.holdsAnswers?.(name) === true) await wait(name);
    server.answered.push(name);
    return name === AUTHOR_EDITS && server.changeAnswer !== undefined ? server.changeAnswer(response) : response;
  };
  return { scenario, server, fetchImpl };
}

const openDatabases = new Set<IDBDatabase>();
// The workspace that opens again after a switch opens the Journal again, so the test closes each connection.
const openJournal = indexedDB.open.bind(indexedDB);
const unmounts: (() => void)[] = [];
const servers: ReturnType<typeof arrivalServer>["server"][] = [];
// While `snapshotRead` is true, each read of the whole Journal fails.
// `opens` is the number of the next opens of the Journal that fail. Each test starts with no fault.
export const journalFaults = { snapshotRead: false, opens: 0 };

// The page of an ended test can still open the Journal, for example when the test ended during an arrival. Such a
// connection closes at once, because an open one blocks the deletion of the Journal in each later test.
let endJournal = () => {};
const resetJournal = () => {
  let ended = false;
  endJournal = () => { ended = true; };
  journalFaults.snapshotRead = false;
  journalFaults.opens = 0;
  Object.defineProperty(indexedDB, "open", { configurable: true, value: (name: string, version?: number) => {
    if (journalFaults.opens > 0) {
      journalFaults.opens -= 1;
      throw new DOMException("The Journal did not open.", "UnknownError");
    }
    const request = openJournal(name, version);
    request.addEventListener("success", () => {
      const database = request.result;
      if (ended) { database.close(); return; }
      trackDatabase(database, openDatabases);
      const transaction = database.transaction.bind(database);
      database.transaction = ((stores, mode, options) => {
        if (journalFaults.snapshotRead && mode === "readonly" && [stores].flat().includes("payload_chains")) {
          throw new DOMException("The read of the Journal failed.", "UnknownError");
        }
        return transaction(stores, mode, options);
      }) as IDBDatabase["transaction"];
    });
    return request;
  } });
};

const cleanUp = async () => {
  const closed = servers.splice(0);
  const unexpected = closed.flatMap((server) => server.unexpected);
  for (const unmount of unmounts.splice(0)) unmount();
  const open = closed.map((server) => server.watch.open);
  await endPage();
  pageTexts.timers = {};
  endJournal();
  closeTrackedDatabases(openDatabases);
  document.body.replaceChildren();
  sessionStorage.clear();
  await deleteJournal(createBrowserScenario().journalName);
  expect({ unexpected, open }).toEqual({ unexpected: [], open: closed.map(() => 0) });
};

/** Registers the hooks of the fake Server and of the Local Edit Journal in the test file. */
export function useArrivalWorkspace() {
  beforeEach(resetJournal);
  afterEach(cleanUp);
  // The time between two inputs of the author is 0, so no slow host cuts a run of typing into two steps (ADR 0151).
  const { now } = undoClock;
  beforeEach(() => { undoClock.now = () => authorTime; });
  afterEach(() => { undoClock.now = now; });
}
/** The requests of the page for its saves, also those that got no answer. */
export const saveTries = (server: { requests: readonly string[] }) => server.requests.filter((name) => name === AUTHOR_EDITS).length;
/** True while the page asks the author before it leaves, because input is not in the Journal. */
export const asksToStay = () => {
  const event = new Event("beforeunload", { cancelable: true });
  globalThis.dispatchEvent(event);
  return event.defaultPrevented;
};
/** The answer of the Server to a save that does not fit its key or its Editor Session (`author_edit_error` of `crates/storyos-server/src/author_edit.rs`). */
const BINDING_CONFLICT = { schema_id: "storyos.problem.v1", code: "idempotency_binding_conflict",
  message: "The Author Edit binding conflicts." };
/** The answer of the Server to a save whose body it cannot read (`invalid_request_shape` of `crates/storyos-server/src/lib.rs`). */
export const refusedSave = () => jsonResponse({ schema_id: "storyos.problem.v1", code: "invalid_request_shape",
  message: "The request does not match its closed schema." }, 422);
/** The answer to an Activity read of a tab with no login. It stops the editor. */
export const refusedActivity = () => jsonResponse({ schema_id: "storyos.problem.v1", code: "authentication_required",
  message: "Authentication is required." }, 401);
let authorTime = 0;
/** The author waits this time before the next input. The default is a pause that ends an undo step. */
export const authorWaits = (milliseconds = 501) => { authorTime += milliseconds; };

/**
 * Opens the workspace of Chapter A with the writer at the address `path`. The stay timers of the pointer wait until the test runs them; each
 * other timer is a real timer.
 */
export async function openWorkspace(prepare: (server: ReturnType<typeof arrivalServer>["server"]) => void = () => {},
  { editable = true, path = `/projects/${PROJECT}` } = {}) {
  const { scenario, server, fetchImpl } = arrivalServer();
  servers.push(server);
  prepare(server);
  await deleteJournal(scenario.journalName);
  document.body.innerHTML = '<main id="app"></main>';
  const stays: Timer[] = [];
  // After `holdPauses()`, the typing pause of the search ends only when the test calls `pause()`.
  let pausesHeld = false;
  const pauses: Timer[] = [];
  // After `stopIdle()`, an idle timer of the Author Edit batch, and the timer of the next try of a save, run only when the test calls `runIdle()`.
  let idleStopped = false;
  const idles: { callback: () => void; cleared: boolean }[] = [];
  const stopIdle = (stops = true) => { idleStopped = stops; };
  /** Runs each idle timer that is not cleared, and gives false when no idle timer waits. */
  const runIdle = () => {
    const live = idles.filter((idle) => !idle.cleared);
    for (const idle of live) {
      idle.cleared = true;
      idle.callback();
    }
    return live.length > 0;
  };
  /** The number of the idle timers that wait. */
  const idleCount = () => idles.filter((idle) => !idle.cleared).length;
  const writingTimers: Parameters<typeof mountStage1View>[1]["writingTimers"] = {
    setTimeoutImpl: (callback, timeout) => timeout === POINTER_STAY_MS
      ? -stays.push({ callback, cleared: false, fired: false })
      : idleStopped && timeout >= AUTHOR_EDIT_BATCH_IDLE_MS ? -100_000 - idles.push({ callback, cleared: false })
      : globalThis.setTimeout(callback, timeout),
    clearTimeoutImpl: (timer) => {
      if (typeof timer !== "number" || timer >= 0) globalThis.clearTimeout(timer);
      else if (timer <= -100_000) idles[-timer - 100_001]!.cleared = true;
      else stays[-timer - 1]!.cleared = true;
    },
  };
  const searchTimers: Parameters<typeof mountStage1View>[1]["searchTimers"] = {
    setTimeoutImpl: (callback, timeout) => pausesHeld && timeout === SEARCH_PAUSE_MS
      ? -pauses.push({ callback, cleared: false, fired: false }) : globalThis.setTimeout(callback, timeout),
    clearTimeoutImpl: (timer) => {
      if (typeof timer !== "number" || timer >= 0) globalThis.clearTimeout(timer);
      else pauses[-timer - 1]!.cleared = true;
    },
  };
  // The timers of the saves are the ones of the page.
  pageTexts.timers = writingTimers;
  let own = pageFetch(fetchImpl);
  const loaded = await loadStoryOSWebState({ documentImpl: document,
    locationImpl: { origin: location.origin, pathname: path },
    fetchImpl: own.fetchImpl, indexedDBImpl: indexedDB, cryptoImpl: crypto });
  let view = mountStage1View(loaded.root, { ...loaded, writingTimers, searchTimers });
  // An open of the Project after a decision can outlive its test. Its answer would give the next test the texts of this page.
  unmounts.push(() => { own.end(); view.unmount(); });
  let root = loaded.root;
  let lastLoad = loaded;
  /**
   * Loads the page again in the same tab, with the same store and the same stored Editor Session. The page before it sends
   * nothing more, and after a `crash` it also writes nothing more. `between` runs while no page is open.
   */
  const reload = async (_real = false, { crash = false, between = async () => {} } = {}) => {
    own.end();
    if (crash) closeTrackedDatabases(openDatabases);
    view.unmount();
    await endPage({ crash });
    own = pageFetch(fetchImpl);
    closeTrackedDatabases(openDatabases);
    await between();
    document.body.innerHTML = '<main id="app"></main>';
    lastLoad = await loadStoryOSWebState({ documentImpl: document,
      locationImpl: { origin: location.origin, pathname: `/projects/${PROJECT}` },
      fetchImpl: own.fetchImpl, indexedDBImpl: indexedDB, cryptoImpl: crypto });
    view = mountStage1View(lastLoad.root, { ...lastLoad, writingTimers, searchTimers });
    root = lastLoad.root;
    await expect.poll(() => root.querySelector("[data-save-state], .no-chapter-line")).not.toBeNull();
  };
  /** The button of a Chapter in the tree. */
  const button = (chapterId: string) => root.querySelector<HTMLButtonElement>(`.tree-panel button[data-chapter-id="${chapterId}"]`)!;
  await expect.poll(() => root.querySelector(`.tree-panel button[data-chapter-id="${CHAPTER_C}"]`)).not.toBeNull();
  const saveState = () => root.querySelector("[data-save-state]")?.getAttribute("data-save-state");
  const failure = () => root.querySelector("[data-editor-failure]")?.getAttribute("data-editor-failure");
  await expect.poll(() => {
    const now = manuscriptIsEditable(manuscriptEditor(root, window));
    if (now === editable) return now;
    // The failure of the test tells why the editor stopped: an editor that did not open has only the error of its open.
    const opened = loaded.state.kind === "project-ready" ? loaded.state.editor : undefined;
    const error = opened?.kind === "editor-read-only-recovery" ? opened.error : undefined;
    // A `DOMException`, for example of the Journal, has no stack.
    return { editable: now, save: saveState(), failure: failure(), editor: opened?.kind, error: String(error),
      status: (error as { status?: number } | undefined)?.status, stack: (error as Error | undefined)?.stack };
  }).toBe(editable);
  const editor = () => manuscriptEditor(root, window);
  const shown = () => ({ title: withoutNumber(root.querySelector(".editor-panel h2")?.textContent), body: manuscriptBody(editor()),
    editable: manuscriptIsEditable(editor()), alert: root.querySelector('.editor-panel [role="alert"]')?.textContent });
  /**
   * The screen when no arrival is in progress. An Arriving Chapter can be editable, so during an arrival the result has
   * one more key, `arriving`, and is not equal to the screen of a ready editor.
   */
  const ready = () => {
    const arriving = root.querySelector("[data-arrival-no-open-suggestion]")?.getAttribute("data-arrival-no-open-suggestion");
    return { ...shown(), ...(arriving === "" ? {} : { arriving }) };
  };
  /** Waits until the own editor of the Chapter `title` takes input. */
  const opened = (title: string) => expect.poll(() => {
    const now = ready();
    return [now.title, now.editable, "arriving" in now];
  }, { timeout: 5_000 }).toEqual([title, true, false]);
  /** The fact "no open suggestion" of the Arriving Chapter on the screen. */
  const fact = () => root.querySelector("[data-arrival-no-open-suggestion]")?.getAttribute("data-arrival-no-open-suggestion");
  const pointer = (chapterId: string, inside: boolean, row: HTMLElement = button(chapterId)) => row
    .dispatchEvent(new PointerEvent(inside ? "pointerover" : "pointerout", { bubbles: true }));
  /** Runs each stay timer that waits. */
  const stay = () => {
    const waiting = stays.filter((timer) => !timer.cleared && !timer.fired);
    for (const timer of waiting) { timer.fired = true; timer.callback(); }
    return waiting.length;
  };
  /** The number of stay timers that a stay of the pointer on a Chapter starts. A Chapter with a copy starts none. */
  const stayTimers = (chapterId: string, row?: HTMLElement) => {
    const early = new Set(stays);
    pointer(chapterId, true, row);
    const started = stays.filter((timer) => !early.has(timer) && !timer.cleared && !timer.fired).length;
    pointer(chapterId, false, row);
    return started;
  };
  /**
   * Keeps the pointer on a Chapter until the tab has its copy. A copy with no fact "no open suggestion" reads its open
   * suggestions again at each stay (#1934). Such a read starts only after the copy has text, so then the helper waits
   * for one such read and its answer. `row` is another row of the Chapter, for example a search match.
   */
  const copy = async (chapterId: string, row?: HTMLElement) => {
    const list = openProposals(chapterId);
    const lists = (names: readonly string[]) => names.filter((name) => name === list).length;
    // The real pointer can be on another Chapter, whose timer is not of this stay. A Chapter with a copy starts none.
    const early = new Set(stays);
    pointer(chapterId, true, row);
    for (const timer of stays.filter((each) => !early.has(each))) { timer.fired = true; timer.callback(); }
    pointer(chapterId, false, row);
    await expect.poll(() => [`GET ${P}/chapters/${chapterId}`, list].every((name) => server.answered.includes(name)))
      .toBe(true);
    const before = lists(server.requests);
    await expect.poll(() => {
      if (stayTimers(chapterId, row) === 0) return true;
      pointer(chapterId, true, row);
      stay();
      pointer(chapterId, false, row);
      return lists(server.requests) > before;
    }).toBe(true);
    await expect.poll(() => lists(server.answered)).toBe(lists(server.requests));
  };
  // Each read of the open answered before a test starts, so no read of the open comes after `requests.length`. A read
  // that the test holds in `prepare` waits until the test releases it.
  const openReads = [openProposals(server.currentChapter()), `GET ${P}/assistance`, `GET ${P}/skills`, `GET ${P}/manuscript/tree`,
    ACTIVITY, `GET ${P}/manuscript/statistics`];
  if (editable) {
    await expect.poll(() => openReads.filter((name) => !server.answered.includes(name) && !server.isHeld(name)))
      .toEqual([]);
    // The assistant panel reads the list of Conversations after the reads above (ADR 0175).
    const list = `GET ${P}/conversations`;
    await expect.poll(() => server.answered.includes(list) || [...openReads, list].some((name) => server.isHeld(name))).toBe(true);
  }
  /** The sentence of the Activity status. */
  const activity = () => root.querySelector("[data-activity-resync]")?.textContent;
  /** The text of the save state in the footer of the editor. */
  const footer = () => root.querySelector("[data-save-state]")?.textContent;
  /**
   * Types `text` with trusted input: at the end of the shown editor when it is editable. A read-only editor cannot have
   * the focus, so then the key goes to the Chapter button in the contents, which has the focus after a click.
   */
  const typeAtEnd = async (text: string, chapterId = CHAPTER_B) => {
    if (manuscriptIsEditable(editor())) focusManuscriptEnd(editor(), window);
    else button(chapterId).focus();
    await applyTrustedInput({ operation: "insert_text", text });
  };
  /** Holds each later typing pause of the search. */
  const holdPauses = () => { pausesHeld = true; };
  /** Ends each typing pause that waits, and gives their number. */
  const pause = () => {
    const waiting = pauses.filter((timer) => !timer.cleared && !timer.fired);
    for (const timer of waiting) { timer.fired = true; timer.callback(); }
    return waiting.length;
  };
  return { server, fetchImpl, root, button, editor, shown, ready, opened, fact, pointer, stay, stays, stayTimers, copy,
    holdPauses, pause,
    saveState, failure, activity, footer,
    typeAtEnd, stopIdle, runIdle, idles: idleCount, reload, page: () => root,
    /** The workspace of the Editor Session of the last load of the page. */
    workspace: () => {
      if (lastLoad.state.kind !== "project-ready" || lastLoad.state.editor.kind !== "editor-ready") {
        throw new Error("The editor is not ready");
      }
      return lastLoad.state.editor;
    },
    journal: scenario.journalName };
}


export const RUN = "018f0000-0000-7001-8000-000000000c81";
/** The one open suggestion of Chapter A: a replacement of its Block. `fields` changes fields of the Proposal. */
export function suggestBlockEdit(server: ReturnType<typeof arrivalServer>["server"], fields: object = {}) {
  const revision = "018f0000-0000-7001-8000-000000000474";
  server.lists[CHAPTER] = revision;
  const { project_scope: { project_id: fixtureProject }, proposal } = proposalFixture;
  const answer = JSON.stringify({ ...proposalFixture,
    proposal: { ...proposal, proposal_id: PROPOSAL, revision_id: revision, chapter_id: CHAPTER,
      manuscript_block_id: BLOCK, base_authoritative_revision_id: REVISION,
      source: { kind: "agent_run_decision", run_id: "018f0000-0000-7001-8000-000000000472",
        decision_id: "018f0000-0000-7001-8000-000000000473" },
      operations: proposal.operations.map((operation) => ({ ...operation, manuscript_block_id: BLOCK })), ...fields } })
    .replaceAll(fixtureProject, PROJECT);
  server.routes.set(`GET ${P}/proposals/${PROPOSAL}`, () => jsonResponse(JSON.parse(answer)));
}
export const LOCATION = { chapter_id: CHAPTER_C, manuscript_block_id: BLOCK,
  base_authoritative_revision_id: "018f0000-0000-7001-8000-000000000806", candidate_text: "Gamma two.",
  explanation: "Keep the voice.", current: null, outcome: { kind: "opened", proposal_id: PROPOSAL,
    operation_id: "018f0000-0000-7001-8000-000000000c85", revision_id: "018f0000-0000-7001-8000-000000000c86",
    validation_receipt_id: "018f0000-0000-7001-8000-000000000c87" } };

/** Stores an assistant request of this tab whose completed Run from `chapterId` opened a Proposal at `locations`. */
export function seedRun(server: ReturnType<typeof arrivalServer>["server"], chapterId: string, locations: object[]) {
  const scope = { owner_user_id: OWNER, project_id: PROJECT };
  sessionStorage.setItem(`prose_request:${OWNER}:${PROJECT}`, JSON.stringify({ scope, message: "Help.", chapterId,
    correlationId: "018f0000-0000-7001-8000-000000000c82", idempotencyKey: "018f0000-0000-7001-8000-000000000c83",
    runId: RUN, conversationId: agentRunFixture.conversation_id }));
  server.assistance = true;
  // The results give the Proposal of the Decision, as the Run read gives them (issue 2530).
  server.run = { ...agentRunFixture, project_scope: scope, run_id: RUN, status: "completed",
    results: [{ kind: "proposal", decision_id: "018f0000-0000-7001-8000-000000000473", proposal_id: PROPOSAL, locations }],
    decision: { kind: "prose_change", decision_id: "018f0000-0000-7001-8000-000000000473", selected: true,
      text: "Kept the voice.", producer_input: "[]", locations, continuation: { kind: "absent" },
      authoritative: false, opened_proposal: { kind: "present", proposal_id: PROPOSAL } } };
}

/** As `seedRun`, and the Run is the source of each Proposal of the open suggestions. */
export function seedSourceRun(server: ReturnType<typeof arrivalServer>["server"], chapterId: string, locations: object[]) {
  seedRun(server, chapterId, locations);
  for (const [key, value] of Object.entries({ ...sessionStorage })) {
    sessionStorage.setItem(key, String(value).replaceAll(RUN, SOURCE_RUN));
  }
  server.run = { ...server.run!, run_id: SOURCE_RUN };
}

export const SOURCE_RUN = "018f0000-0000-7001-8000-000000000472";
export const JUMP_PROPOSAL = "018f0000-0000-7001-8000-000000000c90";
/** A Run of this tab with one open change, of the Block `blockId` in `chapterId`. Its row in the panel is `JUMP`. */
export function suggestFromRun(server: ReturnType<typeof arrivalServer>["server"], chapterId = CHAPTER_C, blockId = BLOCK) {
  const [operation, revision] = ["018f0000-0000-7001-8000-000000000c91", "018f0000-0000-7001-8000-000000000c92"];
  const text = () => server.texts[chapterId]!;
  const target = { manuscript_block_id: blockId, candidate_text: LOCATION.candidate_text };
  seedSourceRun(server, chapterId, [{ ...LOCATION, ...target, chapter_id: chapterId, base_authoritative_revision_id: text().revision,
    outcome: { ...LOCATION.outcome, proposal_id: JUMP_PROPOSAL, operation_id: operation, revision_id: revision } }]);
  server.run = JSON.parse(JSON.stringify(server.run).replaceAll(PROPOSAL, JUMP_PROPOSAL)) as NonNullable<typeof server.run>;
  server.derived.push([JUMP_PROPOSAL, revision, chapterId]);
  const { proposal } = proposalFixture;
  server.routes.set(`GET ${P}/proposals/${JUMP_PROPOSAL}`, () => jsonResponse({ ...proposalFixture,
    project_scope: { owner_user_id: OWNER, project_id: PROJECT }, proposal: { ...proposal, ...target, proposal_id: JUMP_PROPOSAL,
      revision_id: revision, chapter_id: chapterId, base_authoritative_revision_id: text().revision, operation_id: operation,
      source: { kind: "agent_run_decision", run_id: SOURCE_RUN, decision_id: "018f0000-0000-7001-8000-000000000473" },
      operations: proposal.operations.map((item) => ({ ...item, ...target, operation_id: operation,
        base_text: text().blocks?.find((block) => block.manuscript_block_id === blockId)?.text ?? text().body })) } }));
}
/** The row of the change of `suggestFromRun`: a click goes to its candidate. */
export const JUMP = "[data-proposal-location]";

/** An `agent_run_created` event at stream position 1. */
export async function runEvent() {
  const payload = { kind: "agent_run_created", project_agent_id: "018f0000-0000-7001-8000-000000000451",
    conversation_id: "018f0000-0000-7001-8000-000000000452",
    memory_settings_revision: "018f0000-0000-7001-8000-000000000453", run_id: "018f0000-0000-7001-8000-000000000454" };
  const base = await createAppliedActivityEvent({ eventId: "018f0000-0000-7001-8000-000000000455",
    commandId: "018f0000-0000-7001-8000-000000000456", receiptId: "018f0000-0000-7001-8000-000000000457",
    correlationId: "018f0000-0000-7001-8000-000000000458", revisionId: REVISION,
    commitId: "018f0000-0000-7001-8000-000000000459", sequence: "1", occurredAt: "2026-08-20T04:00:01.000Z" });
  return { ...base, event_schema: "storyos.event.agent-run-created.v1", event_kind: "agent_run_created",
    aggregate_ref: { kind: "agent_run", id: payload.run_id }, payload,
    payload_digest: { ...base.payload_digest, value_hex_lowercase: await sha256(JSON.stringify(payload)) } };
}
