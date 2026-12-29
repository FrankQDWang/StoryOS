import { editsProject } from "./project-edit-lock.ts";
import { inOtherTab, type ProjectEditView, useProjectEdit } from "./use-project-edit.ts";
import { ReadOnlyLine, ReadOnlyTab, useReadOnlyTab } from "./read-only-line.tsx";
import type { EditLimit } from "./author-edit-limit.ts";
import { LocalRecoveryPanel, StoredRecoveryPanel } from "./local-recovery-panel.tsx";
import {
  useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";

import {
  createProject,
  listProjects,
  RELEASE_1_OPERATIONS,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  FirstLine,
  GetChapterResponse,
  GetManuscriptTreeResponse,
  GetProjectResponse,
  ProjectOpenState,
  ProjectListItem,
  StoryOSQueryOptions,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { openControlledProject, readCurrentChapter, reopenControlledProject } from "./boot.ts";
import { type ActEnd, type AuthorQueue, createAuthorQueue, isCommand, isDecision, isWork, queueRests, type QueueView, undosOf } from "./author-queue.ts";
import { DECISION_SEND_LIMIT_MS, limitedFetch, openFetch, stoppedFetch } from "./decision-request-limit.ts";
import { acceptedSession, nameEditorSession } from "./editor-session.ts";
import type { UnsavedTexts } from "./text-owner.ts";
import { closeUnsavedTexts, leaveProject } from "./unsaved-texts.ts";
import {
  chapterSwitchRecoveryMessage,
  openSelectedChapter,
  selectedChapterSurface,
} from "./chapter-navigation.ts";
import { ArrivalNoticeSlot, type ArrivalNotice, type UnsavedArrival } from "./arrival-notice.tsx";
import type { KeptCaret } from "./kept-caret.ts";
import { createArrivalInput, type ArrivalInput, type EditorSelection } from "./arrival-input.ts";
import { ManuscriptMore, type HistoryControls } from "./manuscript-more.tsx";
import { leavesEmptyProject, type ProjectOpen, useEmptyProjectUndo } from "./empty-project-undo.ts";
import { AUTHOR_UNDO_UNAVAILABLE_MESSAGES, AUTHOR_UNDO_UNCHANGED_MESSAGE } from "./undo-sentences.ts";
import { createChapterHistories, type ChapterHistories } from "./chapter-edit-history.ts";
import { UndoPresses } from "./undo-presses.ts";
import { chapterText, createChapterCopies, editorParagraphs, type ChapterCopies } from "./chapter-copies.ts";
import type {
  ControlledProjectState,
  PendingEditProjection,
  ProjectActivityEvent,
  ProjectReadyState,
} from "./editor-types.ts";
import type { PageTimers } from "./page-timers.ts";
import { AuthorUndoLaterChapterError, AuthorUndoUnavailableError, AuthorUndoUnchangedError } from "./undo-run.ts";
import { useUndoing } from "./use-author-undo.ts";
import {
  createEditorSessionWritingController, type EditorSessionWritingController } from "./editor-session-writing.ts";
import { ParagraphFirstLine } from "./manuscript-editor.tsx";
import type { FirstLineSetting } from "./body-text-section.tsx";
import { withOneRetry } from "./owned-command.ts";
import { fieldsOf, useProjectFields } from "./project-fields.ts";
import { type CreateChapterAct, type NewChapterPress, type NewChapters, newChapterView, pressNewChapter, saveStateWith, useNewChapters }
  from "./new-chapter.tsx";
import { createRetryPauses, type RetryPauses } from "./retry-pauses.ts";
import {
  ArrivingEditor,
  BlockProposalDisplay,
} from "./block-proposal-display.tsx";
import type { DecisionSentenceStore, ProposalLocator, SuggestionReadPart } from "./block-proposal-display.tsx";
import type { ReplacedVersionsSource } from "./replaced-answer-candidates.ts";
import { type SearchPlace, useManuscriptSearch } from "./manuscript-search.tsx";
import { ManuscriptStatisticsPanel } from "./manuscript-statistics.tsx";
import { ManuscriptExport } from "./manuscript-readable-export.tsx";
import { ACTIVITY_STOPPED_MESSAGE, ProjectActivityStatus } from "./project-activity-status.tsx";
import type { ActivityTabPosition } from "./project-activity-sync.ts";
import { ManuscriptTree } from "./manuscript-tree.tsx";
import { type AuthorAct, leavesOf, type TreeItem } from "./tree-acts.ts";
import { focusIsFree, type TreeChanges, useTreeChanges } from "./tree-change.ts";
import { sendTreeCommand } from "./tree-command.ts";
import { createShownWork, type ShownWork } from "./shown-work.ts";
import { lastTreeRead, startTreeRead, type TreeRead } from "./manuscript-tree-read.ts";
import { relabelDraftReferences } from "./selection-reference-draft.ts";
import type { ManuscriptParagraph } from "./manuscript-doc.ts";
import {
  HISTORICAL_ACKNOWLEDGEMENT_MESSAGE,
  historicalAcknowledgementUnavailable,
} from "./historical-acknowledgement.ts";
import { type ProjectChange, type ProjectTarget, useProjectChanges } from "./project-change.ts";
import { confirmProjectDeleted, removeProjectCopies, sweepProjectCopies } from "./delete-project.ts";
import { ProjectDeleteDialog } from "./project-delete-dialog.tsx";
import { isProjectDeleted, onProjectDeleted } from "./project-deleted.ts";
import { UnknownCurrentChapterResultError, setOwnedCurrentChapter }
  from "./set-current-chapter.ts";
import { navigateProposal, navigationRuns, type ProposalDestination, type ProposalFocus, type ProposalNavigation }
  from "./proposal-navigation.ts";
import { ProjectSettingsLink } from "./project-settings.tsx";
import { useSettingsCard, type SettingsControl } from "./settings-card-host.tsx";
import { projectPath, useTabTitle, workspaceTabTitle } from "./project-address.tsx";
import { Menu, placeOf, type MenuOpening } from "./menu.tsx";
import { keepLastPlace, type LastPlace, lastPlaceOf } from "./last-place.ts";
import { chooseChapter, chooseJump, jumpAfterWait, onAuthorAct } from "./chapter-open-focus.ts";
import { SymbolButton } from "./symbol-button.tsx";
import { MoreSymbol } from "./ui-symbols.tsx";
import { ProjectTitle, TreeTop } from "./tree-top.tsx";
import { useProjectRename } from "./project-rename.tsx";
import { SaveStateText } from "./save-state-line.tsx";
import { WritingWorkspace } from "./writing-workspace.tsx";
import type { OpenResult } from "./writing-assistant-panel.tsx";
import { ADDRESS_CHAPTER_NOT_FOUND_SENTENCE, useAddressChapter } from "./address-chapter.ts";
import { SECURITY_POLICY_REVISION, uuidV7 } from "./client-identity.ts";

interface Stage1ViewProps {
  state: ControlledProjectState;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  /** The timers of the Editor Session writing controller. The default is the global timers. */
  writingTimers?: PageTimers | undefined;
  /** True when the page loaded the settings address: the workspace opens with the settings card. */
  settingsShown?: boolean | undefined;
  /** The timer of the typing pause of the manuscript search. The default is the global timers. */
  searchTimers?: PageTimers | undefined;
}


interface ProjectReadyViewProps extends Omit<Stage1ViewProps, "state"> {
  state: ProjectReadyState;
  projectEdit: ProjectEditView;
  settingsControl: SettingsControl;
  proposalNavigation: ProposalNavigation;
  proposalFocus: ProposalFocus | undefined;
  proposalLocatorStore: Map<string, ProposalLocator[]>;
  onProposalOpened: (state: ControlledProjectState, focus?: ProposalFocus) => void;
  shows: ShowProject;
  /** The title and the revision of the Project, with a waiting rename over them. */
  name: ProjectChange;
  /** The default first line of the paragraphs, with a waiting change over it (ADR 0126). */
  paragraphFirstLine: FirstLine;
  /** The events of the Activity of the Project after the position of the tab. */
  onProjectActivity: (events: readonly ProjectActivityEvent[]) => void;
  unsavedNotice: ArrivalNotice;
  authorQueue: AuthorQueue;
  /** The new Chapter that the author sees in the place of the one of the Editor Session. */
  newChapters: NewChapters;
  /** The undo and redo steps of each Chapter. They live longer than each editor part. */
  histories: ChapterHistories;
  /** The caret that the next editor part of its Chapter takes: of a focused Arriving Chapter, or of a new Chapter. */
  caretStore: { current: ChapterCaret | undefined };
  /** The waiting selection. It stays through the change of the editor part (ADR 0105). */
  waitingStore: { current: WaitingSelection | undefined };
  /** The pauses before the next open of a new Chapter that failed. */
  openPauses: RetryPauses;
}

/**
 * Shows `next`: the one way for each step of the page that can start an editor again. An open composition in a new Chapter ends
 * before it, and with none this is one task. The new Chapter keeps its caret, also when the page opens it now. With `anew`,
 * the editor part also starts again on the same base, and `caret` is for the next part of its Chapter. False, and nothing
 * shows, when `still` is false after the wait.
 */
type ShowProject = (next: ControlledProjectState, options?: { anew?: boolean; still?: () => boolean; caret?: ChapterCaret | undefined })
  => Promise<boolean>;

/** The commands of the editor part that the contents list and the assistant panel start. */
interface ProjectEditorHandle {
  /** `contents` is true for a selection in the contents: the selected Chapter is on the screen at once (ADR 0105). */
  selectChapter: (chapterId: string, contents?: boolean, toField?: boolean) => Promise<boolean>;
  /** False while a structure command, such as the delete of a Chapter, refuses a selection in the contents. */
  takesSelection: () => boolean;
  removeChapter: (chapterId: string) => void;
  removeVolume: (volumeId: string) => void;
  /** The steps around the command of a delete: the editor rests before it, and after it the Project opens again only when the editor needs that. */
  deleteSteps: (act: Extract<AuthorAct, { kind: "delete" }>, go: () => Promise<ActEnd>) => Promise<void>;
  navigateProposal: (destination: ProposalDestination) => void;
  openedProposal: (locator: ProposalLocator) => void;
  /** Opens the Chapter of a search match when the editor does not show it, and then selects the match (#2092). */
  showPlace: (place: SearchPlace) => void;
  /** A report of a Proposal of a Run read of the assistant panel, with the Proposal state of its change location. */
  reportedProposal: (locator: ProposalLocator, state: string) => void;
  showRecovery: (sentence: string) => void;
  /** An act of the author ends the sentence of an Author Undo, and an Undo whose command did not go out. */
  endUndo: (counted: boolean) => void;
  /** Saves the input of the writing controller of this part. False when the part shows 需要处理. */
  saved: () => Promise<boolean>;
}

/** The state of the editor part that the contents list and the assistant panel show. */
interface ProjectEditorStatus {
  /** The Chapter of the part: the one that it goes to, or else the one that it has. */
  chapterId: string;
  canSubmit: boolean;
  /** True when only the automatic save in progress blocks a send. A send then waits for it. */
  waitsForSave: boolean;
  /** The Chapter whose text the editor part shows: the Arriving Chapter only when it has a copy, and its heading. */
  shown: { chapterId: string; title: string };
  /** The Server revision of the Chapter that the part has. */
  revision?: { chapterId: string; id: string };
}

interface ProjectEditorViewProps extends ProjectReadyViewProps {
  /** The last tree read. */
  tree: GetManuscriptTreeResponse | undefined;
  /** The tree with the change that the Server did not confirm, for the labels of new Selection References. */
  shownTree: GetManuscriptTreeResponse | undefined;
  /** The latest name that the tree had for each Chapter. */
  chapterNames: ReadonlyMap<string, string>;
  treeChanges: TreeChanges;
  /** The state of the open whose read gave `tree`, and `first` when that read is the first tree read of the open. */
  treeOpen: { open: unknown; first: boolean } | undefined;
  handle: { current: ProjectEditorHandle | undefined };
  /** The Chapter of the editor part that shows now (`ProjectEditorStatus.chapterId`), also for an earlier part. */
  partChapterRef: { readonly current: string };
  /** What the editor gives to the ⋯. */
  historyControls: { current: HistoryControls | null };
  /** The work that the page shows and the Server does not have (#2342). It lives longer than each editor part. */
  shownWork: ShownWork;
  /** An act of the page starts, so it ends the presses of ⌘Z that wait and do not show. */
  actBegins: (act?: Parameters<ChapterHistories["begins"]>[0]) => void;
  onStatus: (status: ProjectEditorStatus) => void;
  /** An Author Undo reversed a command of the manuscript tree. */
  onUndoTree: () => Promise<void>;
  copies: ChapterCopies;
  /** The Arrival Input that a switch gives to the next editor part for its hand-over (ADR 0105). */
  handOverStore: { current: ArrivalInput | undefined };
  /** The search match that the next editor part of its Chapter selects: of a switch that a search result started. */
  placeStore: { current: SearchPlace | undefined };
  /** The sentence of an Author Undo that the page shows. The next editor part shows it too. */
  sentenceStore: { current: ShownSentence | undefined };
  /** The sentence of a decision that did not apply, for the new editor part of the reopen after it (#2562). */
  decisionSentenceStore: DecisionSentenceStore;
  /** The place of the tab in the Project Activity stream. It stays through the change of the editor part. */
  activityStore: { current: ActivityTabPosition | undefined };
  /** The request record of the assistant panel, for the candidates that a 重新生成 takes away. */
  requestRecord: ReplacedVersionsSource | undefined;
}

/** A caret for the editor of one Chapter: a selection, or the one of the editor part before it. */
type ChapterCaret = { chapterId: string; selection?: EditorSelection | undefined; kept?: KeptCaret };

/**
 * A selection that waits until the switch or the hand-over of Arrival Input ended, or until the open of a new Chapter with
 * letters, or of a delete, or an Author Undo, with its search match. `press` is the one of a new Chapter that the author did not
 * see yet. `proposal` is the choice of the place of a Proposal.
 */
type WaitingSelection = { chapterId: string; contents: boolean; place?: SearchPlace | undefined; press?: NewChapterPress | undefined;
  proposal?: ProposalDestination };

const noChanges = () => () => {};

/** The Chapter that a state opens. */
const openChapterOf = ({ project: { project }, chapter }: ProjectReadyState): string =>
  project.open.kind === "current_chapter" ? project.open.current_chapter_id : chapter.chapter.chapter_id;

const createIn = (changes: TreeChanges, chapterId: string) => changes.creates().find((act): act is CreateChapterAct =>
  act.kind === "create-chapter" && act.target === chapterId);

/** Resolves when no IME composition is open in the Arrival Input `typed`, after the capture of its end. */
function compositionEnded(typed: Pick<ArrivalInput, "composing" | "subscribe">): Promise<void> {
  return new Promise((resolve) => {
    if (!typed.composing()) {
      resolve();
      return;
    }
    const stop = typed.subscribe(() => {
      if (typed.composing()) return;
      stop();
      // The editor captures the confirmed text after it reports the end of the composition, in the same event.
      void Promise.resolve().then(resolve);
    });
  });
}

/** A source link of the settings card while a structure command works, as the delete of a Chapter. */
const CHAPTER_BUSY_SENTENCE = "现在不能打开这个章节，请等当前的章节操作完成。";

/** The sentence of an edit that one Author Edit or the Chapter cannot have (ADR 0136). */
const EDIT_LIMIT_MESSAGES: Readonly<Record<EditLimit, string>> = {
  edit: "这次改动太大，没有执行。请分几次进行，一次最多 2,000 段或约 20 万字。",
  chapter: "这一章已经太长，这次改动没有执行。请把一部分内容放到新的一章。",
};
const EDIT_LIMIT_SENTENCES: readonly string[] = Object.values(EDIT_LIMIT_MESSAGES);

const chapterName = (tree: GetManuscriptTreeResponse | undefined, chapterId: string): string | undefined =>
  tree?.volumes.flatMap((volume) => volume.chapters).find((chapter) => chapter.chapter_id === chapterId)?.title;
const laterChapterMessage = (title: string | undefined) =>
  `无法撤销：最近的修改在${title === undefined ? "其他章节里，请先到那里" : `《${title}》里，请先到那一章`}撤销。`;
/** The sentence above the Chapter title. One of an Undo or of a jump to a change shows until the next act of the author. */
type ShownSentence = { text: string; untilAct: boolean };

/**
 * The workspace of one Project. A command opens the Project again and gives a new `state`. The contents list and the
 * assistant panel stay on the screen, and only the editor part starts again with the new Chapter or base (#1876).
 */
function ProjectReadyView({ editorKey, ...props }: ProjectReadyViewProps & { editorKey: string }) {
  const { state, baseUrl, fetchImpl, cryptoImpl, name, histories, caretStore } = props;
  const newChapter = props.newChapters.shown;
  const projectId = state.project.project.project_id;
  const editor = useRef<ProjectEditorHandle | undefined>(undefined);
  // The ⋯ is not in the editor part, so its open menu stays when that part starts again (#2599).
  const historyControls = useRef<HistoryControls>(null);
  const [requestRecord, setRequestRecord] = useState<ReplacedVersionsSource>();
  // The place in the top row where the tree puts its plus symbol.
  const [plusSlot, setPlusSlot] = useState<HTMLElement | null>(null);
  const [treeOpen, setTreeOpen] = useState<{ open: unknown; first: boolean; index: number } | undefined>(undefined);
  const [status, setStatus] = useState<ProjectEditorStatus>({ chapterId: state.chapter.chapter.chapter_id,
    canSubmit: false, waitsForSave: false,
    shown: { chapterId: state.chapter.chapter.chapter_id, title: state.chapter.chapter.title } });
  // The copies of Chapter text of this Project (ADR 0105). They end when the tab leaves the Project.
  const [copies] = useState(() => createChapterCopies({ scope: state.project.project_scope, baseUrl, fetchImpl,
    timers: props.writingTimers }));
  useEffect(() => () => { copies.close(); }, [copies]);
  const handOverStore = useRef<ArrivalInput | undefined>(undefined);
  const placeStore = useRef<SearchPlace | undefined>(undefined);
  const sentenceStore = useRef<ShownSentence | undefined>(undefined);
  const decisionSentenceStore: DecisionSentenceStore = useRef(undefined);
  const activityStore = useRef<ActivityTabPosition | undefined>(undefined);
  // The start of the read of an open is not known here, so the open writes only a copy that does not exist.
  useEffect(() => {
    if (copies.get(state.chapter.chapter.chapter_id) === undefined) {
      copies.write(state.chapter.chapter.chapter_id, chapterText(state.chapter));
    }
  }, [copies, state]);
  const [shown, setShown] = useState(state);
  if (shown !== state) {
    setShown(state);
    setStatus((current) => ({ ...current, chapterId: state.chapter.chapter.chapter_id,
      shown: { chapterId: state.chapter.chapter.chapter_id, title: state.chapter.chapter.title } }));
  }
  const [shownWork] = useState(createShownWork);
  const partChapterRef = useRef(status.chapterId);
  partChapterRef.current = status.chapterId;
  useLayoutEffect(() => { histories.presses.shownWork = shownWork; }, [histories, shownWork]);
  // A later act of the author ends the sentence of an Undo, and no step of the text has inputs from before and after it.
  const actBegins = useCallback((act?: Parameters<ChapterHistories["begins"]>[0]) => {
    histories.begins(act);
    // A counted press is for what was before it, and an act came after it.
    editor.current?.endUndo(act !== undefined && histories.presses.end());
  }, [histories]);
  // A send waits for each decision and each Author Undo of the page, as for the save (#2425).
  const { entries } = useSyncExternalStore(props.authorQueue.subscribe, props.authorQueue.snapshot);
  const actsRun = entries.some((entry) => !isCommand(entry));
  const decided = new Set([...histories.decided(), ...entries.filter(isDecision).filter(({ phase }) => phase !== "back")
    .flatMap(({ act }) => (act.operationIds === "*" ? act.proposal.operations.map((item) => item.operation_id) : act.operationIds)
      .map((id) => `${act.target.proposalId}:${id}`))]);
  const steps: QueueView["steps"] = (act, go) =>
    act.kind === "delete" && editor.current !== undefined ? editor.current.deleteSteps(act, go) : go();
  const changes = useTreeChanges(props.authorQueue, { steps, shown: shownWork, read: () => { void readTree(); },
    begins: () => { actBegins({}); },
    applied: (entry, action) => { histories.acts.addCommand(entry, action, leavesOf(entry.act, currentChapterId)); } });
  const { tree, shown: shownTree } = changes;
  // The names of the Chapters on the page. The tree has a rename at the click, and a read of the Chapter can be from
  // before it. A Chapter keeps the latest name that the tree had for it, because it leaves the tree at the click of its
  // delete.
  const [chapterNames] = useState(() => new Map<string, string>());
  for (const chapter of shownTree?.volumes.flatMap((volume) => volume.chapters) ?? []) {
    chapterNames.set(chapter.chapter_id, chapter.title);
  }
  const currentChapterId = openChapterOf(state);
  /** The Chapter that the author sees as the open one. */
  const seenChapterId = newChapter?.chapterId ?? status.chapterId;
  const seenText = newChapter ?? { chapterId: status.shown.chapterId, title: status.shown.title };
  useTabTitle(workspaceTabTitle(name.title, chapterNames.get(seenText.chapterId) ?? seenText.title));
  const search = useManuscriptSearch({ projectId, baseUrl, fetchImpl,
    chapterTitles: new Map(shownTree?.volumes.flatMap((volume) => volume.chapters.map((chapter) =>
      [chapter.chapter_id, chapter.title]))),
    currentChapterId: seenChapterId, saved: { tree: tree?.tree_revision,
      ...status.revision === undefined ? {} : { [status.revision.chapterId]: status.revision.id } }, onSelectMatch: (place) => { editor.current?.showPlace(place); },
    timers: props.searchTimers });

  // The number of the open of each state. A tree read of an earlier open never takes the place of a later open.
  const opens = useRef({ count: 0, of: new WeakMap<object, number>() });
  const showTree = ({ sequence, tree: read }: TreeRead, first = false) => {
    const open = state;
    const index = opens.current.of.get(open) ?? 0;
    return read.then((next) => {
      const taken = changes.take(sequence, next);
      // An open whose first read is older than the shown tree gets the shown tree, which is not the tree of its read.
      setTreeOpen((now) => now !== undefined && now.index > index ? now
        : taken || (first && now?.index !== index) ? { open, first: first && taken, index } : now);
    }).catch(() => { changes.readFailed(sequence); });
  };
  const readTree = () => showTree(startTreeRead({ baseUrl, projectId,
    fetchImpl: limitedFetch(fetchImpl, DECISION_SEND_LIMIT_MS, () => {}) }));
  // Until the new tree arrives, the list shows the last tree. The first tree read of a state can be a read of its open.
  useEffect(() => {
    opens.current.of.set(state, opens.current.count += 1);
    void showTree(state.reads?.takeTree() ?? startTreeRead({ baseUrl, projectId, fetchImpl }), true);
  }, [baseUrl, fetchImpl, projectId, state]);
  // A Chapter that the author creates, moves, renames, or removes changes the Chapter part of the draft labels.
  useEffect(() => {
    if (shownTree !== undefined) relabelDraftReferences(state.project.project_scope, shownTree);
  }, [shownTree, state.project.project_scope]);

  const selectChapter: ProjectEditorHandle["selectChapter"] = (...selection) =>
    editor.current?.selectChapter(...selection) ?? Promise.resolve(false);
  // The state that a click of 导出 shows: the end of each work that the page shows and of each change of the default
  // first line (#2366), then the save of the input of the editor part that is present at that time (#2342). The
  // changes of the default first line are the ones at the click: a change that fails during the wait for a work
  // leaves the list, and its end must still stop the export.
  const shownSaved = async () => {
    const firstLine = name.firstLineSaved();
    if (!await shownWork.ended() || !await firstLine) return false;
    // A letter from after the press of a decision goes when that decision left the queue. Its answer comes earlier. Input
    // ends the shown work of an Author Undo, and not its request.
    await actsEnd(props.authorQueue);
    return await (editor.current?.saved() ?? true);
  };
  const focusText = () => { (newChapter?.controls ?? historyControls).current?.focus?.(); };
  // A read-only tab only shows the Chapter (ADR 0166).
  const opensChapters = state.editor.kind === "editor-ready" || inOtherTab(state);
  // A source link of the settings card opens its Chapter as a click in the contents does, with the caret at its start.
  // A Chapter that the tree does not have gives the sentence of the address, and a busy contents refuses the open.
  const { sources } = props.settingsControl;
  useEffect(() => {
    const open = (chapterId: string): OpenResult => {
      const known = tree?.volumes.some((volume) => volume.chapters.some((chapter) => chapter.chapter_id === chapterId));
      if (known !== true) return { opened: false, sentence: ADDRESS_CHAPTER_NOT_FOUND_SENTENCE };
      if (editor.current?.takesSelection() !== true) return { opened: false, sentence: CHAPTER_BUSY_SENTENCE };
      if (seenChapterId !== chapterId) {
        const selection = { ...CHAPTER_START };
        chooseJump(selection);
        caretStore.current = { chapterId, selection };
      }
      void selectChapter(chapterId, true);
      return { opened: true };
    };
    sources.current.chapter = open;
    return () => { if (sources.current.chapter === open) sources.current.chapter = undefined; };
  });
  const holdAddressConversation = useAddressChapter({ tree, currentChapterId,
    open: (chapterId) => {
      chooseChapter(null);
      return selectChapter(chapterId);
    },
    opensChapters,
    onNotFound: () => editor.current?.showRecovery(ADDRESS_CHAPTER_NOT_FOUND_SENTENCE) });
  return (
    <WritingWorkspace
      holdAddressConversation={holdAddressConversation}
      onConversationOpener={props.settingsControl.takeConversationOpener}
      onNavigateProposal={(destination) => { editor.current?.navigateProposal(destination); }}
      onOpenedProposal={(locator, state) => editor.current?.reportedProposal(locator, state)}
      onRequestRecord={setRequestRecord}
      assistant={{
        scope: state.project.project_scope,
        chapterId: currentChapterId, tree: shownTree, decided,
        // A message that starts a Run waits for a command of the settings card as for the automatic save, so that the
        // AgentRun gets the saved instruction and Memory. A failure of one of them ends the wait at once, also while
        // the other one runs, and the message goes back to the input. A decision call waits in the same way.
        canSubmit: status.canSubmit && props.settingsControl.commands === "idle" && !actsRun,
        waitsForSave: props.settingsControl.commands !== "failed" && (status.waitsForSave
          || (status.canSubmit && (props.settingsControl.commands === "waiting" || actsRun))),
        baseUrl, fetchImpl, cryptoImpl, reads: state.reads, openMemoryEntry: props.settingsControl.openEntry,
      }}
      tree={(
        <>
          <TreeTop plusSlot={setPlusSlot}
            title={<ProjectTitle change={name} projectId={projectId} baseUrl={baseUrl} fetchImpl={fetchImpl}
              focusText={focusText} leave={props.settingsControl.leave} />}
            search={search} />
          {search.matches}
          {shownTree === undefined ? null : (
            <ManuscriptTree
              plusSlot={plusSlot}
              hidden={search.showsMatches}
              projectId={projectId}
              tree={shownTree}
              changes={changes}
              selectedChapterId={seenChapterId}
              onSelectChapter={(chapterId, toField) => {
                // The text of the Chapter takes the focus from its row.
                if (toField !== true) chooseChapter(document.activeElement);
                void selectChapter(chapterId, true, toField);
              }}
              focusText={focusText}
              onChapterPointer={(chapterId, inside) => {
                // The Server does not have a new Chapter, or one that ⌘Z shows again, before its answer.
                if (opensChapters && chapterName(tree, chapterId) !== undefined) copies.pointer(chapterId, inside);
              }}
              newChapter={newChapter}
              onVolumeUpdated={readTree}
              onRemoveChapter={(chapterId) => editor.current?.removeChapter(chapterId)}
              onRemoveVolume={(volumeId) => editor.current?.removeVolume(volumeId)}
            />
          )}
          <div className="tree-footer">
            <ProjectSettingsLink projectId={projectId} onOpen={props.settingsControl.open} />
            <ManuscriptExport
              projectId={projectId}
              title={name.title}
              tree={shownTree}
              currentChapterId={seenChapterId}
              onSelectionChanged={readTree}
              baseUrl={baseUrl}
              fetchImpl={fetchImpl}
              cryptoImpl={cryptoImpl}
              shownSaved={shownSaved}
            />
          </div>
        </>
      )}
      editor={<>
        <ManuscriptMore controls={newChapter?.controls ?? historyControls} />
        <ProjectEditorView key={editorKey} {...props} tree={tree} shownTree={shownTree} chapterNames={chapterNames} treeChanges={changes}
          treeOpen={treeOpen}
          historyControls={historyControls}
          handle={editor}
          partChapterRef={partChapterRef}
          shownWork={shownWork}
          actBegins={actBegins}
          copies={copies}
          handOverStore={handOverStore}
          placeStore={placeStore}
          sentenceStore={sentenceStore}
          decisionSentenceStore={decisionSentenceStore}
          activityStore={activityStore}
          requestRecord={requestRecord}
          onUndoTree={readTree}
          onStatus={setStatus} />
      </>}
    />
  );
}

/** Resolves when no decision and no Author Undo waits or runs. */
const actsEnd = (queue: AuthorQueue) => new Promise<void>((resolve) => {
  const check = () => {
    if (queue.snapshot().entries.some((entry) => !isCommand(entry))) return;
    stop();
    resolve();
  };
  const stop = queue.subscribe(check);
  check();
});

/** The editor part of the workspace. It starts again with each new Chapter or base of the Editor Session. */
function ProjectEditorView({
  state, baseUrl, fetchImpl, cryptoImpl, shows, proposalNavigation, proposalFocus, onProposalOpened,
  proposalLocatorStore, tree, shownTree, chapterNames, treeChanges, authorQueue, treeOpen, handle, partChapterRef, historyControls, shownWork, histories, actBegins,
  onStatus, onUndoTree, newChapters, openPauses,
  copies,
  unsavedNotice, paragraphFirstLine, onProjectActivity,
  handOverStore, caretStore, waitingStore, placeStore, sentenceStore, decisionSentenceStore, activityStore,
  requestRecord, projectEdit,
}: ProjectEditorViewProps) {
  const readOnlyTab = useReadOnlyTab();
  const selectedChapterIdRef = useRef(state.chapter.chapter.chapter_id);
  const switchGenerationRef = useRef(0);
  const newChapter = newChapters.shown;
  // The steps of a delete run in this part.
  const deleteRunsRef = useRef(false);
  // The current Chapter changes.
  const structureInFlightRef = useRef(false);
  // That, or a delete waits in the queue or runs.
  const deleteWaits = () => deleteRunsRef.current
    || authorQueue.snapshot().entries.some((entry) => isCommand(entry) && entry.act.kind === "delete");
  const structureRuns = () => structureInFlightRef.current || deleteWaits();
  // Set while the page opens the Chapter that an Author Undo gave: from the answer to the end of the reopen.
  const undoOpensRef = useRef<object>(undefined);
  useEffect(() => () => { undoOpensRef.current = undefined; }, []);
  const currentChapterId = openChapterOf(state);
  const onEditorFailureRef = useRef<(error: unknown) => void>(() => {});
  const onEarlierBaseRef = useRef<() => void>(() => {});
  const editorState = state.editor;
  // One writing controller for this editor part (ADR 0046). The unsaved text is in the one owner of the page, and it goes on
  // the text of this part here, so the first render shows it.
  const writing = useMemo(() => editorState.kind === "editor-ready"
    ? createEditorSessionWritingController({ workspace: editorState,
      onFailure: (error) => { onEditorFailureRef.current(error); },
      onEarlierBase: () => { onEarlierBaseRef.current(); },
      history: histories.of(editorState.session.base_snapshot.chapter_id) })
    : undefined, [editorState, histories]);
  const [pending, setPending] = useState<PendingEditProjection | null>(
    () => writing?.snapshot().projection ?? null,
  );
  const [writingSaveState, setSaveState] = useState<
    PendingEditProjection["save_state"] | "pending"
  >(
    () => writing?.snapshot().projection.save_state
      ?? (state.editor.kind === "editor-in-other-tab" ? "saved" : "needs_attention"),
  );
  // A failed Activity read stops this editor part, also when the writing controller publishes later (#2043).
  const [activityStopped, setActivityStopped] = useState(false);
  const saveState = activityStopped ? "needs_attention" : writingSaveState;
  // The export reads the shown save state at the end of its wait (#2342).
  const saveStateRef = useRef(saveState);
  saveStateRef.current = saveState;
  const [editorFailure, setEditorFailure] = useState<string>();
  const [readOnly, setReadOnlyState] = useState(state.editor.kind !== "editor-ready");
  // The input state of the editor now. The hand-over reads it when it decides (ADR 0105).
  const readOnlyRef = useRef(readOnly);
  const setReadOnly = (value: boolean) => {
    readOnlyRef.current = value;
    setReadOnlyState(value);
  };
  // True while the command of a Proposal navigation is in flight. Its answer can move the Editor Session base, so the
  // editor accepts no input until the answer.
  const [navigationCommand, setNavigationCommandState] = useState(false);
  const navigationCommandRef = useRef(false);
  const setNavigationCommand = (value: boolean) => {
    navigationCommandRef.current = value;
    setNavigationCommandState(value);
  };
  // From the choice of another Chapter to the end of its open, this editor takes no letter: the pause of the texts would
  // hold it, and it would go into 本地恢复内容. A failure gives the input back. The latest choice owns the state.
  const leavesRef = useRef<symbol>(undefined);
  const [leaving, setLeaving] = useState(false);
  const leaveChapter = (): (() => void) => {
    // An open composition refuses the choice, and it goes on.
    if (writing === undefined || writing.hasIncompleteInput()) return () => {};
    const own = leavesRef.current = Symbol();
    setLeaving(true);
    return () => { if (leavesRef.current === own) setLeaving(false); };
  };
  // The end of the command of a Proposal navigation in flight. A command of a contents selection waits for that end.
  const navigationEndRef = useRef<Promise<void> | undefined>(undefined);
  const navigationEndedRef = useRef<() => void>(() => {});
  // True after a Set Current Chapter command of this part ended with no answer of the Server, until the tab read the
  // Current Chapter of the Server. Until then, the editor accepts no input (ADR 0105).
  const [resultUnknown, setResultUnknownState] = useState(false);
  const resultUnknownRef = useRef(false);
  const setResultUnknown = (value: boolean) => {
    resultUnknownRef.current = value;
    setResultUnknownState(value);
  };
  const [selectedChapter, setSelectedChapter] = useState<GetChapterResponse>(state.chapter);
  const [shownSentence, setShownSentence] = useState(sentenceStore.current);
  const setSwitchRecovery = (text: string | undefined) =>
    setShownSentence(text === undefined ? undefined : { text, untilAct: false });
  const showUndoSentence = (text: string) => setShownSentence({ text, untilAct: true });
  // An act of the author ends it: an Undo, input, another Chapter, a jump, a command of the tree, or a decision.
  const endUndoSentence = () => setShownSentence((current) => current?.untilAct === true ? undefined : current);
  // The end of a step of the page takes each other sentence away.
  const keepUndoSentence = () => setShownSentence((current) => current?.untilAct === true ? current : undefined);
  useLayoutEffect(() => { sentenceStore.current = shownSentence?.untilAct === true ? shownSentence : undefined; });
  // The Arriving Chapter of a selection in the contents, from the selection to the end of its switch. The editor of the
  // earlier Chapter ends. The editor part shows the copy, or the earlier text read-only until a copy exists. The copy
  // accepts Arrival Input when it has the fact "no open suggestion" and no wait is active (ADR 0105).
  const [arrival, setArrival] = useState<string>();
  useSyncExternalStore(copies.subscribe, copies.version);
  // The Arrival Input of the Arriving Chapter. It starts on the copy, and a newer copy replaces it while it is empty.
  const inputRef = useRef<ArrivalInput | undefined>(undefined);
  // The Arrival Input that the switch gave to this editor part. It goes to the writing controller when the read of the
  // open suggestions of this editor finds none, after an open IME composition ended (ADR 0105).
  const [handOver, setHandOver] = useState(() => {
    const given = handOverStore.current;
    handOverStore.current = undefined;
    return given;
  });
  const handOverRef = useRef(handOver);
  const [caret] = useState(() => {
    const given = caretStore.current;
    if (given?.chapterId !== state.chapter.chapter.chapter_id) return undefined;
    caretStore.current = undefined;
    return { selection: given.selection, kept: { current: given.kept } };
  });
  useSyncExternalStore(handOver?.subscribe ?? noChanges, () => handOver?.version());
  // The search match that this editor selects, and the search match of the latest selection of this part. A switch
  // goes to the Chapter of that match, and it gives the match to the next editor part.
  const [place, setPlace] = useState(() => {
    const given = placeStore.current;
    placeStore.current = undefined;
    return given?.chapterId === state.chapter.chapter.chapter_id ? given : undefined;
  });
  const unselectedPlaceRef = useRef(place);
  unselectedPlaceRef.current = place;
  // The Chapter of the latest search result, which a later action of the author in the editor does not change.
  const placeChapterRef = useRef<string | undefined>(undefined);
  const placeRef = useRef<SearchPlace | undefined>(undefined);
  // An act of the author after a click on a search result is a later choice of the author, so it ends the jump, also
  // of a waiting selection (#2092). The press or the key that chooses a result sets its jump after this.
  useEffect(() => onAuthorAct(() => {
    placeRef.current = undefined;
    placeStore.current = undefined;
    setPlace(undefined);
    const waiting = waitingStore.current;
    if (waiting?.place !== undefined) waitingStore.current = { ...waiting, place: undefined };
  }), []);
  // Each end of an arrival with no hand-over shows the Arrival Input as text that is not saved.
  const showUnsaved = (ended: ArrivalInput | undefined) => {
    if (ended?.hasInput() !== true) return;
    ended.end("not_saved");
    unsavedNotice.show({ chapterId: ended.chapterId, blocks: ended.blocks() });
  };
  const endArrival = () => {
    showUnsaved(inputRef.current);
    inputRef.current = undefined;
    setArrival(undefined);
  };
  // A Proposal navigation or a reopen can close this part during a switch, and its Arrival Input then goes to a notice.
  useEffect(() => () => {
    showUnsaved(inputRef.current);
    showUnsaved(handOverRef.current);
    inputRef.current = undefined;
    handOverRef.current = undefined;
  }, []);
  // The Chapter of the click of the current switch, from the click to its end.
  const switchRef = useRef<string>(undefined);
  // The Chapter that a read-only page reads now.
  const browsesRef = useRef<string>(undefined);
  // The newest selection in the contents during a switch with no Arrival Input. Only its Chapter gets an editor.
  const newestRef = useRef<string | undefined>(undefined);
  // The Current Chapter of the Server as this tab knows it. Each Set Current Chapter command expects it.
  const serverChapterRef = useRef(currentChapterId);
  // True after a command of this editor part had an effect. The Server then gave the Editor Session a new base, also
  // when the Current Chapter is again the Chapter of this editor.
  const movedRef = useRef(false);
  // A locator of the current AgentRun or of a navigation stays in memory and only causes an earlier list read.
  // A Chapter change starts this part again, so the store of the Project keeps the locators for the next part.
  const projectId = state.project.project.project_id;
  const [proposalLocators, setProposalLocators] = useState<ProposalLocator[]>(
    () => proposalLocatorStore.get(projectId) ?? [],
  );
  const rememberLocator = (locator: ProposalLocator) => {
    const next = [...(proposalLocatorStore.get(projectId) ?? [])
      .filter((item) => item.proposalId !== locator.proposalId), locator];
    proposalLocatorStore.set(projectId, next);
    setProposalLocators(next);
  };
  const [proposalRefresh, setProposalRefresh] = useState(0);
  // The refresh of the last report of each Proposal: a refresh reads again only the Proposals that its reports name.
  const [proposalReports, setProposalReports] = useState<ReadonlyMap<string, number>>(() => new Map());
  useEffect(() => () => { writing?.close(); }, [writing]);
  useLayoutEffect(() => { if (editorState.kind === "editor-ready") nameEditorSession(editorState); }, [editorState]);
  // The queue has each decision and each Author Undo, also one of an earlier editor part. A selection waits for them.
  const { entries } = useSyncExternalStore(authorQueue.subscribe, authorQueue.snapshot);
  const decisions = entries.filter(isDecision);
  const decisionWaits = decisions.some(({ phase }) => phase === "waits");
  const decisionUnanswered = decisionWaits || decisions.some(({ phase }) => phase === "released");
  const handsOverRef = useRef(false);
  // Ends the hand-over: each held edit goes to the normal capture entry in its order, or the notice shows the input.
  const endHandOver = (typed: ArrivalInput, capture: boolean) => {
    handOverRef.current = undefined;
    typed.stop();
    if (capture && writing !== undefined && !readOnlyRef.current && !navigationCommandRef.current) {
      handsOverRef.current = true;
      for (const item of typed.held()) writing.capture(item.edit, item.origin, item.mark);
      handsOverRef.current = false;
      typed.end("saved");
    } else {
      showUnsaved(typed);
    }
  };
  // The answer of the read of the open suggestions of this editor decides the hand-over, after an open IME
  // composition ended. A complete list with no Proposal gives the input to the writing controller. A Proposal, an
  // incomplete list, a failed read, a decision that waits, an editor that accepts no input, or a refusal
  // sends the input to the notice.
  // The report of a Proposal starts a new read of the list, and an answer of an earlier read does not decide.
  const reportedRef = useRef(0);
  const takenReportsRef = useRef(new Set<string>());
  // The reads of the last refresh of the display that failed: the list, the Proposals, or both.
  const failedReadsRef = useRef(new Set<SuggestionReadPart>());
  const decideHandOver = (heads: readonly string[] | undefined, refreshKey = reportedRef.current) => {
    const typed = handOverRef.current;
    if (typed === undefined || refreshKey < reportedRef.current) return;
    void compositionEnded(typed).then(() => {
      if (handOverRef.current !== typed || refreshKey < reportedRef.current) return;
      endHandOver(typed, heads?.length === 0);
      flushSync(() => { setHandOver(undefined); });
      runWaiting();
    });
  };
  // A command with a quiet step refuses a hand-over that waits and has no open IME composition. The notice shows its
  // input in the next microtask, before an answer of the list can come. So no Author Edit of it comes after the quiet
  // step of the command, and the notice has one owner. The command is a later choice of the author than a waiting
  // selection, so the waiting selection ends.
  const refuseHandOver = () => {
    waitingStore.current = undefined;
    decideHandOver(undefined);
  };
  // The quiet step refuses a command during an IME composition of normal input. The writing controller does not have
  // the composition of a hand-over that waits, so the command refuses here.
  const handOverComposing = () => handOverRef.current?.composing() === true;
  useEffect(() => {
    // A change of only the Undo state or the candidates does not touch the save state or the failure.
    let shown: { projection: PendingEditProjection; local: boolean } | undefined;
    // A state that is already there at the start of the subscription is new for the view.
    let acts = writing === undefined || writing.snapshot().local ? 0 : writing.snapshot().acts;
    const take = (paint: (show: () => void) => void) => {
      if (writing === undefined) return;
      if (selectedChapterIdRef.current !== currentChapterId) return;
      const now = writing.snapshot();
      // The hand-over is no new act of the author.
      if (now.acts !== acts && !handsOverRef.current) endUndoSentence();
      acts = now.acts;
      if (now.projection === shown?.projection && now.local === shown.local) return;
      shown = now;
      const { projection, local } = now;
      // Paint input that the store does not have before the next poll, so saved waiters do not treat it as settled.
      const show = () => {
        setPending(projection);
        setSaveState(projection.save_state);
      };
      if (local) paint(show);
      else show();
      if (projection.save_state !== "needs_attention") setEditorFailure(undefined);
    };
    // An open on the same Editor Session keeps this part and gives it a new controller, whose state can be another one. It
    // can already show an Author Undo of a press that waited for it.
    take((show) => { show(); });
    return writing?.subscribe(() => { take(flushSync); });
  }, [writing, currentChapterId]);

  // A reopen after a settled command of this page reads the Project, the list of Projects, the Chapter `chapterId` (by
  // default the Current Chapter of the page), and the Editor Session at the same time. It does not read the protocol
  // profile again.
  const opened = { profile: state.profile, project: state.project };
  const [acceptedRevision, setAcceptedRevision] = useState<string>();
  /** The caret of an accepted removal (ADR 0116), when the author has none elsewhere. */
  const removalCaret = (removed: readonly string[]): KeptCaret | undefined => {
    const blocks = historyControls.current?.caret?.()?.blocks ?? [];
    const first = blocks.find((block) => removed.includes(block.manuscript_block_id))?.manuscript_block_id;
    if (first === undefined || !focusIsFree()) return undefined;
    const place = { owner: first, offset: 0 };
    return { selected: { anchor: place, head: place }, blocks, focused: true };
  };
  /** `kept` for the next editor part of this Chapter. */
  const caretHere = (kept: KeptCaret | undefined) => kept && { chapterId: state.chapter.chapter.chapter_id, kept };
  const reopen = (chapterId?: string, open?: ProjectOpenState) =>
    reopenControlledProject({ baseUrl, fetchImpl, cryptoImpl, opened, chapterId, open });

  // The tab found a later Revision: it opens again on it with its text, and shows no sentence (ADR 0107).
  // One catch-up runs for each editor part. It waits for an open IME composition, ends input, and makes the editor
  // read-only. The unsaved text stays in its owner, and the next editor part shows it on the text of the Server. An Author
  // Undo that is not sent ends first, and the next editor part does its press. The reopen uses `chapter`, or else the read of
  // a front check in flight.
  const catchUpRef = useRef<Promise<void>>(undefined);
  const [catchingUp, setCatchingUp] = useState(false);
  const frontReadRef = useRef<Promise<GetChapterResponse | undefined>>(undefined);
  // True while no Chapter opened and the page is the one place of a letter: the page stays, and the next return tries again.
  const staysRef = useRef(false);
  /** True while a catch-up runs or ran, and in a read-only tab: this part starts no catch-up then. */
  const opensAgain = () => catchUpRef.current !== undefined || !editsProject(projectId);
  const catchUp = async (chapter?: GetChapterResponse, open?: ProjectOpenState) => {
    if (opensAgain() || writing === undefined) return;
    catchUpRef.current = runCatchUp(writing, chapter, open);
    await catchUpRef.current;
  };
  const runCatchUp = async (writing: EditorSessionWritingController, chapter: GetChapterResponse | undefined, open?: ProjectOpenState) => {
    const front = frontReadRef.current;
    await writing.whenComposed();
    const caret = historyControls.current?.caret?.();
    writing.endInput();
    // The editor is read-only at once, so no input comes after the end of input.
    flushSync(() => { setCatchingUp(true); });
    // An Undo that went out moves the base. A save goes on in the owner of the texts.
    await queueRests(authorQueue, (entries) => undosOf(entries).every(({ out }) => out !== true));
    const next = await reopenControlledProject({ baseUrl, fetchImpl, cryptoImpl, opened, chapter: chapter ?? await front, open });
    staysRef.current = !(next.kind === "project-ready" && next.editor.kind === "editor-ready") && editorState.kind === "editor-ready" && !await editorState.texts.written();
    if (staysRef.current) {
      setSaveState("needs_attention");
      authorQueue.dropUndos();
      return;
    }
    // The new editor of the same Chapter selects a place that this editor did not select, on the later Revision.
    const unselected = unselectedPlaceRef.current;
    if (next.kind === "project-ready" && unselected?.chapterId === next.chapter.chapter.chapter_id) {
      placeStore.current = unselected;
    }
    const stays = next.kind === "project-ready" && next.editor.kind === "editor-ready" && openChapterOf(next) === currentChapterId;
    // The input of this editor part ended, so a new one starts, also when the base did not move (#2562).
    // The next command of the queue finds the new part.
    await shows(next, { anew: true, caret: caretHere((stays ? historyControls.current?.takeCard?.() : undefined) ?? caret) });
  };
  // The lock of the Project changed (`useProjectEdit`), and the Project opens again at the Chapter on the page. After a
  // loss, the input of this tab enters the store, which the other tab reads, and nothing goes to the Server after that.
  // A late answer changes nothing.
  const endForLock = async () => {
    waitingStore.current ??= { contents: true,
      chapterId: newestRef.current ?? switchRef.current ?? browsesRef.current ?? selectedChapterIdRef.current };
    // A switch and a Proposal navigation in progress end before their command.
    switchGenerationRef.current += 1;
    proposalNavigation.sequence += 1;
    if (writing === undefined || editorState.kind !== "editor-ready") return true;
    writing.endInput();
    await writing.whenComposed();
    flushSync(() => { setCatchingUp(true); });
    await catchUpRef.current;
    if (!await closeUnsavedTexts()) {
      setSaveState("needs_attention");
      return false;
    }
    writing.close();
    editorState.database.close();
    return true;
  };
  // During a structural command, the catch-up waits for the end of the command, also when its quiet step refuses with
  // `earlier_base`. With `replaced`, another editor part or a hand-over goes on after the command.
  const catchUpWaitsRef = useRef(false);
  const opensLater = async (chapter?: GetChapterResponse) => {
    if (structureRuns()) catchUpWaitsRef.current = true;
    else await catchUp(chapter);
  };
  onEarlierBaseRef.current = () => { void opensLater(); };
  const endStructure = (replaced = false, open?: ProjectOpenState) => {
    structureInFlightRef.current = false;
    deleteRunsRef.current = false;
    const caughtUp = catchUpWaitsRef.current && !replaced ? catchUp(undefined, open) : undefined;
    catchUpWaitsRef.current = false;
    return caughtUp;
  };
  // An Author Undo with no answer applied. The next act of the queue goes after the open and the read of the tree. A switch
  // that waits for the Undo gets `earlier_base` before the open ends, and the next editor part runs its selection.
  const onUndoMoved = async (late: boolean) => {
    if (late) endUndoSentence();
    const tree = onUndoTree();
    void catchUp();
    await catchUpRef.current;
    await tree;
  };
  const checkFrontRef = useRef<() => Promise<void>>(async () => {});
  // When the tab comes to the front, it waits for the end of an open IME composition, saves its input, and reads the
  // Chapter one time. At a later Revision, the reopen uses that read. A save that finds a later Revision during the
  // check also uses it.
  useEffect(() => {
    if (writing === undefined) return undefined;
    let open = true;
    const front = async () => {
      if (document.visibilityState === "visible" && editorState.kind === "editor-ready") editorState.texts.tryNow();
      if (document.visibilityState === "visible" && staysRef.current) {
        staysRef.current = false;
        catchUpRef.current = runCatchUp(writing, undefined);
        return;
      }
      if (document.visibilityState !== "visible" || structureRuns() || handOverRef.current !== undefined
        || selectedChapterIdRef.current !== currentChapterId || frontReadRef.current !== undefined
        || opensAgain()) return;
      // Input during the quiet step refuses it, so the check waits for the end of that input and its save, and runs
      // again, with no limit: each wait is for the editor, not a timer. An editor that stopped, needs the author, or
      // closed gives another refusal, and that ends the check (#2591). A tab that went to the background ends the
      // check, and its next return to the front starts a new one. A Revision that the tab installed during the read is
      // not earlier than the read, so that read starts no catch-up.
      const check = async () => {
        for (;;) {
          await writing.whenComposed();
          if (document.visibilityState !== "visible") return undefined;
          let installed: string | undefined;
          const quiet = await writing.runAfterQuiesce(async () => {
            // A decision checks the text itself.
            if (decisionsHold() || undoRuns()) return undefined;
            installed = writing.snapshot().projection.authoritative_revision_id;
            return readCurrentChapter({ baseUrl, fetchImpl: limitedFetch(fetchImpl, DECISION_SEND_LIMIT_MS, () => {}) } as StoryOSQueryOptions, state.project.project.project_id,
              currentChapterId, state.project.project_scope.owner_user_id);
          });
          if (quiet.kind === "ran") {
            const editor = writing.snapshot().projection.authoritative_revision_id;
            return quiet.result === undefined || editor !== installed || quiet.result.chapter.current_revision.revision_id === editor
              ? undefined : quiet.result;
          }
          if (quiet.reason !== "incomplete_semantic_intent" || opensAgain()) return undefined;
          await writing.whenIdle();
        }
      };
      const read = check().catch(() => undefined);
      frontReadRef.current = read;
      const chapter = await read;
      frontReadRef.current = undefined;
      if (chapter !== undefined && open) await opensLater(chapter);
    };
    checkFrontRef.current = front;
    const atFront = () => { void front(); };
    document.addEventListener("visibilitychange", atFront);
    return () => {
      open = false;
      document.removeEventListener("visibilitychange", atFront);
    };
  }, [writing]);
  /**
   * After a decision that did not apply, the Server can have a later text. No text of the page goes during the read of the
   * Chapter, so a later Revision is from another place. The Project then opens again before the next act, and before the text.
   */
  const checkText = async () => {
    if (writing === undefined || editorState.kind !== "editor-ready") return;
    const { texts } = editorState;
    const revision = () => writing.snapshot().projection.authoritative_revision_id;
    texts.tryNow();
    const goes = texts.pause();
    try {
      // A save with no answer finds a later text at its answer.
      if (!await texts.sendsEnd()) return;
      const installed = revision();
      const read = await readCurrentChapter({ baseUrl, fetchImpl: limitedFetch(fetchImpl, DECISION_SEND_LIMIT_MS, () => {}) } as StoryOSQueryOptions,
        projectId, currentChapterId, state.project.project_scope.owner_user_id)
        // Another tab can delete the Chapter.
        .catch((error: { status?: unknown }) => error.status === 404 ? "deleted" as const : undefined);
      const isLater = read === "deleted" || read !== undefined && read.chapter.current_revision.revision_id !== installed;
      if (isLater && installed === revision() && partChapterRef.current === currentChapterId) {
        await opensLater(read === "deleted" ? undefined : read);
      }
      await catchUpRef.current;
    } finally {
      goes();
    }
  };

  const readOnlyPart = editorState.kind === "editor-in-other-tab";
  // A read-only editor has no writing controller and no input to wait for.
  const runWhenQuiet = <Result,>(command: (projection: PendingEditProjection | null) => Promise<Result>) =>
    writing === undefined ? command(null).then((result) => ({ kind: "ran" as const, result }))
      : writing.runAfterQuiesce(command);

  // Without a ready editor, a selected Chapter opens read-only.
  const browseChapter = (chapterId: string) => {
    const generation = switchGenerationRef.current + 1;
    switchGenerationRef.current = generation;
    browsesRef.current = chapterId;
    void (async () => {
      const quiet = await runWhenQuiet(async () => undefined);
      if (generation !== switchGenerationRef.current) return;
      if (quiet.kind === "refused") {
        setSwitchRecovery(chapterSwitchRecoveryMessage(quiet.reason));
        return;
      }
      const write = copies.chapterRead(chapterId);
      const opened = await openSelectedChapter({
        baseUrl,
        projectId: state.project.project.project_id,
        chapterId,
        expectedScope: state.project.project_scope,
        fetchImpl,
      });
      // The copy is not authority, so the read of a later selection does not discard it.
      if (opened.kind === "opened") write(chapterText(opened.chapter));
      if (generation !== switchGenerationRef.current) return;
      if (opened.kind !== "opened") {
        setSwitchRecovery(chapterSwitchRecoveryMessage(opened.kind));
        return;
      }
      setSwitchRecovery(undefined);
      const surface = selectedChapterSurface({
        selectedChapterId: opened.chapter.chapter.chapter_id,
        currentChapterId,
        // A save can complete during the chapter request, so the current snapshot is newer than the quiet read.
        currentPending: writing?.snapshot().projection ?? null,
        opened: opened.chapter,
      });
      selectedChapterIdRef.current = opened.chapter.chapter.chapter_id;
      setSelectedChapter(opened.chapter);
      setPending(surface.pending);
      setSaveState(readOnlyPart ? "saved" : surface.save_state);
      setReadOnly(!surface.editable);
    })().finally(() => { if (generation === switchGenerationRef.current) browsesRef.current = undefined; });
  };
  useLayoutEffect(() => {
    projectEdit.ends = endForLock;
    projectEdit.readAgain = () => {
      browseChapter(browsesRef.current ?? selectedChapterIdRef.current);
      onUndoTree();
      setProposalRefresh((value) => value + 1);
    };
    return () => { projectEdit.ends = projectEdit.readAgain = undefined; };
  });

  // The author edits the selected Chapter, so the selection sets the Current Chapter (ADR 0026). The result is true
  // when the command changed the Current Chapter and the workspace opens again at the Chapter. `place` is the match of
  // a search result: the editor of its Chapter selects it.
  // A selection in the contents while a structure command or a switch works replaces only the Arriving Chapter of a switch.
  const takesSelection = () => !structureRuns() || newestRef.current !== undefined;
  const undoRuns = () => undosOf(authorQueue.snapshot().entries).length > 0;
  const selectChapter = (chapterId: string, contents = false, place?: SearchPlace, press = pressOf(chapterId), waited = false): Promise<boolean> => {
    // Each selection is a later choice of the author than an earlier search result.
    placeChapterRef.current = place?.chapterId;
    placeRef.current = place;
    setPlace(place);
    // The click ends the sentence of an earlier Undo. A selection that waited keeps the one of the Undo that it waited for.
    if (!waited && chapterId !== selectedChapterIdRef.current) {
      endUndoSentence();
      // A press takes nothing back in a Chapter that the author opens after it.
      if (histories.presses.end()) showUndoSentence(AUTHOR_UNDO_UNCHANGED_MESSAGE);
    }
    // A selection waits until the reopen after an Author Undo, or after a change of the lock, ended.
    if (undoOpensRef.current !== undefined || readOnlyPart === editsProject(projectId)) {
      return waitFor({ chapterId, contents, place, press }, undefined);
    }
    const shown = newChapters.now();
    if (shown?.chapterId === chapterId) return waitFor({ chapterId, contents }, chapterId);
    // The save of its letters needs its Editor Session, so a later choice waits for that.
    if (shown?.hasInput() === true) return waitFor({ chapterId, contents, place, press }, undefined);
    if (press === undefined && deleteWaits()) return waitFor({ chapterId, contents, place }, undefined);
    newChapters.leave();
    if (press !== undefined) {
      waitingStore.current = undefined;
      proposalNavigation.sequence += 1;
      newChapters.show(press);
      return Promise.resolve(false);
    }
    if (structureRuns()) {
      // With no Arrival Input, a selection during a switch in the contents replaces the Arriving Chapter at once. The
      // switch then goes on to the newest selection (ADR 0105).
      // With Arrival Input, the selection waits until the switch ended. A search result is a selection as a click in
      // the contents is.
      if ((contents || place !== undefined) && newestRef.current !== undefined) {
        if (arrivalInputExists()) return waitFor({ chapterId, contents, place }, newestRef.current);
        // A later selection replaces a waiting selection, also when the input of that time is no longer there.
        waitingStore.current = undefined;
        if (newestRef.current !== chapterId) {
          newestRef.current = chapterId;
          proposalNavigation.sequence += 1;
          setArrival(chapterId);
        }
      }
      return Promise.resolve(false);
    }
    // A selection waits until the hand-over ended (ADR 0105).
    if (handOverRef.current !== undefined) {
      return waitFor({ chapterId, contents, place }, selectedChapterIdRef.current);
    }
    waitingStore.current = undefined;
    // After a command had an effect, a selection of the Chapter of the editor opens it again on the new base. After an
    // unknown result, it reads the Current Chapter of the Server.
    // The command of a cancelled Proposal navigation can move the Current Chapter, so a search result in the Chapter
    // of the editor then waits for that command and opens the Chapter again.
    if (chapterId === selectedChapterIdRef.current && !movedRef.current && !resultUnknownRef.current
      && !(place !== undefined && navigationCommandRef.current)) {
      return Promise.resolve(false);
    }
    // The Arriving Chapter of a click in the contents shows at once over an Author Undo that shows, and the switch waits.
    const covers = contents && undosOf(authorQueue.snapshot().entries).every(({ change }) => change !== undefined);
    if (undoRuns() && !covers || decisionsHold()) return waitFor({ chapterId, contents, place }, undefined);
    // The selection is the latest choice of the author, so an earlier Proposal navigation opens no Chapter after it.
    proposalNavigation.sequence += 1;
    if (state.editor.kind !== "editor-ready" || writing === undefined) {
      browseChapter(chapterId);
      return Promise.resolve(false);
    }
    return switchTo({ chapterId, contents, place, editorSessionId: state.editor.session.editor_session.editor_session_id, writing });
  };
  /** A selection waits for the decisions before it, and for the letters that wait for an act before them. */
  const decisionsHold = () => editorState.kind === "editor-ready"
    && authorQueue.snapshot().entries.some((entry) => isDecision(entry) && entry.phase === "waits" || isWork(entry) && editorState.texts.waitsForAct);
  const switchTo = ({ chapterId, contents, place, editorSessionId, writing }: { chapterId: string; contents: boolean;
    place?: SearchPlace | undefined; editorSessionId: string; writing: EditorSessionWritingController }): Promise<boolean> => {
    structureInFlightRef.current = true;
    const generation = switchGenerationRef.current + 1;
    switchGenerationRef.current = generation;
    switchRef.current = chapterId;
    // The arrival ends the earlier editor. During an IME composition the quiet step refuses, so then the earlier editor
    // stays as today.
    const arrives = contents && !writing.hasIncompleteInput();
    newestRef.current = arrives ? chapterId : undefined;
    const isNew = newChapters.now()?.chapterId === chapterId;
    if (arrives && !isNew) setArrival(chapterId);
    // The Arriving Chapter covers this editor.
    const stays = arrives ? undefined : leaveChapter();
    // The Chapter that the switch goes to: the newest selection.
    const goal = () => newestRef.current ?? placeChapterRef.current ?? chapterId;
    return (async () => {
      let reopened = false;
      // True when the switch gave a state to the workspace or a hand-over to this editor part. Then the next editor part
      // or the end of the hand-over runs the waiting selection. A Project with no Current Chapter has no contents of
      // Chapters to select, so the waiting selection ends with the workspace.
      let handedOff = false;
      const still = () => generation === switchGenerationRef.current;
      // The Server does not have the Chapter.
      let missing = false;
      // A repeat uses the Chapter of the first read, so the command and its idempotency key stay the same.
      const targets = new Map<string, GetChapterResponse>();
      // The Current Chapter of the last command that had an effect, which the reopen opens. When an earlier switch moved
      // the Editor Session of this editor, it is at first the Current Chapter of the Server.
      let reopenAt = movedRef.current ? serverChapterRef.current : undefined;
      let changed = reopenAt !== undefined;
      // The Chapter of the command of this switch whose result is not known, and the read that gave the Current Chapter
      // of the Server when it is the goal.
      let unknownChapter: string | undefined;
      let learned: ControlledProjectState | undefined;
      // A command of a Proposal navigation in flight can change the Current Chapter. So a step waits for its end before
      // a command or an end with no command, and it takes the result of that command. True when the step waited.
      const waitForNavigation = async () => {
        const end = navigationEndRef.current;
        if (end === undefined) return false;
        await end;
        if (movedRef.current) {
          changed = true;
          reopenAt = serverChapterRef.current;
        }
        return true;
      };
      try {
        await queueRests(authorQueue, (entries) => undosOf(entries).length === 0);
        const quiet = await writing.runAfterQuiesce(async (settled) => {
          if (generation !== switchGenerationRef.current) return;
          // The Undo before the switch took this Chapter away, so the selection waits for the open of the next one. A
          // later selection is already there.
          if (undoOpensRef.current !== undefined) {
            waitingStore.current ??= { chapterId: goal(), contents, place };
            return;
          }
          // The switch writes the settled base of the Chapter that the tab leaves.
          copies.write(currentChapterId, { title: selectedChapter.chapter.title,
            revisionId: settled.authoritative_revision_id, blocks: editorParagraphs(settled.blocks) });
          for (;;) {
            const chapter = goal();
            // After an unknown result, the tab reads the Project to learn the Current Chapter of the Server before it
            // sends a command. The read is the reopen when the goal is that Chapter (ADR 0105).
            if (resultUnknownRef.current) {
              const next = await reopen(chapter);
              if (generation !== switchGenerationRef.current) return;
              if (next.kind !== "project-ready" && next.kind !== "empty-project-ready") {
                setSwitchRecovery(chapterSwitchRecoveryMessage("unavailable"));
                return;
              }
              setResultUnknown(false);
              const open = next.project.project.open;
              const current = next.kind === "project-ready" && open.kind === "current_chapter"
                ? open.current_chapter_id : undefined;
              const moved = current !== undefined && current !== serverChapterRef.current;
              if (moved) {
                // The command had an effect, so the Editor Session has a new base.
                reopened = true;
                changed = true;
                serverChapterRef.current = current;
                movedRef.current = true;
                reopenAt = current;
              }
              // With no move and no ready editor in the read, the tab shows the Project as the read gives it.
              const ready = next.kind === "project-ready" && next.editor.kind === "editor-ready";
              // The command of this switch had no effect, and its Chapter is still the newest selection. This editor
              // accepts input again only when no earlier command moved its base.
              const noEffect = !moved && chapter === unknownChapter && chapter === goal();
              if (current === undefined || (!moved && !ready) || (noEffect && movedRef.current)) {
                handedOff = await shows(next, { still });
                return;
              }
              if (noEffect) {
                setSwitchRecovery(chapterSwitchRecoveryMessage("unavailable"));
                return;
              }
              if (current === goal()) learned = next;
              continue;
            }
            if (chapter !== serverChapterRef.current) {
              let target = targets.get(chapter);
              if (target === undefined) {
                // With no fact "no open suggestion", the tab reads the open suggestions together with the Chapter
                // read, so that the Arriving Chapter can accept input before the switch ends (ADR 0105).
                // Only a selection in the contents has an Arriving Chapter.
                if (arrives && chapter !== newChapters.now()?.chapterId && copies.get(chapter)?.noOpenSuggestion !== true) void copies.readSuggestions(chapter);
                const write = copies.chapterRead(chapter);
                const opened = await openSelectedChapter({
                  baseUrl,
                  projectId: state.project.project.project_id,
                  chapterId: chapter,
                  expectedScope: state.project.project_scope,
                  fetchImpl,
                });
                // A newer Revision in the read replaces the copy and the shown text.
                if (opened.kind === "opened") write(chapterText(opened.chapter));
                // Arrival Input on another Revision cannot go to the writing controller, so the input stops at once.
                const typed = inputRef.current;
                if (opened.kind === "opened" && typed?.chapterId === chapter && typed.hasInput()
                  && typed.revisionId !== opened.chapter.chapter.current_revision.revision_id) typed.stop();
                if (generation !== switchGenerationRef.current) return;
                // A newer selection replaces this Chapter before its command goes out.
                if (chapter !== goal()) continue;
                if (opened.kind !== "opened") {
                  missing = opened.kind === "missing";
                  setSwitchRecovery(chapterSwitchRecoveryMessage(opened.kind));
                  return;
                }
                target = opened.chapter;
                targets.set(chapter, target);
              }
              // After the wait for a navigation command, or a result that is not known, the step starts again. A navigation
              // command that ended during the read can be on this Chapter now.
              if (await waitForNavigation() || resultUnknownRef.current || chapter === serverChapterRef.current) {
                if (generation !== switchGenerationRef.current) return;
                continue;
              }
              const switched = await setOwnedCurrentChapter({
                baseUrl,
                fetchImpl,
                cryptoImpl,
                projectId: state.project.project.project_id,
                chapterId: chapter,
                expectedCurrentChapterId: serverChapterRef.current,
                expectedTargetRevisionId: target.chapter.current_revision.revision_id,
                editorSessionId,
              }).catch((error: unknown) => {
                if (!(error instanceof UnknownCurrentChapterResultError)) throw error;
                unknownChapter = chapter;
                setResultUnknown(true);
                return undefined;
              });
              if (switched === undefined) continue;
              if (switched.effect.kind !== "authoritative_applied"
                && switched.effect.kind !== "no_effect") {
                // The command had no effect, so the switch goes on to the newest selection from the Current Chapter
                // that the tab knows (ADR 0105).
                if (generation === switchGenerationRef.current && chapter !== goal()) continue;
                setSwitchRecovery(chapterSwitchRecoveryMessage("unavailable"));
                return;
              }
              changed = true;
              if (switched.effect.kind === "authoritative_applied") {
                reopened = true;
                serverChapterRef.current = switched.effect.current_chapter_id;
                movedRef.current = true;
                reopenAt = switched.effect.current_chapter_id;
                // A letter during the reads of the reopen would get no save (#2606).
                flushSync(() => { setReadOnly(true); });
              }
              if (generation !== switchGenerationRef.current) return;
              // A selection during the command goes on from the result of the command.
              if (chapter !== goal()) continue;
            }
            if (await waitForNavigation()) {
              if (generation !== switchGenerationRef.current) return;
              continue;
            }
            // A navigation command that ended before this step moved the base of this editor.
            if (!changed && movedRef.current) {
              changed = true;
              reopenAt = serverChapterRef.current;
            }
            // A selection back to the Current Chapter of the editor before a command had an effect needs no command.
            // Arrival Input on the settled base of this editor stays in this part as a hand-over, after an open IME
            // composition ended (ADR 0105). A new read of the open suggestions of this editor decides it.
            if (!changed) {
              const typed = inputRef.current;
              if (typed?.chapterId !== currentChapterId) return;
              await compositionEnded(typed);
              if (generation !== switchGenerationRef.current || !typed.hasInput()
                || typed.revisionId !== settled.authoritative_revision_id) return;
              inputRef.current = undefined;
              handOverRef.current = typed;
              setHandOver(typed);
              reportedRef.current += 1;
              setProposalRefresh(reportedRef.current);
              handedOff = true;
              return;
            }
            const next = learned ?? await reopen(reopenAt);
            learned = undefined;
            if (generation !== switchGenerationRef.current) return;
            // No editor mounts for a Chapter that a later selection replaced.
            if (chapter !== goal()) continue;
            // The failure screen has no way back to the workspace, so a waiting selection runs from this editor part, and the
            // open of a new Chapter with letters goes again.
            if (next.kind === "project-blocked" && (waitingStore.current !== undefined || newChapters.now()?.hasInput() === true)) {
              setSwitchRecovery(chapterSwitchRecoveryMessage("unavailable"));
              return;
            }
            // Arrival Input on the base of the new editor goes to it. The editor changes only after an open IME
            // composition ended, so the composition is not cut (ADR 0105).
            const typed = inputRef.current;
            if (typed !== undefined && next.kind === "project-ready" && next.editor.kind === "editor-ready") {
              await compositionEnded(typed);
              // A Revision is of one Chapter, and a stop of the input comes from another
              // Revision, so the base check also refuses an editor of another Chapter and a stopped input. The base
              // has no unsettled input: the quiet step saved it.
              if (typed.hasInput() && next.editor.session.base_snapshot.authoritative_head_revision_id === typed.revisionId) {
                inputRef.current = undefined;
                handOverStore.current = typed;
              } else if (!typed.hasInput() && typed.focused() && next.chapter.chapter.chapter_id === typed.chapterId) {
                // The editor of the Chapter keeps the focus and the caret of a click in the Arriving Chapter (#1934).
                const kept = typed.caret();
                caretStore.current = kept && { chapterId: typed.chapterId, kept };
              }
            }
            const clicked = placeRef.current;
            if (clicked !== undefined && next.kind === "project-ready"
              && next.chapter.chapter.chapter_id === clicked.chapterId) placeStore.current = clicked;
            // The editor changes in the task of the check, so no key goes to the Arriving Chapter after it (#1960).
            handedOff = await shows(next, { still });
            return;
          }
        }, { holds: true });
        if (quiet.kind === "refused" && quiet.reason === "earlier_base"
          && generation === switchGenerationRef.current) {
          // A save found a later Revision. The tab catches up, and the next editor part runs the selection again.
          // It opens a new Chapter by itself.
          if (goal() !== newChapters.now()?.chapterId) waitingStore.current = { chapterId: goal(), contents,
            place: placeRef.current?.chapterId === goal() ? placeRef.current : undefined };
          handedOff = true;
          catchUp();
        } else if (quiet.kind === "refused" && generation === switchGenerationRef.current) {
          setSwitchRecovery(chapterSwitchRecoveryMessage(quiet.reason));
        }
      } catch (error: unknown) {
        setSwitchRecovery(
          historicalAcknowledgementUnavailable(error)
            ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE
            : chapterSwitchRecoveryMessage("unavailable"),
        );
      } finally {
        stays?.();
        void endStructure(handedOff);
        // A switch that reached the editor starts this part again. Each other end shows the earlier Chapter again.
        if (generation === switchGenerationRef.current) {
          endArrival();
          newestRef.current = undefined;
          // The Server gave the Editor Session a new base, so this editor accepts no input until a reopen.
          if (movedRef.current) setReadOnly(true);
          if (!handedOff && newChapters.now()?.chapterId === chapterId) void openFailed(missing);
        }
        switchRef.current = undefined;
        if (generation === switchGenerationRef.current && !handedOff) runWaiting();
      }
      return reopened;
    })();
  };

  /** The press for a Chapter that the Server did not confirm. */
  const pressOf = (chapterId: string, toField = false) => {
    const act = createIn(treeChanges, chapterId);
    return act && pressNewChapter(act, toField);
  };
  const openWaitsRef = useRef(false);
  const [, setOpenTries] = useState(0);
  // One lost answer does not take the letters off the page, so the open goes again after the pause of a save.
  const openFailed = async (missing: boolean) => {
    if (missing || newChapters.now()?.hasInput() !== true) {
      newChapters.leave(missing ? "deleted" : "left");
      return;
    }
    setSwitchRecovery(undefined);
    openWaitsRef.current = true;
    await openPauses.wait();
    openWaitsRef.current = false;
    setOpenTries((count) => count + 1);
  };
  // The new Chapter opens when the Server has it and no other step runs. Each of these waits ends with a draw: the queue tells the
  // end of its entries, `openFailed` counts, and each other step gives a new part or a sentence.
  useEffect(() => {
    if (newChapter === undefined || !newChapters.opens || openWaitsRef.current || structureRuns() || decisionsHold() || undoRuns()
      || undoOpensRef.current !== undefined || handOverRef.current !== undefined || catchUpRef.current !== undefined
      || state.editor.kind !== "editor-ready" || writing === undefined || !editsProject(projectId)) return;
    void switchTo({ chapterId: newChapter.chapterId, contents: true,
      editorSessionId: state.editor.session.editor_session.editor_session_id, writing });
  });
  const arrivalInputExists = () => inputRef.current?.hasInput() === true || inputRef.current?.composing() === true;
  // A later selection replaces a waiting selection. A selection of the Chapter that the tab goes to ends it. The
  // selection is the latest choice of the author, so an earlier Proposal navigation opens no Chapter after it.
  const waitFor = (selection: WaitingSelection, goesTo: string | undefined) => {
    waitingStore.current = selection.chapterId === goesTo ? undefined : selection;
    proposalNavigation.sequence += 1;
    return Promise.resolve(false);
  };
  // The waiting selection runs as a new selection, so its quiet step waits for the save of the Arrival Input.
  const runWaiting = () => {
    const waiting = waitingStore.current;
    waitingStore.current = undefined;
    if (waiting?.proposal !== undefined) openProposal(waiting.proposal);
    else if (waiting !== undefined) void selectChapter(waiting.chapterId, waiting.contents, waiting.place, waiting.press, true);
  };
  const openProposal = (destination: ProposalDestination) => {
    if (undoOpensRef.current !== undefined || undoRuns() || decisionsHold() || newChapters.now()?.hasInput() === true) {
      void waitFor({ chapterId: destination.chapterId, contents: false, proposal: destination }, undefined);
      return;
    }
    if (handOverComposing()) {
      setSwitchRecovery("请先完成当前输入。");
      return;
    }
    newChapters.leave();
    refuseHandOver();
    endUndoSentence();
    // After the command moved the base, or gave no answer, the editor takes no input, and the sentence stays as the reason.
    let stops = false;
    navigateProposal({ state, destination, onEnded: destination.chapterId === currentChapterId ? undefined : leaveChapter(),
      navigation: proposalNavigation, writing, baseUrl, fetchImpl, cryptoImpl,
      onCommandSent: () => {
        navigationEndRef.current = new Promise((resolve) => { navigationEndedRef.current = resolve; });
        setNavigationCommand(true);
      },
      // After an effect, the Editor Session has a new base, so this editor accepts no input until a reopen, and the
      // next selection expects the new Current Chapter.
      onCommandEnded: (end) => {
        stops = end.kind !== "not_moved";
        if (end.kind === "unknown") setResultUnknown(true);
        if (end.kind === "moved") {
          serverChapterRef.current = end.currentChapterId;
          movedRef.current = true;
          setReadOnly(true);
        }
        setNavigationCommand(false);
        navigationEndRef.current = undefined;
        navigationEndedRef.current();
      },
      onOpened: (next, focus, notice) => {
        keepUndoSentence();
        if (notice !== undefined) {
          showUndoSentence(notice);
          // The next editor part starts with it.
          sentenceStore.current = { text: notice, untilAct: true };
        }
        onProposalOpened(next, focus);
      },
      onFailure: (text) => { (stops ? setSwitchRecovery : showUndoSentence)(text); }, onLocator: openedProposal,
    });
  };
  // A switch that gave no Arrival Input to this editor part ended, or an act of the queue, or the wait of a new Chapter, so
  // the waiting selection runs.
  useEffect(() => { if (handOverRef.current === undefined && !structureRuns()) runWaiting(); },
    [entries.length, decisionWaits, newChapter === undefined, deleteWaits()]);

  // The row leaves the tree at the click (ADR 0123).
  const remove = (item: TreeItem, target: string) => {
    const noun = item === "chapter" ? "章节" : "卷";
    // A delete goes after an earlier one, and not into the open of a Chapter.
    if (structureInFlightRef.current) {
      setSwitchRecovery(`无法删除${noun}：请等当前的章节操作完成。`);
      return;
    }
    if (handOverComposing()) {
      setSwitchRecovery(`无法删除${noun}：请先完成当前输入。`);
      return;
    }
    if (!treeChanges.add({ kind: "delete", item, target }, () => {})) return;
    refuseHandOver();
    switchGenerationRef.current += 1;
  };
  const deleteSteps: ProjectEditorHandle["deleteSteps"] = async (act, go) => {
    const noun = act.item === "chapter" ? "章节" : "卷";
    deleteRunsRef.current = true;
    let open: ProjectOpenState | undefined;
    try {
      const remove = () => runWhenQuiet(async () => {
        const end = await go();
        if (end.kind !== "applied") {
          setSwitchRecovery(end.kind === "historical" ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE : `无法删除${noun}。`);
          return;
        }
        keepUndoSentence();
        // Without the answer, the page does not know the next Current Chapter, so it reads no Chapter before the Project.
        open = end.open ?? (act.target === currentChapterId ? { kind: "empty" } : undefined);
        // A deletion moves only the bases on its Chapter, so another editor part stays. It opens again when a switch moved its
        // base or has no known result, and when the delete has no Author Action, which only the Editor Session then has.
        if (act.target === currentChapterId || end.action === null || movedRef.current || resultUnknownRef.current) catchUpWaitsRef.current = true;
        // The next command of the queue finds the new part.
        if (writing === undefined) await shows(await reopen(undefined, open));
      });
      // The author can type on while the delete waits for its turn. As at the front check, it waits for that input, but
      // not for a save that gets no answer.
      await writing?.whenComposed();
      let quiet = await remove();
      while (writing !== undefined && quiet.kind === "refused" && quiet.reason === "incomplete_semantic_intent") {
        await writing.whenIdle();
        await writing.whenComposed();
        quiet = await remove();
      }
      if (quiet.kind === "refused") {
        // A save found a later Revision: the tab catches up, and the author deletes again on the later Revision. The
        // sentence stays in the new editor part, as a sentence of an Undo does.
        if (quiet.reason === "earlier_base") {
          catchUpWaitsRef.current = true;
          showUndoSentence(`无法删除${noun}。`);
        } else {
          setSwitchRecovery(quiet.reason === "incomplete_semantic_intent" ? `无法删除${noun}：请先完成当前输入。`
            : quiet.reason === "journal_unavailable" ? `无法删除${noun}：本地编辑需要恢复。` : `无法删除${noun}。`);
        }
      }
    } catch {
      setSwitchRecovery(`无法删除${noun}。`);
    } finally {
      await endStructure(false, open);
    }
  };

  const editorBlocks = handOver !== undefined ? handOver.blocks()
    : selectedChapter.chapter.chapter_id === currentChapterId && pending !== null
    ? editorParagraphs(pending.blocks)
    : editorParagraphs(selectedChapter.chapter.current_revision.blocks);
  const onEditorFailure = (error: unknown) => {
    if (historicalAcknowledgementUnavailable(error)) {
      setSwitchRecovery(HISTORICAL_ACKNOWLEDGEMENT_MESSAGE);
      return;
    }
    if (error instanceof AuthorUndoUnavailableError) {
      showUndoSentence(AUTHOR_UNDO_UNAVAILABLE_MESSAGES[error.reason]);
      return;
    }
    if (error instanceof AuthorUndoLaterChapterError) {
      showUndoSentence(laterChapterMessage(chapterName(shownTree, error.chapterId)));
      return;
    }
    if (error instanceof AuthorUndoUnchangedError) {
      if (saveStateRef.current === "needs_attention") return;
      showUndoSentence(AUTHOR_UNDO_UNCHANGED_MESSAGE);
      if (error.earlierBase) void checkFrontRef.current();
      return;
    }
    setReadOnly(true);
    setSaveState("needs_attention");
    setEditorFailure(error instanceof Error ? error.message : "Manuscript editor failed");
  };
  onEditorFailureRef.current = onEditorFailure;
  // The sentence of a refused large edit shows until the next edit that the editor takes.
  const onEditLimit = (limit: EditLimit | undefined) => setShownSentence((current) => limit !== undefined
    ? { text: EDIT_LIMIT_MESSAGES[limit], untilAct: false }
    : current !== undefined && EDIT_LIMIT_SENTENCES.includes(current.text) ? undefined : current);
  const openedProposal = (locator: ProposalLocator) => {
    copies.proposalsChanged();
    rememberLocator(locator);
    reportedRef.current += 1;
    const refresh = reportedRef.current;
    setProposalReports((current) => new Map(current).set(locator.proposalId, refresh));
    setProposalRefresh(refresh);
  };
  // Each Run read of the assistant panel reports the Proposals of the Run again. Only a report that this editor part
  // did not take, or a report after a failed read of the last refresh, starts a new read of the suggestions (#2072).
  const reportedProposal = (locator: ProposalLocator, state: string) => {
    const report = `${locator.proposalId}:${locator.runId}:${locator.decisionId}@${state}`;
    if (takenReportsRef.current.has(report) && failedReadsRef.current.size === 0) return;
    takenReportsRef.current.add(report);
    failedReadsRef.current.clear();
    openedProposal(locator);
  };
  // A click on a search result is the latest selection of the author (#2092). It ends each earlier navigation that is
  // not complete: a Proposal navigation, and a Chapter read with no switch in the contents. A switch in the contents
  // goes on to the Chapter of the result, as a click in the contents does. This also applies when the Chapter of the
  // result is on the screen or is the destination of the switch.
  const showPlace = (clicked: SearchPlace) => {
    // The focus of the choice. A waiting selection runs later with the same place and records nothing.
    chooseJump(clicked);
    proposalNavigation.sequence += 1;
    if (!structureRuns()) switchGenerationRef.current += 1;
    void selectChapter(clicked.chapterId, false, clicked);
  };
  const own: ProjectEditorHandle = {
    selectChapter: (id, contents, toField) => selectChapter(id, contents, undefined, pressOf(id, toField)), takesSelection, showPlace,
    removeChapter: (id) => { remove("chapter", id); }, removeVolume: (id) => { remove("volume", id); },
    deleteSteps, openedProposal, reportedProposal,
    showRecovery: setSwitchRecovery,
    endUndo: (counted) => { if (counted) showUndoSentence(AUTHOR_UNDO_UNCHANGED_MESSAGE); else endUndoSentence(); },
    saved: async () => {
      if (writing === undefined) return true;
      await writing.whenComposed();
      return await writing.flush() && saveStateRef.current !== "needs_attention";
    },
    navigateProposal: (destination) => {
      endUndoSentence();
      if (destination.focus !== undefined) chooseJump(destination.focus);
      openProposal(destination);
    },
  };
  useLayoutEffect(() => {
    handle.current = own;
    return () => { if (handle.current === own) handle.current = undefined; };
  });
  const arriving = arrival === undefined ? undefined : copies.get(arrival);
  // The input of an earlier Arriving Chapter has no text, so a newer selection ends it.
  let input = arrival === undefined || inputRef.current?.chapterId !== arrival ? undefined : inputRef.current;
  if (arrival !== undefined && arriving !== undefined && (input?.chapterId !== arrival
    || (input.revisionId !== arriving.revisionId && !input.hasInput()))) {
    // A newer Revision replaces the text of the Arriving Chapter. A focused editor keeps the focus and the caret.
    input = createArrivalInput(arrival, arriving, input?.chapterId === arrival && input.focused() ? input.caret()
      : undefined, shownWork);
  }
  inputRef.current = input;
  useSyncExternalStore(input?.subscribe ?? noChanges, () => input?.version());
  // The Arriving Chapter accepts input only when its copy has the fact "no open suggestion" and no notice is open
  // (ADR 0105).
  const accepting = input !== undefined && arriving?.noOpenSuggestion === true
    && unsavedNotice.current === undefined && !input.stopped() && !resultUnknown && !readOnlyTab;
  // While Arrival Input exists, the state line shows the saving state, and the tab asks before it unloads.
  const hasArrivalInput = input?.hasInput() === true || handOver !== undefined;
  // Each applied save moves the authoritative revision of the Editor Session.
  const authoritativeRevision = pending?.authoritative_revision_id ?? selectedChapter.chapter.current_revision.revision_id;
  const settlements = useSyncExternalStore(writing?.subscribe ?? noChanges, () => writing?.snapshot().settlements ?? 0);
  const listOf = useMemo(() => editorState.kind === "editor-ready"
    ? { database: editorState.database, project_scope: editorState.partition.project_scope } : undefined, [editorState]);
  const listWrites = useSyncExternalStore(writing?.subscribe ?? noChanges, () => writing?.snapshot().listWrites);
  const alert = shownSentence?.text;
  // The state line tells an Author Undo from its start to its end (ADR 0123).
  const undos = undosOf(entries);
  const undoing = useUndoing(histories.presses, undos);
  const shownSaveState = hasArrivalInput || undos.length > 0 && saveState === "saved" ? "saving" : saveState;
  useEffect(() => {
    if (!hasArrivalInput && writing === undefined) return;
    const prompt = (event: BeforeUnloadEvent) => {
      // A composition is no text yet. The page asks for the texts (`Stage1View`).
      if (!hasArrivalInput && writing?.hasIncompleteInput() !== true) return;
      event.preventDefault();
      event.returnValue = "";
    };
    globalThis.addEventListener("beforeunload", prompt);
    return () => { globalThis.removeEventListener("beforeunload", prompt); };
  }, [hasArrivalInput, writing]);
  const selectedChapterId = selectedChapter.chapter.chapter_id;
  /** True while the page can go on to another Chapter. */
  const pageOpens = () => switchRef.current !== undefined || undoOpensRef.current !== undefined
    || navigationRuns(proposalNavigation);
  /** The editor takes no input, and the page shows the reason. */
  const stopShows = () => saveState === "needs_attention" || !pageOpens() && (resultUnknown || !catchingUp
    && (readOnly || selectedChapterId !== currentChapterId));
  // A message to the assistant targets the Current Chapter, so the author cannot send one during the arrival.
  const sendable = selectedChapterId === currentChapterId && !readOnly && !resultUnknown && arrival === undefined
    && handOver === undefined && newChapter === undefined && !readOnlyTab;
  // A message has the text and the decisions of after each press of ⌘Z.
  const undoWaits = undos.length > 0 || undoing;
  const canSubmit = sendable && saveState === "saved" && !undoWaits;
  const waitsForSave = sendable && (saveState === "saving" || saveState === "saved" && undoWaits);
  // From the selection, the contents mark the Arriving Chapter as the selected Chapter.
  const partChapterId = arrival ?? selectedChapterId;
  // An Arriving Chapter with no copy does not show its text, so the editor part still shows the selected Chapter.
  const shownChapterId = arriving === undefined ? selectedChapterId : arrival ?? selectedChapterId;
  const shownTitle = chapterNames.get(shownChapterId) ?? arriving?.title ?? selectedChapter.chapter.title;
  useEffect(() => {
    onStatus({ chapterId: partChapterId, canSubmit, waitsForSave,
      shown: { chapterId: shownChapterId, title: shownTitle },
      revision: { chapterId: selectedChapter.chapter.chapter_id, id: authoritativeRevision } });
  }, [partChapterId, canSubmit, waitsForSave, shownChapterId, shownTitle, selectedChapter.chapter.chapter_id,
    authoritativeRevision, onStatus]);
  const lastPlaceIn = (chapterId: string) => ({
    read: () => lastPlaceOf(state.project.project_scope, chapterId),
    keep: (left: LastPlace) => { keepLastPlace(state.project.project_scope, chapterId, left, shownTree); } });
  // The saved Chapter text: each applied save moves the Editor Session base, and not the Chapter read (#1944).
  const savedRevision = writing?.snapshot().session.base_snapshot.materialized_revision ?? selectedChapter.chapter.current_revision;
  return (
    // One element, so that the end of this part removes the title and the text together: the text keeps its place then.
    <div className="manuscript-column">
      <div className="manuscript-notice">
        {alert === undefined ? null : (
            <p role="alert">{alert}</p>
          )}
        {readOnlyTab || readOnlyPart ? <ReadOnlyLine projectId={projectId} /> : null}
      </div>
      <h2>{newChapter === undefined ? shownTitle : chapterNames.get(newChapter.chapterId) ?? newChapter.title}</h2>
      <ArrivalNoticeSlot notice={unsavedNotice} />
      <ParagraphFirstLine.Provider value={paragraphFirstLine}>
        <BlockProposalDisplay
          key={selectedChapter.chapter.chapter_id}
          arriving={newChapter !== undefined ? newChapterView(newChapter)
            : arrival === undefined ? undefined
            : input === undefined ? { key: "earlier", blocks: editorBlocks }
            : { key: `${arrival}:${input.revisionId}`, blocks: input.blocks(), editable: accepting, input,
              keptCaret: input.startsAt,
              lastPlace: lastPlaceIn(arrival),
              // An Arriving Chapter that accepts no input moves the Block of the place into view.
              place: !accepting && place?.chapterId === arrival ? place : undefined, history: histories.of(arrival).edits }}
          historyControls={historyControls}
          history={histories.of(selectedChapter.chapter.chapter_id).edits}
          histories={histories}
          scope={state.project.project_scope}
          chapterId={selectedChapter.chapter.chapter_id}
          authoritativeRevisionId={selectedChapter.chapter.chapter_id === currentChapterId
            && pending !== null ? pending.authoritative_revision_id
            : selectedChapter.chapter.current_revision.revision_id}
          focusProposal={proposalFocus}
          focusPlace={place?.chapterId === selectedChapter.chapter.chapter_id ? place : undefined}
          onPlaceShown={(shown) => { setPlace((current) => current === shown ? undefined : current); }}
          locators={proposalLocators}
          requestRecord={requestRecord}
          refreshKey={proposalRefresh}
          reportedAt={proposalReports}
          onSuggestionReads={(part, failed) => {
            if (failed) failedReadsRef.current.add(part);
            else failedReadsRef.current.delete(part);
          }}
          safeToProject={(state.editor.kind !== "editor-ready" && pending === null)
            || selectedChapter.chapter.chapter_id !== currentChapterId
            || saveState === "saved"
            || (pending !== null
              && pending.body === savedRevision.body
              && JSON.stringify(pending.blocks) === JSON.stringify(savedRevision.blocks))}
          sentenceStore={decisionSentenceStore}
          onDecisionEnd={() => {
            copies.proposalsChanged();
          }}
          shownWork={shownWork}
          decisions={authorQueue}
          onDecisionPress={() => { actBegins({ ofChapter: selectedChapter.chapter.chapter_id }); }}
          installs={async (accepted, removed) => {
            const session = await acceptedSession(state, accepted);
            // An open IME composition keeps its text and its place, so the new text of the Chapter waits for its end.
            await writing?.whenComposed();
            if (partChapterRef.current !== selectedChapter.chapter.chapter_id) return true;
            if (session === undefined || editorState.kind !== "editor-ready" || !editsProject(projectId)) return false;
            const caret = removalCaret(removed);
            flushSync(() => {
              editorState.texts.installs(session);
              setAcceptedRevision(session.base_snapshot.authoritative_head_revision_id);
            });
            if (caret !== undefined) historyControls.current?.showCaret?.(caret);
            return true;
          }}
          onAccepted={async (settled, removed, limit) => {
            const read = stoppedFetch(fetchImpl, limit);
            const next = await (settled ? reopenControlledProject({ baseUrl, fetchImpl: read, cryptoImpl, opened })
              : openControlledProject({ baseUrl, projectId, fetchImpl: read, cryptoImpl }));
            limit.throwIfAborted();
            await writing?.whenComposed();
            // A switch of the Chapter ended before this open, so its Chapter stays.
            const still = () => partChapterRef.current === selectedChapter.chapter.chapter_id;
            // The next act of the queue finds the new part. An editor that stopped takes no input again, so a new one starts.
            if (still()) await shows(next, { still, anew: saveStateRef.current === "needs_attention", caret: caretHere(removalCaret(removed) ?? historyControls.current?.caret?.()) });
          }}
          pageLeft={() => partChapterRef.current !== selectedChapter.chapter.chapter_id}
          checkText={checkText}
          // The Undo of a new Chapter, or of the removal of a Chapter, opens another Chapter. The new editor shows before the
          // flag ends, so no key reaches the earlier one after it.
          onUndoOpens={async (chapterId, pressed) => {
            // No key and no selection reaches this editor from the answer to the end of the open.
            const own = undoOpensRef.current = {};
            const resumes = !readOnlyRef.current;
            flushSync(() => { setReadOnly(true); });
            try {
              const next = await (chapterId !== null ? reopen(chapterId) : openControlledProject({ baseUrl,
                projectId: state.project.project.project_id, fetchImpl, cryptoImpl }));
              const selection = next.kind === "project-ready" ? jumpAfterWait(CHAPTER_START, pressed) : undefined;
              if (next.kind === "project-ready" && selection !== undefined) {
                caretStore.current = { chapterId: next.chapter.chapter.chapter_id, selection };
              }
              await shows(next);
            } finally {
              // A new editor part ended this one. When this part stays, it goes on with its base.
              if (undoOpensRef.current === own) {
                undoOpensRef.current = undefined;
                if (resumes) setReadOnly(false);
                runWaiting();
              }
            }
          }}
          onUndoPress={() => { actBegins(); }} onUndoTree={onUndoTree} onUndoMoved={onUndoMoved}
          opens={() => pageOpens() || structureInFlightRef.current || catchUpRef.current !== undefined}
          editorStopped={() => !authorQueue.snapshot().entries.some(isDecision)
            && (stopShows() || staysRef.current)}
          blocks={editorBlocks}
          arrival={handOver}
          initialSelection={handOver === undefined ? caret?.selection : undefined}
          keptCaret={handOver === undefined ? caret?.kept : handOver.handsOver()}
          lastPlace={lastPlaceIn(selectedChapterId)}
          onSuggestionList={handOver === undefined ? undefined : decideHandOver}
          // A Selection Reference needs saved text, so none is available while the hand-over waits.
          referenceSource={handOver !== undefined ? undefined : {
            scope: state.project.project_scope,
            chapterId: selectedChapter.chapter.chapter_id,
            revisionId: selectedChapter.chapter.chapter_id === currentChapterId && pending !== null
              ? pending.authoritative_revision_id : selectedChapter.chapter.current_revision.revision_id,
            saved: selectedChapter.chapter.chapter_id !== currentChapterId || pending === null
              || saveState === "saved",
            tree: shownTree,
          }}
          editable={!readOnly && !navigationCommand && !resultUnknown && !catchingUp && !leaving}
          // The display of each shown Chapter records the fact "no open suggestion", also of a read-only view (#1934).
          startSuggestionRead={() => copies.suggestionRead(selectedChapter.chapter.chapter_id)}
          persistWorkspace={
            state.editor.kind === "editor-ready"
              && selectedChapter.chapter.chapter_id === currentChapterId
              ? state.editor
              : undefined
          }
          writing={selectedChapter.chapter.chapter_id === currentChapterId ? writing : undefined}
          baseUrl={baseUrl}
          fetchImpl={fetchImpl}
          cryptoImpl={cryptoImpl}
          onFailure={onEditorFailure}
          onEditLimit={onEditLimit}
        />
      </ParagraphFirstLine.Provider>
      <div className="editor-status">
      <ManuscriptStatisticsPanel
        projectId={state.project.project.project_id}
        baseUrl={baseUrl}
        fetchImpl={fetchImpl}
        currentChapterId={currentChapterId}
        saveState={writingSaveState}
        acceptedRevision={acceptedRevision}
        treeRevision={treeOpen?.open === state ? tree?.tree_revision : undefined}
        openTree={treeOpen?.open === state && treeOpen.first}
        open={state}
        reads={state.reads}
      />
      <small
        data-save-state={saveStateWith(newChapter, shownSaveState)}
        data-editor-failure={newChapter?.failure() ?? editorFailure ?? (activityStopped ? ACTIVITY_STOPPED_MESSAGE : "")}
        data-unsettled-intent-count={pending?.unsettled_intent_count ?? ""}
        data-authoritative-revision-id={authoritativeRevision}
        data-author-undo-frontier={pending?.author_undo_frontier_sequence ?? ""}
        data-arrival-no-open-suggestion={newChapter !== undefined ? "true" : arriving !== undefined ? String(arriving.noOpenSuggestion)
          : handOver === undefined ? "" : String(copies.get(currentChapterId)?.noOpenSuggestion === true)}
      >
        <SaveStateText state={saveStateWith(newChapter, decisionUnanswered && shownSaveState === "saved" ? "saving" : shownSaveState)}
          revision={authoritativeRevision} settlements={settlements}
          opening={arrival !== undefined && newChapter === undefined && !accepting && !hasArrivalInput}
          undoing={undoing} />
      </small>
      <ProjectActivityStatus
        workspace={
          state.editor.kind === "editor-ready"
            && selectedChapter.chapter.chapter_id === currentChapterId
            ? state.editor
            : undefined
        }
        baseUrl={baseUrl}
        fetchImpl={fetchImpl}
        revisionKey={pending?.authoritative_revision_id ?? ""}
        onEvents={(events) => { copies.activity(events); onProjectActivity(events); }}
        place={activityStore}
        stopped={activityStopped}
        onUnavailable={(code) => {
          setReadOnly(true);
          setActivityStopped(true);
          if (code === "resource_unavailable") {
            void confirmProjectDeleted({ baseUrl, fetchImpl, scope: state.project.project_scope }).catch(() => {});
          }
        }}
      />
      </div>
      {listOf !== undefined ? <LocalRecoveryPanel
        workspace={listOf}
        listWrites={listWrites}
        unread={editorState.kind === "editor-ready" && editorState.texts.unread}
      /> : readOnlyPart ? null : <StoredRecoveryPanel scope={state.project.project_scope} />}
    </div>
  );
}

const PROJECT_ACTIONS_WIDTH = 172;

/** The title of a Project of the home page and its menu: 重命名, 归档, and, with `onDelete`, 删除. */
function RenameProjectForm({ change, projectId, onDelete }: {
  change: ProjectChange;
  projectId: string;
  /** With this, the menu also has 删除, which runs this with the menu control. */
  onDelete?: (opener: HTMLElement | null) => void;
}) {
  const rename = useProjectRename(change, projectId);
  const [menu, setMenu] = useState<MenuOpening>();
  const control = useRef<HTMLButtonElement>(null);
  const { failure } = change;
  const busy = change.revision === undefined || change.waits;
  return (
    <div data-project-id={projectId} onContextMenu={(event) => {
      event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY, flip: event.clientY });
    }}>
      {rename.form}
      <SymbolButton ref={control} data-project-menu="" name="项目菜单" aria-haspopup="menu"
        aria-expanded={menu !== undefined} onClick={() => setMenu(menu === undefined ? "control" : undefined)}>
        <MoreSymbol />
      </SymbolButton>
      {menu === undefined ? null : <Menu label="项目菜单" marker="data-project-actions" control={control}
        onClose={() => setMenu(undefined)}
        place={() => ({ ...placeOf(menu, control.current), width: PROJECT_ACTIONS_WIDTH, edge: "left", side: "below" })}
        atPointer={menu !== "control"}
        groups={[{ rows: [
          { key: "rename", label: "重命名", disabled: busy, opensField: true, data: { "data-begin-rename-project": "" },
            onChoose: rename.begin },
          { key: "archive", label: "归档", disabled: busy, data: { "data-archive-project": "" },
            onChoose: () => change.archive() },
        ] }]}
        deletes={onDelete === undefined ? undefined : { key: "delete", label: "删除", disabled: busy,
          data: { "data-delete-project": "" }, onChoose: () => onDelete(control.current) }} />}
      {failure === undefined ? null : <p data-rename-error>{failure.sentence}</p>}
    </div>
  );
}

