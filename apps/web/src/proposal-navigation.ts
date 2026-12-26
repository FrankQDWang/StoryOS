import type { GetProposalResponse, ProjectScope, SetCurrentChapterResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { getProposal } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { openControlledProject } from "./boot.ts";
import { chapterSwitchRecoveryMessage, openSelectedChapter } from "./chapter-navigation.ts";
import type { EditorSessionWritingController } from "./editor-session-writing.ts";
import { setOwnedCurrentChapter, SkippedCurrentChapterError, UnknownCurrentChapterResultError }
  from "./set-current-chapter.ts";
import type { ProjectReadyState, ControlledProjectState } from "./editor-types.ts";
import type { ProposalLocator } from "./block-proposal-display.tsx";
import { proposalLocatorOf } from "./proposal-read-cache.ts";

export type ProposalFocus = { proposalId: string; operationId: string; revisionId: string; blockId: string };
export type ProposalDestination = { chapterId: string; focus?: ProposalFocus };
/**
 * The navigations of one view, in order. `movedBy` is the writing controller of the editor whose Editor Session base an
 * earlier navigation moved (#1911).
 */
export type ProposalNavigation = { sequence: number; queue: Promise<void>; movedBy?: EditorSessionWritingController;
  /** The sequence of the navigation that did not end. */
  running?: number | undefined };
/** True from the click of a navigation to its end. A later choice of the author ends it at once. */
export const navigationRuns = (navigation: ProposalNavigation): boolean => navigation.running === navigation.sequence;
/** The end of the command of a navigation: it moved the Editor Session base, it did not, or its result is not known. */
export type NavigationCommandEnd = { kind: "moved"; currentChapterId: string } | { kind: "not_moved" } | { kind: "unknown" };

function matchesDestination(response: GetProposalResponse, scope: ProjectScope,
  destination: ProposalDestination): boolean {
  const proposal = response.proposal;
  const focus = destination.focus!;
  return response.project_scope.owner_user_id === scope.owner_user_id
    && response.project_scope.project_id === scope.project_id
    && proposal.proposal_id === focus.proposalId && proposal.chapter_id === destination.chapterId
    && proposal.revision_id === focus.revisionId && proposal.closure === "open"
    && proposal.operations.some((operation) => operation.operation_id === focus.operationId
      && operation.manuscript_block_id === focus.blockId && operation.resolution === "pending"
      && operation.reservation_state === "unresolved");
}

export function navigateProposal(options: {
  state: ProjectReadyState;
  destination: ProposalDestination;
  navigation: ProposalNavigation;
  writing: EditorSessionWritingController | undefined;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  /** The command of the navigation went out. Until its answer, the Server can move the Editor Session base. */
  onCommandSent: () => void;
  /** The quiet step ended. False when the page opens another Chapter for an Author Undo, and keeps the navigation. */
  goesOn: () => boolean;
  /**
   * The command of the navigation ended, also when a later choice of the author made the navigation stale.
   */
  onCommandEnded: (end: NavigationCommandEnd) => void;
  onOpened: (state: ControlledProjectState, focus?: ProposalFocus, notice?: string) => void;
  onLocator: (locator: ProposalLocator) => void;
  onFailure: (message: string) => void;
}): void {
  const { navigation, destination, state, baseUrl, fetchImpl, cryptoImpl } = options;
  const sequence = ++navigation.sequence;
  navigation.running = sequence;
  const latest = () => navigation.sequence === sequence;
  navigation.queue = navigation.queue.then(async () => {
    if (!latest()) return;
    try {
      // An earlier navigation moved the base of this editor and settled its input, and its reopen wrote a new base to
      // the Local Edit Journal, so only the incomplete-input check applies (#1911).
      const moved = options.writing !== undefined && navigation.movedBy === options.writing;
      const quiet = moved
        ? options.writing!.hasIncompleteInput() ? { kind: "refused", reason: undefined } as const : { kind: "ran" } as const
        : await options.writing?.runAfterQuiesce("settled", async () => { options.writing!.abandonUndo("command"); });
      if (!options.goesOn() || !latest()) return;
      if (quiet?.kind === "refused" && (quiet.reason === "decision_runs" || quiet.reason === "decision_unconfirmed")) {
        throw new Error(chapterSwitchRecoveryMessage(quiet.reason));
      }
      if (quiet?.kind !== "ran" || state.editor.kind !== "editor-ready") throw new Error("请先完成当前输入。");
      const scope = state.project.project_scope;
      const focus = destination.focus;
      if (focus !== undefined) {
        const response = await getProposal({ baseUrl, fetchImpl, projectId: scope.project_id,
          proposalId: focus.proposalId });
        if (!latest()) return;
        const proposal = response.proposal;
        if (!matchesDestination(response, scope, destination)) throw new Error("候选位置已变化，请检查本次结果。");
        const locator = proposalLocatorOf(proposal.proposal_id, proposal.source);
        if (locator !== undefined) options.onLocator(locator);
      }
      const opened = await openSelectedChapter({ baseUrl, fetchImpl, projectId: scope.project_id,
        chapterId: destination.chapterId, expectedScope: scope });
      if (!latest()) return;
      if (opened.kind !== "opened" || focus !== undefined
        && !opened.chapter.chapter.current_revision.blocks.some((block) => block.manuscript_block_id === focus.blockId)) {
        throw new Error("无法打开候选位置。");
      }
      // No view shows this open, so it starts no read of the view.
      const current = await openControlledProject({ baseUrl, fetchImpl, cryptoImpl, projectId: scope.project_id,
        viewReads: false });
      if (!latest()) return;
      if (current.kind !== "project-ready" || current.editor.kind !== "editor-ready"
        || current.project.project.open.kind !== "current_chapter") throw new Error("无法打开写作会话。");
      let sent = false;
      let unknown = false;
      let switched: SetCurrentChapterResponse | undefined;
      try {
        switched = await setOwnedCurrentChapter({ baseUrl, fetchImpl, cryptoImpl, projectId: scope.project_id,
          chapterId: destination.chapterId, expectedCurrentChapterId: current.project.project.open.current_chapter_id,
          expectedTargetRevisionId: opened.chapter.chapter.current_revision.revision_id,
          editorSessionId: current.editor.session.editor_session.editor_session_id,
          // A later choice of the author after the Command Challenge replaces the command before it goes out.
          proceed: () => {
            if (!latest()) return false;
            sent = true;
            options.onCommandSent();
            return true;
          } }).catch((error: unknown) => {
          if (error instanceof SkippedCurrentChapterError) return undefined;
          unknown = error instanceof UnknownCurrentChapterResultError;
          throw unknown ? new Error("无法打开写作会话。") : error;
        });
      } finally {
        if (sent) {
          if (switched?.effect.kind === "authoritative_applied" && options.writing !== undefined) {
            navigation.movedBy = options.writing;
          }
          options.onCommandEnded(unknown ? { kind: "unknown" } : switched?.effect.kind === "authoritative_applied"
            ? { kind: "moved", currentChapterId: switched.effect.current_chapter_id } : { kind: "not_moved" });
        }
      }
      if (switched === undefined || !latest()) return;
      if (switched.effect.kind !== "authoritative_applied" && switched.effect.kind !== "no_effect") {
        throw new Error("无法打开写作会话。");
      }
      const next = await openControlledProject({ baseUrl, fetchImpl, cryptoImpl, projectId: scope.project_id });
      if (!latest()) return;
      if (next.kind !== "project-ready" || next.editor.kind !== "editor-ready"
        || next.chapter.chapter.chapter_id !== destination.chapterId
        || next.project.project_scope.owner_user_id !== scope.owner_user_id
        || next.project.project_scope.project_id !== scope.project_id) throw new Error("无法打开写作会话。");
      if (focus !== undefined) {
        try {
          if (!next.chapter.chapter.current_revision.blocks.some((block) => block.manuscript_block_id === focus.blockId)) {
            throw new Error("Candidate Block changed");
          }
          const response = await getProposal({ baseUrl, fetchImpl, projectId: scope.project_id,
            proposalId: focus.proposalId });
          if (!latest()) return;
          if (!matchesDestination(response, scope, destination)) throw new Error("Candidate changed");
        } catch {
          if (latest()) options.onOpened(next, undefined, "候选位置已变化，请检查本次结果。");
          return;
        }
      }
      options.onOpened(next, focus);
    } catch (error) {
      if (latest()) options.onFailure(error instanceof Error ? error.message : "无法打开候选位置。");
    } finally {
      if (navigation.running === sequence) navigation.running = undefined;
    }
  });
}