function EmptyProjectReadyView({
  project,
  name,
  tree: openedTree,
  treeSequence,
  texts,
  baseUrl,
  fetchImpl,
  cryptoImpl,
  onApplied,
  open,
  presses,
  acts,
  authorQueue,
  newChapters,
  waitingStore,
  unsavedNotice,
  settingsControl,
  paragraphFirstLine,
  searchTimers,
}: {
  paragraphFirstLine: FirstLine;
  presses: UndoPresses;
  acts: ChapterHistories["acts"];
  authorQueue: AuthorQueue;
  newChapters: NewChapters;
  waitingStore: { current: WaitingSelection | undefined };
  settingsControl: SettingsControl;
  searchTimers: PageTimers | undefined;
  project: GetProjectResponse;
  /** The title and the revision of the Project, with a waiting rename over them. */
  name: ProjectChange;
  tree: GetManuscriptTreeResponse;
  treeSequence: number;
  texts: UnsavedTexts | undefined;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  /** Opens the Project again after an applied command, and shows it. */
  onApplied: () => Promise<void>;
  /** The open of the Project after an Author Undo. */
  open: ProjectOpen;
  unsavedNotice: ArrivalNotice;
}) {
  const readOnly = useReadOnlyTab();
  // No Chapter shows the unsaved texts, so they go into the list. The ones of a new Chapter stay on the page.
  const [textsView, setTextsView] = useState(texts?.snapshot());
  useLayoutEffect(() => texts?.adopt(undefined, { onEarlierBase: () => {},
    onChange: () => { setTextsView(texts.snapshot()); } }), [texts]);
  const newChapter = newChapters.shown;
  const [plusSlot, setPlusSlot] = useState<HTMLElement | null>(null);
  // A Project with no Chapter has no match, and the search says so.
  const search = useManuscriptSearch({ projectId: project.project.project_id, baseUrl, fetchImpl,
    chapterTitles: new Map(), currentChapterId: undefined, saved: {}, timers: searchTimers });
  const [addressNotice, setAddressNotice] = useState<string>();
  // Each open of the Project gives the tree of this view. The open after a command also gives the Author Undo Frontier,
  // and it can end this view, so the next command goes after it.
  const steps: QueueView["steps"] = async (act, go) => {
    const end = await go();
    if (end.kind === "applied") await onApplied();
    else if (act.kind === "delete") {
      undo.tell(end.kind === "historical" ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE
        : act.item === "chapter" ? "无法删除章节。" : "无法删除卷。");
    }
  };
  const ownChanges = useTreeChanges(authorQueue, { steps,
    applied: (entry, action) => { acts.addCommand(entry, action, leavesEmptyProject(entry.act)); } }, openedTree);
  const remove = (item: TreeItem, target: string) => { changes.add({ kind: "delete", item, target }, () => {}); };
  useLayoutEffect(() => { ownChanges.take(treeSequence, openedTree); }, [openedTree]);
  const undo = useEmptyProjectUndo({ projectId: project.project.project_id, opened: openedTree, changes: ownChanges,
    acts, open, presses, covered: newChapter !== undefined, authorQueue, baseUrl, fetchImpl, cryptoImpl });
  const { changes } = undo;
  const { tree } = changes;
  const newTitle = newChapter && (chapterName(changes.shown, newChapter.chapterId) ?? newChapter.title);
  useTabTitle(workspaceTabTitle(name.title, newTitle));
  const saveState = saveStateWith(newChapter, textsView?.saveState ?? "saved");
  const failure = undo.sentence ?? addressNotice;
  // A Project with no Chapter has no Chapter to open from the address.
  const holdAddressConversation = useAddressChapter({ tree, currentChapterId: undefined, opensChapters: false,
    open: async () => false, onNotFound: () => setAddressNotice(ADDRESS_CHAPTER_NOT_FOUND_SENTENCE) });
  return (
    <WritingWorkspace
      holdAddressConversation={holdAddressConversation}
      onConversationOpener={settingsControl.takeConversationOpener}
      assistant={{
        scope: project.project_scope,
        canSubmit: false,
        baseUrl, fetchImpl, cryptoImpl, openMemoryEntry: settingsControl.openEntry,
      }}
      tree={(
        <>
          <TreeTop plusSlot={setPlusSlot}
            title={<ProjectTitle change={name} projectId={project.project.project_id} baseUrl={baseUrl}
              fetchImpl={fetchImpl} leave={settingsControl.leave} />}
            search={search} />
          {search.matches}
          {failure === undefined ? null : <p role="alert">{failure}</p>}
          <ArrivalNoticeSlot notice={unsavedNotice} />
          <ManuscriptTree
            plusSlot={plusSlot}
            hidden={search.showsMatches}
            projectId={project.project.project_id}
            tree={changes.shown}
            changes={changes}
            empty
            selectedChapterId={newChapter?.chapterId}
            newChapter={newChapter}
            onSelectChapter={(chapterId, toField = false) => {
              const act = newChapter?.chapterId === chapterId ? undefined : createIn(changes, chapterId);
              const press = act && pressNewChapter(act, toField);
              // With letters in the one that shows, the workspace shows it later, as each other selection.
              const waits = press !== undefined && newChapter?.hasInput() === true;
              waitingStore.current = waits ? { chapterId, contents: true, press } : undefined;
              if (press !== undefined && !waits) newChapters.show(press);
            }}
            onVolumeUpdated={() => {}}
            onRemoveChapter={(target) => { remove("chapter", target); }}
            onRemoveVolume={(target) => { remove("volume", target); }}
          />
          <div className="tree-footer">
            <ProjectSettingsLink projectId={project.project.project_id} onOpen={settingsControl.open} />
          </div>
        </>
      )}
      editor={<>
        <ManuscriptMore controls={newChapter?.controls ?? undo.controls} />
        {readOnly ? <div className="manuscript-notice"><ReadOnlyLine projectId={project.project.project_id} /></div> : null}
        {newChapter === undefined ? <p className="no-chapter-line">还没有章。请在左侧上方的 ＋ 菜单中先创建卷，再创建章。</p> : <>
          <h2>{newTitle}</h2>
          <ParagraphFirstLine.Provider value={paragraphFirstLine}>
            <ArrivingEditor key={newChapter.chapterId} arriving={newChapterView(newChapter)} presses={presses}
              onFailure={() => { undo.tell(AUTHOR_UNDO_UNCHANGED_MESSAGE); }}
              onEditLimit={(limit) => { undo.tell(limit === undefined ? undefined : EDIT_LIMIT_MESSAGES[limit]); }} />
          </ParagraphFirstLine.Provider>
          <div className="editor-status">
            <small data-save-state={saveState} data-editor-failure={newChapter.failure() ?? ""}>
              <SaveStateText state={saveState} revision="" settlements={0} opening={false}
                undoing={undo.undoing} />
            </small>
          </div>
        </>}
        {readOnly ? null : <StoredRecoveryPanel scope={project.project_scope} listWrites={textsView?.listWrites ?? 0} unread={texts?.unread} />}
      </>}
    />
  );
}

/** The start of the first paragraph of a Chapter, as a ProseMirror position. */
const CHAPTER_START: EditorSelection = { anchor: 1, head: 1 };

async function createNewProject(
  title: string,
  props: Omit<Stage1ViewProps, "state">,
): Promise<ControlledProjectState> {
  try {
    const idempotencyKey = uuidV7(props.cryptoImpl);
    const createProjectInput = {
      title,
      first_chapter: { volume_title: "第一卷", chapter_title: "第一章" },
      client_contract_revision:
        RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
      security_policy_revision: SECURITY_POLICY_REVISION,
      correlation_id: uuidV7(props.cryptoImpl),
    };
    // The Server gives a repeat with the same key the first answer, so a lost answer makes no second Project.
    const projectId = uuidV7(props.cryptoImpl);
    const created = await withOneRetry(() => createProject({
      baseUrl: props.baseUrl,
      fetchImpl: openFetch(props.fetchImpl),
      idempotencyKey,
      request: {
        command_schema: RELEASE_1_OPERATIONS.createProject.requestSchema,
        prospective_project_id: projectId,
        create_project_input: createProjectInput,
      },
    }));
    return await openControlledProject({
      baseUrl: props.baseUrl,
      projectId: created.project_scope.project_id,
      fetchImpl: props.fetchImpl,
      cryptoImpl: props.cryptoImpl,
    });
  } catch {
    return {
      kind: "project-blocked",
      code: "project_unavailable",
      heading: "StoryOS 无法打开项目",
      message: "无法读取这个受控项目或其当前章节。",
    };
  }
}

/** One row of the archived section: the title, which does not open the Project, and its restore control (ADR 0120). */
function ArchivedProjectRow({ item, change, onDelete }: {
  item: ProjectListItem;
  change: ProjectChange;
  onDelete: (opener: HTMLElement) => void;
}) {
  return (
    <li className="project-row" aria-busy={change.waits || undefined}>
      <span data-archived-project-id={item.project_scope.project_id}>{change.title}</span>
      <button type="button" data-restore-project disabled={change.waits} onClick={change.restore}>恢复</button>
      <button type="button" data-delete-project disabled={change.waits}
        onClick={(event) => onDelete(event.currentTarget)}>删除</button>
      {change.failure === undefined ? null : <p data-rename-error>{change.failure.sentence}</p>}
    </li>
  );
}

/** The sentence below the create form of the home page while a Project opens (ADR 0123). */
type HomeSentence = "正在打开项目…" | "正在创建项目…";

function ProtectedReadyView({
  baseUrl, fetchImpl, cryptoImpl, setCurrent, onCreated,
}: Omit<Stage1ViewProps, "state"> & {
  setCurrent: (state: ControlledProjectState) => void;
  onCreated: (state: ControlledProjectState) => void;
}) {
  const [library, setLibrary] = useState<ProjectListItem[] | null>(null);
  // The home page opens or creates one Project at a time, because each open adds one history entry (#1992).
  const waiting = useRef(false);
  // The sentence of the open or the create shows from the click until its end (ADR 0123).
  const [opening, setOpening] = useState<HomeSentence>();
  const openOne = (open: () => Promise<ControlledProjectState>, take: (state: ControlledProjectState) => void,
    sentence: HomeSentence) => {
    if (waiting.current) return;
    waiting.current = true;
    setOpening(sentence);
    void open().then(take).finally(() => {
      waiting.current = false;
      setOpening(undefined);
    });
  };
  // Two list reads can answer in the other order. The page shows an answer only when its read started after the read
  // of the shown list, so an older answer does not show an archived Project in the list again.
  const lastRead = useRef(0);
  const shownRead = useRef(0);
  const readLibrary = (failed: () => void, sweep = false) => {
    const read = ++lastRead.current;
    void listProjects({ baseUrl, fetchImpl })
      .then((response) => {
        // The first list read of the page also removes the copies of the Projects that another browser deleted.
        if (sweep) void sweepProjectCopies(response, () => listProjects({ baseUrl, fetchImpl })).catch(() => {});
        if (read < shownRead.current) return;
        shownRead.current = read;
        setLibrary(response.projects);
      })
      .catch(failed);
  };
  useEffect(() => {
    readLibrary(() => { setLibrary([]); }, true);
  }, [baseUrl, fetchImpl]);
  const [deleting, setDeleting] = useState<ProjectListItem>();
  // The control of the row whose delete question shows. The focus goes back to it.
  const deleteOpener = useRef<HTMLElement | null>(null);
  const askDelete = (item: ProjectListItem) => (opener: HTMLElement | null) => {
    deleteOpener.current = opener;
    setDeleting(item);
  };
  const refreshLibrary = () => { readLibrary(() => {}); };
  // The read that the queue of the Project commands asks for after a conflict or an unknown result: a list read that
  // starts now. The page shows its list, and the queue takes the Project of the list (#2395).
  const readListedProject = async (projectId: string): Promise<ProjectTarget> => {
    const read = ++lastRead.current;
    const response = await listProjects({ baseUrl, fetchImpl });
    if (read >= shownRead.current) {
      shownRead.current = read;
      setLibrary(response.projects);
    }
    const item = response.projects.find((each) => each.project_scope.project_id === projectId);
    if (item === undefined) throw new Error("The Project is not in the list.");
    return { projectId, title: item.title, revision: item.revision, archived: item.archived };
  };
  // An applied answer goes into the shown list when its revision is higher than the revision of the row. A list read
  // follows it, and each list read that started before it shows nothing. A no-effect answer has nothing for the list,
  // which has the title and the revision of one read.
  const changes = useProjectChanges({ baseUrl, fetchImpl, cryptoImpl, read: readListedProject, onAnswer: (answer) => {
    if (answer.kind === "authoritative_applied") {
      shownRead.current = lastRead.current + 1;
      const { title, revision, archived } = answer;
      setLibrary((now) => now?.map((item) => item.project_scope.project_id !== answer.projectId
        || BigInt(item.revision) >= BigInt(revision) ? item
        : { ...item, title, revision, ...(archived === undefined ? {} : { archived }) }) ?? now);
    }
    // After a conflict, the queue reads the list itself (#2395).
    if (answer.kind === "authoritative_applied" || (answer.command !== "rename" && answer.kind !== "conflicted")) {
      refreshLibrary();
    }
  } });
  const shown = library?.map((item) => ({ item, change: changes.of({ projectId: item.project_scope.project_id,
    title: item.title, revision: item.revision, archived: item.archived }) }));
  const listed = shown?.filter(({ change }) => !change.archived) ?? [];
  const archived = shown?.filter(({ change }) => change.archived) ?? [];
  // The archived section keeps its open state when it goes and comes back, as for a failed restore of its only row.
  const [archivedOpen, setArchivedOpen] = useState(false);
  const keepOpenState = useCallback((section: HTMLDetailsElement | null) => {
    if (section === null) return undefined;
    return () => { setArchivedOpen(section.open); };
  }, []);
  return (
    <section className="home-page">
      <h1>StoryOS</h1>
      {listed.length > 0 ? (
        <ul className="project-list">
          {listed.map(({ item, change }) => (
            <li key={item.project_scope.project_id} className="project-row" aria-busy={change.waits || undefined}>
              <button
                type="button"
                data-project-id={item.project_scope.project_id}
                data-open={item.open.kind}
                data-revision={item.revision}
                disabled={opening !== undefined}
                onClick={() => {
                  // During the wait, an open could read the state from before the answer.
                  if (change.waits) return;
                  openOne(() => openControlledProject({
                    baseUrl,
                    projectId: item.project_scope.project_id,
                    fetchImpl,
                    cryptoImpl,
                  }), setCurrent, "正在打开项目…");
                }}
              >
                {change.title}
              </button>
              <RenameProjectForm change={change} projectId={item.project_scope.project_id}
                onDelete={askDelete(item)} />
            </li>
          ))}
        </ul>
      ) : null}
      {archived.length > 0 ? (
        <details className="archived-projects" open={archivedOpen} ref={keepOpenState}>
          <summary>已归档（{archived.length}）</summary>
          <ul className="project-list">
            {archived.map(({ item, change }) => (
              <ArchivedProjectRow key={item.project_scope.project_id} item={item} change={change}
                onDelete={askDelete(item)} />
            ))}
          </ul>
        </details>
      ) : null}
      {deleting === undefined ? null : <ProjectDeleteDialog item={deleting} opener={deleteOpener} baseUrl={baseUrl}
        fetchImpl={fetchImpl} cryptoImpl={cryptoImpl} onClose={() => { setDeleting(undefined); }}
        onSettled={() => { setDeleting(undefined); refreshLibrary(); }} />}
      <form
        className="project-create"
        onSubmit={(event) => {
          event.preventDefault();
          const title = String(new FormData(event.currentTarget).get("title") ?? "").trim();
          if (!title) return;
          openOne(() => createNewProject(title, { baseUrl, fetchImpl, cryptoImpl }), onCreated, "正在创建项目…");
        }}
      >
        <label>
          项目标题
          <input name="title" required maxLength={1024} />
        </label>
        <button type="submit" disabled={opening !== undefined}>创建项目</button>
      </form>
      {opening === undefined ? null : <p role="status" data-home-opening="">{opening}</p>}
    </section>
  );
}

/** The base snapshot of the Editor Session of a state. */
function baseOf(state: ControlledProjectState) {
  return state.kind === "project-ready" && state.editor.kind === "editor-ready"
    ? state.editor.session.base_snapshot.snapshot_id : undefined;
}

function Stage1View({
  state, baseUrl, fetchImpl, cryptoImpl, writingTimers, searchTimers, setBootState, settingsShown = false,
}: Stage1ViewProps & { setBootState: (kind: string) => void }) {
  const [current, setCurrent] = useState(state);
  // The one owner of the title, the revision, and the default first line of the open Project (project-fields.ts).
  const fields = useProjectFields({ baseUrl, fetchImpl, opened: state });
  const openScope = current.kind === "project-ready" || current.kind === "empty-project-ready"
    ? current.project.project_scope : undefined;
  const take = (next: ControlledProjectState) => {
    // An open can end after its page: the texts are then the ones of a later page.
    if (!open.current) return;
    // A page that shows no Project lets another tab edit it.
    if (!("project" in next) && openScope !== undefined) void leaveProject(openScope.project_id);
    fields.take(next);
    if (next.kind === "empty-project-ready") {
      // The steps of the Chapters went with them. A new Chapter that shows keeps its own ones.
      if (newChapters.now() === undefined) setHistories(({ acts }) => createChapterHistories(presses, acts.ofTree()));
      if (waitingStore.current?.press === undefined) waitingStore.current = undefined;
    }
    setCurrent(next);
  };
  const [presses] = useState(() => new UndoPresses());
  const { edits, view: projectEdit } = useProjectEdit({ current, endUndos: () => { presses.end(); authorQueue.dropUndos(); },
    show: (next) => { void shows(next, { anew: true }); }, rests: () => newChapterRests(),
    open: (projectId) => openControlledProject({ baseUrl, projectId, fetchImpl, cryptoImpl }) });
  // The rename and the change of the default first line of the open Project wait for each other, and stay through each
  // change of the view during their wait. The owner takes each answer that is not a conflict, and the read
  // that the queue asks for after a conflict or an unknown result.
  const renames = useProjectChanges({ baseUrl, fetchImpl, cryptoImpl, current: (projectId) => {
    const now = fields.now();
    return now?.projectId === projectId ? now : undefined;
  }, read: fields.readNow, onAnswer: (answer) => {
    const now = fields.now();
    if (answer.kind === "conflicted" || now?.projectId !== answer.projectId) return;
    fields.answered({ projectId: answer.projectId, title: answer.title, revision: answer.revision,
      firstLine: answer.firstLine ?? now.firstLine });
  } });
  const openFields = fieldsOf(current);
  const shownFields = fields.shown !== undefined && fields.shown.projectId === openFields?.projectId ? fields.shown
    : openFields;
  const change = shownFields === undefined ? undefined : renames.of(shownFields);
  // The tree shows the failure of a rename, and the section 正文 the failure of a change of the default first line.
  // A change of the default first line that waits does not stop a rename: the rename goes after it.
  const name = change === undefined ? undefined : { ...change,
    waits: change.waitsFor.some((command) => command !== "first_line") };
  const firstLine: FirstLineSetting = { shown: change?.firstLine ?? "indented",
    waits: change?.waitsFor.includes("first_line") ?? false,
    failure: change?.firstLineFailure?.sentence,
    choose: (value) => { change?.chooseFirstLine(value); } };
  const [editorGeneration, setEditorGeneration] = useState(0);
  const [unsaved, setUnsaved] = useState<UnsavedArrival>();
  const [noticeActions] = useState(() => ({ show: setUnsaved, close: () => { setUnsaved(undefined); } }));
  const unsavedNotice: ArrivalNotice = { current: unsaved, ...noticeActions };
  const [proposalFocus, setProposalFocus] = useState<ProposalFocus>();
  const proposalNavigation = useRef<ProposalNavigation>({ sequence: 0, queue: Promise.resolve() });
  const proposalLocatorStore = useRef(new Map<string, ProposalLocator[]>());
  const textsRef = useRef<UnsavedTexts>(undefined);
  const [authorQueue] = useState(() => createAuthorQueue({
    press: () => textsRef.current?.press(0, true),
    started: lastTreeRead,
    read: (projectId) => startTreeRead({ baseUrl, projectId,
      fetchImpl: limitedFetch(fetchImpl, DECISION_SEND_LIMIT_MS, () => {}) }),
    send: (request, key, limitMs) => sendTreeCommand({ baseUrl, fetchImpl, cryptoImpl }, request, key, limitMs),
    newKey: () => uuidV7(cryptoImpl),
  }));
  const [histories, setHistories] = useState(() => createChapterHistories(presses));
  const caretStore = useRef<ChapterCaret>(undefined);
  const waitingStore = useRef<WaitingSelection>(undefined);
  const [openPauses] = useState(() => createRetryPauses(writingTimers));
  const texts = current.kind === "empty-project-ready" ? current.texts
    : current.kind === "project-ready" && current.editor.kind === "editor-ready" ? current.editor.texts : undefined;
  textsRef.current = texts;
  const newChapters = useNewChapters({ queue: authorQueue, texts, histories, edits,
    openChapterId: current.kind === "project-ready" ? openChapterOf(current) : undefined });
  const newChapterRests = async () => {
    const shown = newChapters.now();
    if (shown?.composing() === true) await compositionEnded(shown);
  };
  const shows: ShowProject = async (next, { anew = false, still, caret } = {}) => {
    if (newChapters.now()?.composing() === true) {
      await newChapterRests();
      if (still?.() === false) return false;
    }
    const shown = newChapters.now();
    const own = shown?.controls.current?.caret?.();
    let given = caret;
    if (shown !== undefined && own !== undefined) {
      // The next editor takes the focus only from no field (`showsJump`).
      const kept = shown.keptCaret.current = { ...own, focused: true };
      if (next.kind === "project-ready" && openChapterOf(next) === shown.chapterId) {
        given = { chapterId: shown.chapterId, kept };
        openPauses.restart();
      }
    }
    if (given !== undefined) caretStore.current = given;
    flushSync(() => {
      take(next);
      if (anew) setEditorGeneration((value) => value + 1);
    });
    // An open that keeps the editor part, or fails, leaves no caret for a later one.
    if (given !== undefined && caretStore.current === given) caretStore.current = undefined;
    if (shown !== undefined) shown.keptCaret.current = undefined;
    return true;
  };
  const open = useRef(true);
  useEffect(() => () => {
    open.current = false;
    openPauses.close();
  }, []);
  // Another tab or browser deleted the open Project (ADR 0120): the tab shows only that, and it removes its copies.
  const [deleted, setDeleted] = useState(false);
  useEffect(() => {
    if (openScope === undefined) return undefined;
    // Another browser can delete the Project, so each return to the front reads the Project list one time.
    const front = () => {
      if (document.visibilityState !== "visible") return;
      void confirmProjectDeleted({ baseUrl, fetchImpl, scope: openScope }).catch(() => {});
    };
    document.addEventListener("visibilitychange", front);
    const shut = () => {
      // With no owner, no write and no send of the page comes after the delete.
      void closeUnsavedTexts(true);
      removeProjectCopies(openScope);
      setDeleted(true);
    };
    // The delete can come before this view, for example while the page opens the Journal.
    if (isProjectDeleted(openScope.project_id)) shut();
    const stop = onProjectDeleted((projectId) => { if (projectId === openScope.project_id) shut(); });
    return () => { document.removeEventListener("visibilitychange", front); stop(); };
  }, [openScope?.owner_user_id, openScope?.project_id, baseUrl, fetchImpl]);
  useEffect(() => () => {
    void closeUnsavedTexts();
  }, []);
  useEffect(() => {
    if (deleted) return undefined;
    const prompt = (event: BeforeUnloadEvent) => {
      // A write ends with no draw, so this reads the owner of the texts at the event. A composition is no text yet.
      if (newChapters.now()?.composing() !== true && texts?.snapshot().onlyOnPage !== true) return;
      event.preventDefault();
      event.returnValue = "";
    };
    globalThis.addEventListener("beforeunload", prompt);
    return () => { globalThis.removeEventListener("beforeunload", prompt); };
  }, [deleted, texts]);
  useEffect(() => { setBootState(deleted ? "project-deleted" : current.kind); }, [current, deleted, setBootState]);
  // A Project that the home page opens or creates is at its address, so a reload keeps it. Each address has its own
  // page, so a move in the browser history loads the page of the new address. A move between the workspace and its
  // settings address only opens or closes the settings card.
  const shownPath = useRef(globalThis.location.pathname);
  const settings = useSettingsCard({ scope: openScope, baseUrl, fetchImpl, cryptoImpl, initiallyShown: settingsShown,
    shownPath, firstLine });
  const settingsMoved = useEffectEvent(settings.moved);
  const openedFromHome = (next: ControlledProjectState) => {
    const opened = fieldsOf(next);
    if (opened === undefined) return;
    shownPath.current = projectPath(opened.projectId);
    globalThis.history.pushState(null, "", shownPath.current);
  };
  useEffect(() => {
    const moved = () => {
      if (settingsMoved() || globalThis.location.pathname === shownPath.current) return;
      // A page that asks before it leaves, for an unsaved Arrival Input (ADR 0105), stays: the move goes back to the
      // entry of the shown page. The same `beforeunload` listeners decide, so the rule of the prompt is the only rule.
      const asking = new Event("beforeunload", { cancelable: true });
      globalThis.dispatchEvent(asking);
      if (asking.defaultPrevented) globalThis.history.go(1);
      else globalThis.location.reload();
    };
    globalThis.addEventListener("popstate", moved);
    return () => { globalThis.removeEventListener("popstate", moved); };
  }, []);
  if (deleted) {
    return (
      <section role="alert" data-project-deleted="">
        <h1>此项目已删除</h1>
        <a href="/" data-project-list-link="">返回项目列表</a>
      </section>
    );
  }
  if (current.kind === "project-ready") {
    // The workspace stays through each command of one Project. Volume removal keeps the current Chapter, so the chapter
    // key stays put. A deletion of the Chapter of the base moves the base, and the new base snapshot starts the editor
    // part again.
    // The settings card is the first child in each workspace view, so it stays when a first Chapter opens.
    return <ReadOnlyTab value={!edits}>
      {settings.card}
      <ProjectReadyView
        key={current.project.project.project_id}
        editorKey={`${editorGeneration}:${
          current.project.project.open.kind === "current_chapter" ? openChapterOf(current) : current.project.project.project_id
        }:${
          current.editor.kind === "editor-ready" ? baseOf(current) : current.editor.kind
        }`}
        state={current}
        baseUrl={baseUrl}
        fetchImpl={fetchImpl}
        cryptoImpl={cryptoImpl}
        proposalNavigation={proposalNavigation.current}
        proposalFocus={proposalFocus}
        proposalLocatorStore={proposalLocatorStore.current}
        writingTimers={writingTimers}
        searchTimers={searchTimers}
        onProposalOpened={(next, focus) => { setProposalFocus(focus); take(next); }}
        shows={shows}
        projectEdit={projectEdit}
        name={name!}
        paragraphFirstLine={firstLine.shown}
        onProjectActivity={fields.activity}
        unsavedNotice={unsavedNotice}
        settingsControl={settings.control}
        authorQueue={authorQueue}
        newChapters={newChapters}
        histories={histories}
        caretStore={caretStore}
        waitingStore={waitingStore}
        openPauses={openPauses}
      />
    </ReadOnlyTab>;
  }
  if (current.kind === "empty-project-ready") {
    return <ReadOnlyTab value={!edits}>
      {settings.card}
      <EmptyProjectReadyView
        key={current.project.project.project_id}
        project={current.project}
        searchTimers={searchTimers}
        name={name!}
        tree={current.tree}
        treeSequence={current.treeSequence}
        texts={current.texts}
        baseUrl={baseUrl}
        fetchImpl={fetchImpl}
        cryptoImpl={cryptoImpl}
        paragraphFirstLine={firstLine.shown}
        onApplied={async () => {
          const opens = () => openControlledProject({ baseUrl, projectId: current.project.project.project_id, fetchImpl, cryptoImpl });
          let next = await opens();
          // One lost answer does not take the letters off the page.
          while (next.kind === "project-blocked" && open.current && newChapters.now()?.hasInput() === true) {
            await openPauses.wait();
            next = await opens();
          }
          await shows(next);
        }}
        open={{ read: () => openControlledProject({ baseUrl, projectId: current.project.project.project_id, fetchImpl,
          cryptoImpl }), show: (next, pressed) => shows(next, { caret: next.kind !== "project-ready" ? undefined
            : { chapterId: openChapterOf(next), selection: jumpAfterWait(CHAPTER_START, pressed) } }) }}
        unsavedNotice={unsavedNotice}
        settingsControl={settings.control}
        presses={presses}
        acts={histories.acts}
        authorQueue={authorQueue}
        newChapters={newChapters}
        waitingStore={waitingStore}
      />
    </ReadOnlyTab>;
  }
  if (current.kind === "protected-ready") {
    return (
      <ProtectedReadyView
        baseUrl={baseUrl}
        fetchImpl={fetchImpl}
        cryptoImpl={cryptoImpl}
        setCurrent={(next) => { openedFromHome(next); take(next); }}
        onCreated={(next) => {
          openedFromHome(next);
          if (next.kind === "project-ready") caretStore.current = { chapterId: openChapterOf(next), selection: CHAPTER_START };
          take(next);
        }}
      />
    );
  }
  return (
    <section role="alert">
      <h1>{current.heading}</h1>
      <p>{current.message}</p>
      <pre>{JSON.stringify({ code: current.code, details: current.details }, null, 2)}</pre>
      <ArrivalNoticeSlot notice={unsavedNotice} />
    </section>
  );
}

/** Renders the workspace into `root`. Unmount the returned React root to close its Editor Session controller. */
export function mountStage1View(root: HTMLElement, props: Stage1ViewProps): Root {
  root.dataset.bootState = props.state.kind;
  const reactRoot = createRoot(root);
  reactRoot.render(
    <Stage1View {...props} setBootState={(kind) => { root.dataset.bootState = kind; }} />,
  );
  return reactRoot;
}
