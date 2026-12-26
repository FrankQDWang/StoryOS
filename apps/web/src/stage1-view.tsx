import { endRepeats } from "./closed-tab-work.ts";
import type { EditLimit } from "./author-edit-limit.ts";
import { LocalRecoveryPanel, StoredRecoveryPanel } from "./local-recovery-panel.tsx";
import {
  useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";

import {
  createProject,
  createProjectChallenge,
  getManuscriptTree,
  listProjects,
  RELEASE_1_OPERATIONS,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  FirstLine,
  GetChapterResponse,
  GetManuscriptTreeResponse,
  GetProjectResponse,
  ProjectListItem,
  StoryOSQueryOptions,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { openControlledProject, readCurrentChapter, reopenControlledProject } from "./boot.ts";
import { stoppedFetch } from "./decision-request-limit.ts";
import { acceptedProjectState, hasStoredDecision } from "./editor-session.ts";
import {
  CHAPTER_SWITCH_WAITING_SENTENCE,
  chapterSwitchRecoveryMessage,
  DECISION_RUNS_SENTENCE,
  openSelectedChapter,
  selectedChapterSurface,
} from "./chapter-navigation.ts";
import { ArrivalNoticeSlot, type ArrivalNotice, type UnsavedArrival } from "./arrival-notice.tsx";
import { acceptedRemovalCaret, reopenWithCaret, type BlockCaret } from "./accepted-removal-caret.ts";
import { createArrivalInput, type ArrivalInput, type EditorSelection } from "./arrival-input.ts";
import type { PageDecisionCall } from "./proposal-decision-flow.ts";
import { ManuscriptMore, type HistoryControls } from "./manuscript-more.tsx";
import { type ProjectOpen, useEmptyProjectUndo } from "./empty-project-undo.ts";
import { AUTHOR_UNDO_UNAVAILABLE_MESSAGES, AUTHOR_UNDO_UNCHANGED_MESSAGE } from "./undo-sentences.ts";
import { createChapterHistories, type ChapterHistories } from "./chapter-edit-history.ts";
import { HeldPresses } from "./held-presses.ts";
import { chapterText, createChapterCopies, editorParagraphs, type ChapterCopies } from "./chapter-copies.ts";
import { deleteOwnedChapter } from "./delete-chapter.ts";
import { deleteOwnedVolume } from "./delete-volume.ts";
import type {
  ControlledProjectState,
  EditorReadyState,
  PendingEditProjection,
  ProjectActivityEvent,
  ProjectReadyState,
  ShownText,
} from "./editor-types.ts";
import { createChallengeAdmissionWait, type ChallengeAdmissionTimers, type ChallengeAdmissionWait }
  from "./challenge-admission-wait.ts";
import { AuthorUndoLaterChapterError, AuthorUndoUnavailableError, AuthorUndoUnchangedError,
  createEditorSessionWritingController } from "./editor-session-writing.ts";
import { ParagraphFirstLine } from "./manuscript-editor.tsx";
import type { FirstLineSetting } from "./body-text-section.tsx";
import { withOneRetry } from "./owned-command.ts";
import { fieldsOf, useProjectFields } from "./project-fields.ts";
import {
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
import { type TreeChanges, useTreeChanges } from "./tree-change.ts";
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
import { SkippedCurrentChapterError, UnknownCurrentChapterResultError, setOwnedCurrentChapter }
  from "./set-current-chapter.ts";
import { navigateProposal, navigationRuns, type ProposalDestination, type ProposalFocus, type ProposalNavigation }
  from "./proposal-navigation.ts";
import { ProjectSettingsLink } from "./project-settings.tsx";
import { useSettingsCard, type SettingsControl } from "./settings-card-host.tsx";
import { projectPath, useTabTitle, workspaceTabTitle } from "./project-address.tsx";
import { Menu, placeOf, type MenuOpening } from "./menu.tsx";
import { composerPortOf } from "./composer-port.ts";
import { chooseJump, jumpAfterWait, onAuthorAct } from "./chapter-open-focus.ts";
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
  writingTimers?: ChallengeAdmissionTimers | undefined;
  /** True when the page loaded the settings address: the workspace opens with the settings card. */
  settingsShown?: boolean | undefined;
  /** The timer of the typing pause of the manuscript search. The default is the global timers. */
  searchTimers?: ChallengeAdmissionTimers | undefined;
}


interface ProjectReadyViewProps extends Omit<Stage1ViewProps, "state"> {
  state: ProjectReadyState;
  settingsControl: SettingsControl;
  proposalNavigation: ProposalNavigation;
  proposalFocus: ProposalFocus | undefined;
  proposalNotice: string | undefined;
  proposalLocatorStore: Map<string, ProposalLocator[]>;
  onProposalOpened: (state: ControlledProjectState, focus?: ProposalFocus, notice?: string) => void;
  onReopened: (state: ControlledProjectState) => void;
  onReopenedAnew: (state: ControlledProjectState) => void;
  /** The title and the revision of the Project, with a waiting rename over them. */
  name: ProjectChange;
  /** The default first line of the paragraphs, with a waiting change over it (ADR 0126). */
  paragraphFirstLine: FirstLine;
  /** The events of the Activity of the Project after the position of the tab. */
  onProjectActivity: (events: readonly ProjectActivityEvent[]) => void;
  unsavedNotice: ArrivalNotice;
  /** The caret that the first editor of the workspace starts with. */
  startCaret?: EditorSelection | undefined;
  heldPresses: HeldPresses;
}

/** The commands of the editor part that the contents list and the assistant panel start. */
interface ProjectEditorHandle {
  /** `contents` is true for a selection in the contents: the selected Chapter is on the screen at once (ADR 0105). */
  selectChapter: (chapterId: string, contents?: boolean) => Promise<boolean>;
  /** False while a structure command, such as the delete of a Chapter, refuses a selection in the contents. */
  takesSelection: () => boolean;
  /** Opens a new Chapter, when no other structure command prevents it. */
  openCreatedChapter: (chapterId: string) => void;
  removeChapter: (chapterId: string) => void;
  removeVolume: (volumeId: string) => void;
  navigateProposal: (destination: ProposalDestination) => void;
  openedProposal: (locator: ProposalLocator) => void;
  /** Opens the Chapter of a search match when the editor does not show it, and then selects the match (#2092). */
  showPlace: (place: SearchPlace) => void;
  /** A report of a Proposal of a Run read of the assistant panel, with the Proposal state of its change location. */
  reportedProposal: (locator: ProposalLocator, state: string) => void;
  showRecovery: (sentence: string) => void;
  /** An act of the author ends the sentence of an Author Undo, and an Undo whose command did not go out. */
  endUndo: () => void;
  /** The wait for the answer of an Author Undo that the page already shows. `undefined` with none. */
  undoAnswer: () => Promise<void> | undefined;
  /** Saves the input of the writing controller of this part. False when the part shows 需要处理. */
  saved: () => Promise<boolean>;
}

/** The state of the editor part that the contents list and the assistant panel show. */
interface ProjectEditorStatus {
  selectedChapterId: string;
  canSubmit: boolean;
  /** True when only the automatic save in progress blocks a send. A send then waits for it. */
  waitsForSave: boolean;
  /** The Chapter whose text the editor part shows: the Arriving Chapter only when it has a copy, and its heading. */
  shown: { chapterId: string; title: string };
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
  /** What the editor gives to the ⋯. */
  historyControls: { current: HistoryControls | null };
  /** The work that the page shows and the Server does not have (#2342). It lives longer than each editor part. */
  shownWork: ShownWork;
  /** The undo and redo steps of each Chapter. They live longer than each editor part. */
  histories: ChapterHistories;
  /** Reports a decision call from its start, and gives its end. It lives longer than each editor part (#2425). */
  decisionCall: (proposalId: string) => () => void;
  onDecisionPhase: (end: () => void, phase: PageDecisionCall["phase"]) => void;
  /** The decision calls of the page, also of an earlier editor part. */
  decisionCalls: readonly PageDecisionCall[];
  onStatus: (status: ProjectEditorStatus) => void;
  /** An Author Undo reversed a command of the manuscript tree. */
  onUndoTree: () => Promise<void>;
  copies: ChapterCopies;
  /** The Arrival Input that a switch gives to the next editor part for its hand-over (ADR 0105). */
  handOverStore: { current: ArrivalInput | undefined };
  /** The caret that the next editor part of its Chapter takes: of a focused Arriving Chapter, or of a new Chapter. */
  caretStore: { current: ChapterCaret | undefined };
  /** The waiting selection. It stays through the change of the editor part (ADR 0105). */
  waitingStore: { current: WaitingSelection | undefined };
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

/** A caret for the editor of one Chapter: a selection, or the caret of an accepted removal (ADR 0116). */
type ChapterCaret = { chapterId: string; selection?: EditorSelection; accepted?: BlockCaret };

/**
 * A selection that waits until the switch or the hand-over of Arrival Input ended, with its search match. `leaves` is the
 * Chapter of the page when a new Chapter opens by itself.
 */
/** With `destination`, the selection is a Proposal navigation. */
type WaitingSelection = { chapterId: string; contents: boolean; place?: SearchPlace | undefined; leaves?: string | undefined;
  destination?: ProposalDestination };

const noChanges = () => () => {};

/** Resolves when no IME composition is open in the Arrival Input `typed`, after the capture of its end. */
function compositionEnded(typed: ArrivalInput): Promise<void> {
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

export const INPUT_BOUND_STOP_MESSAGE =
  "等待保存时输入过多，编辑器暂停输入。保存恢复后会自动继续，请不要刷新页面。";

const chapterName = (tree: GetManuscriptTreeResponse | undefined, chapterId: string): string | undefined =>
  tree?.volumes.flatMap((volume) => volume.chapters).find((chapter) => chapter.chapter_id === chapterId)?.title;
const laterChapterMessage = (title: string | undefined) =>
  `无法撤销：最近的修改在${title === undefined ? "其他章节里，请先到那里" : `《${title}》里，请先到那一章`}撤销。`;
/** The sentence above the Chapter title. One of an Undo shows until the next act of the author. */
type ShownSentence = { text: string; ofUndo: boolean };

/**
 * The workspace of one Project. A command opens the Project again and gives a new `state`. The contents list and the
 * assistant panel stay on the screen, and only the editor part starts again with the new Chapter or base (#1876).
 */
function ProjectReadyView({ editorKey, ...props }: ProjectReadyViewProps & { editorKey: string }) {
  const { state, baseUrl, fetchImpl, cryptoImpl, name } = props;
  const projectId = state.project.project.project_id;
  const editor = useRef<ProjectEditorHandle | undefined>(undefined);
  // The ⋯ is not in the editor part, so its open menu stays when that part starts again (#2599).
  const historyControls = useRef<HistoryControls>(null);
  const [requestRecord, setRequestRecord] = useState<ReplacedVersionsSource>();
  // The place in the top row where the tree puts its plus symbol.
  const [plusSlot, setPlusSlot] = useState<HTMLElement | null>(null);
  const [treeOpen, setTreeOpen] = useState<{ open: unknown; first: boolean; index: number } | undefined>(undefined);
  const [status, setStatus] = useState<ProjectEditorStatus>({ selectedChapterId: state.chapter.chapter.chapter_id,
    canSubmit: false, waitsForSave: false,
    shown: { chapterId: state.chapter.chapter.chapter_id, title: state.chapter.chapter.title } });
  // The copies of Chapter text of this Project (ADR 0105). They end when the tab leaves the Project.
  const [copies] = useState(() => createChapterCopies({ scope: state.project.project_scope, baseUrl, fetchImpl,
    timers: props.writingTimers }));
  useEffect(() => () => { copies.close(); }, [copies]);
  const handOverStore = useRef<ArrivalInput | undefined>(undefined);
  const caretStore = useRef<ChapterCaret | undefined>(props.startCaret === undefined ? undefined
    : { chapterId: state.chapter.chapter.chapter_id, selection: props.startCaret });
  const waitingStore = useRef<WaitingSelection | undefined>(undefined);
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
    setStatus((current) => ({ ...current, selectedChapterId: state.chapter.chapter.chapter_id,
      shown: { chapterId: state.chapter.chapter.chapter_id, title: state.chapter.chapter.title } }));
  }
  const [shownWork] = useState(createShownWork);
  const [histories] = useState(() => createChapterHistories(props.heldPresses));
  // The decision calls of the page. A send waits for the ones that run, as for the save (#2425).
  const [decisionCalls, setDecisionCalls] = useState<readonly PageDecisionCall[]>([]);
  const decisionRuns = decisionCalls.some((call) => call.phase !== "ended");
  const onDecisionPhase = useCallback((end: () => void, phase: PageDecisionCall["phase"]) => {
    setDecisionCalls((calls) => calls.map((call) => call.end === end ? { ...call, phase } : call));
  }, []);
  // The page can send no command of the tree on the tree of after a press that waits, so the command ends that press. A
  // row that waited for its turn was there before a press that waits now.
  const commandBegins = useCallback((waited = false) => {
    histories.endRuns();
    if (waited) return;
    editor.current?.endUndo();
    histories.waiting.end();
  }, [histories]);
  const decisionCall = useCallback((proposalId: string) => {
    commandBegins();
    const end = () => { onDecisionPhase(end, "ended"); };
    setDecisionCalls((calls) => [...calls, { proposalId, phase: "waits", end }]);
    return end;
  }, [commandBegins, onDecisionPhase]);
  const changes = useTreeChanges(lastTreeRead, undefined, { shown: shownWork, read: () => { void readTree(); },
    begins: commandBegins, failed: (told) => { histories.waiting.end(told); }, ready: () => editor.current?.undoAnswer(),
    applied: (action, change) => {
      histories.treeChanged(action, change.kind === "create-chapter" ? change.id
        : change.kind === "delete" && change.id === currentChapterId ? true : undefined);
    } });
  const { tree, shown: shownTree } = changes;
  // The names of the Chapters on the page. The tree has a rename at the click, and a read of the Chapter can be from
  // before it. A Chapter keeps the latest name that the tree had for it, because it leaves the tree at the click of its
  // delete.
  const [chapterNames] = useState(() => new Map<string, string>());
  for (const chapter of shownTree?.volumes.flatMap((volume) => volume.chapters) ?? []) {
    chapterNames.set(chapter.chapter_id, chapter.title);
  }
  useTabTitle(workspaceTabTitle(name.title, chapterNames.get(status.shown.chapterId) ?? status.shown.title));
  const currentChapterId = state.project.project.open.kind === "current_chapter"
    ? state.project.project.open.current_chapter_id
    : state.chapter.chapter.chapter_id;
  const search = useManuscriptSearch({ projectId, baseUrl, fetchImpl,
    chapterTitles: new Map(shownTree?.volumes.flatMap((volume) => volume.chapters.map((chapter) =>
      [chapter.chapter_id, chapter.title]))),
    currentChapterId: status.selectedChapterId, onSelectMatch: (place) => editor.current?.showPlace(place),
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
  const readTree = () => showTree(startTreeRead({ baseUrl, projectId, fetchImpl }));
  // Until the new tree arrives, the list shows the last tree. The first tree read of a state can be a read of its open.
  useEffect(() => {
    opens.current.of.set(state, opens.current.count += 1);
    void showTree(state.reads?.takeTree() ?? startTreeRead({ baseUrl, projectId, fetchImpl }), true);
  }, [baseUrl, fetchImpl, projectId, state]);
  // A Chapter that the author creates, moves, renames, or removes changes the Chapter part of the draft labels.
  useEffect(() => {
    if (shownTree !== undefined) relabelDraftReferences(state.project.project_scope, shownTree);
  }, [shownTree, state.project.project_scope]);

  const selectChapter = (chapterId: string) => editor.current?.selectChapter(chapterId) ?? Promise.resolve(false);
  // The state that a click of 导出 shows: the end of each work that the page shows and of each change of the default
  // first line (#2366), then the save of the input of the editor part that is present at that time (#2342). The
  // changes of the default first line are the ones at the click: a change that fails during the wait for a work
  // leaves the list, and its end must still stop the export.
  const shownSaved = async () => {
    const firstLine = name.firstLineSaved();
    return await shownWork.ended() && await firstLine && await (editor.current?.saved() ?? true);
  };
  // A new Chapter opens with the caret at its start (#1991). The tree is read at once, so the new Chapter is in
  // the tree also when it does not open, or when a later click or a failure ends its switch.
  const openCreatedChapter = (chapterId: string) => {
    caretStore.current = { chapterId, selection: CHAPTER_START };
    void readTree();
    editor.current?.openCreatedChapter(chapterId);
  };
  const canChangeCurrentChapter = state.editor.kind === "editor-ready";
  // A source link of the settings card opens its Chapter as a click in the contents does, with the caret at its start.
  // A Chapter that the tree does not have gives the sentence of the address, and a busy contents refuses the open.
  const { sources } = props.settingsControl;
  useEffect(() => {
    const open = (chapterId: string): OpenResult => {
      const known = tree?.volumes.some((volume) => volume.chapters.some((chapter) => chapter.chapter_id === chapterId));
      if (known !== true) return { opened: false, sentence: ADDRESS_CHAPTER_NOT_FOUND_SENTENCE };
      if (editor.current?.takesSelection() !== true) return { opened: false, sentence: CHAPTER_BUSY_SENTENCE };
      if (status.selectedChapterId !== chapterId) {
        const selection = { ...CHAPTER_START };
        chooseJump(selection);
        caretStore.current = { chapterId, selection };
      }
      void editor.current.selectChapter(chapterId, true);
      return { opened: true };
    };
    sources.current.chapter = open;
    return () => { if (sources.current.chapter === open) sources.current.chapter = undefined; };
  });
  const holdAddressConversation = useAddressChapter({ tree, currentChapterId, open: selectChapter,
    canChangeCurrentChapter,
    onNotFound: () => editor.current?.showRecovery(ADDRESS_CHAPTER_NOT_FOUND_SENTENCE) });
  return (
    <WritingWorkspace
      holdAddressConversation={holdAddressConversation}
      onConversationOpener={props.settingsControl.takeConversationOpener}
      onNavigateProposal={(destination) => editor.current?.navigateProposal(destination)}
      onOpenedProposal={(locator, state) => editor.current?.reportedProposal(locator, state)}
      onRequestRecord={setRequestRecord}
      assistant={{
        scope: state.project.project_scope,
        chapterId: currentChapterId, tree: shownTree,
        // A message that starts a Run waits for a command of the settings card as for the automatic save, so that the
        // AgentRun gets the saved instruction and Memory. A failure of one of them ends the wait at once, also while
        // the other one runs, and the message goes back to the input. A decision call waits in the same way.
        canSubmit: status.canSubmit && props.settingsControl.commands === "idle" && !decisionRuns,
        waitsForSave: props.settingsControl.commands !== "failed" && (status.waitsForSave
          || (status.canSubmit && (props.settingsControl.commands === "waiting" || decisionRuns))),
        baseUrl, fetchImpl, cryptoImpl, reads: state.reads, openMemoryEntry: props.settingsControl.openEntry,
      }}
      tree={(
        <>
          <TreeTop plusSlot={setPlusSlot}
            title={<ProjectTitle change={name} projectId={projectId} baseUrl={baseUrl} fetchImpl={fetchImpl}
              leave={props.settingsControl.leave} />}
            search={search} />
          {search.matches}
          {shownTree === undefined ? null : (
            <ManuscriptTree
              plusSlot={plusSlot}
              hidden={search.showsMatches}
              projectId={projectId}
              tree={shownTree}
              changes={changes}
              baseUrl={baseUrl}
              fetchImpl={fetchImpl}
              cryptoImpl={cryptoImpl}
              selectedChapterId={status.selectedChapterId}
              onSelectChapter={(chapterId) => { void editor.current?.selectChapter(chapterId, true); }}
              onChapterPointer={canChangeCurrentChapter ? copies.pointer : undefined}
              onChapterCreated={openCreatedChapter}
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
              newRows={changes.newRows}
              onCreated={changes.onCreated}
              currentChapterId={currentChapterId}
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
        <ManuscriptMore controls={historyControls} />
        <ProjectEditorView key={editorKey} {...props} tree={tree} shownTree={shownTree} chapterNames={chapterNames} treeChanges={changes}
          treeOpen={treeOpen}
          historyControls={historyControls}
          handle={editor}
          shownWork={shownWork}
          histories={histories}
          decisionCall={decisionCall}
          onDecisionPhase={onDecisionPhase}
          decisionCalls={decisionCalls}
          copies={copies}
          handOverStore={handOverStore}
          caretStore={caretStore}
          waitingStore={waitingStore}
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

/** The editor part of the workspace. It starts again with each new Chapter or base of the Editor Session. */
function ProjectEditorView({
  state, baseUrl, fetchImpl, cryptoImpl, onReopened, onReopenedAnew, proposalNavigation, proposalFocus, proposalNotice, onProposalOpened,
  proposalLocatorStore, writingTimers, tree, shownTree, chapterNames, treeChanges, treeOpen, handle, historyControls, shownWork, histories, decisionCall,
  onDecisionPhase, decisionCalls, onStatus, onUndoTree,
  copies,
  unsavedNotice, paragraphFirstLine, onProjectActivity,
  handOverStore, caretStore, waitingStore, placeStore, sentenceStore, decisionSentenceStore, activityStore,
  requestRecord,
}: ProjectEditorViewProps) {
  const selectedChapterIdRef = useRef(state.chapter.chapter.chapter_id);
  const switchGenerationRef = useRef(0);
  const structureInFlightRef = useRef(false);
  // Set while the page opens the Chapter that an Author Undo gave: from the answer to the end of the reopen. With
  // `resumes`, the answer stopped the input of the editor, and an editor part that stays takes input again.
  const undoOpensRef = useRef<{ resumes: boolean } | undefined>(undefined);
  useEffect(() => () => { undoOpensRef.current = undefined; }, []);
  const currentChapterId = state.project.project.open.kind === "current_chapter"
    ? state.project.project.open.current_chapter_id
    : state.chapter.chapter.chapter_id;
  const [pending, setPending] = useState<PendingEditProjection | null>(
    state.editor.kind === "editor-ready" ? state.editor.openedProjection : null,
  );
  const [writingSaveState, setSaveState] = useState<
    PendingEditProjection["save_state"] | "pending"
  >(
    state.editor.kind === "editor-ready" ? state.editor.openedProjection.save_state : "needs_attention",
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
  // The end of the command of a Proposal navigation in flight, and the count of these commands. A command of a contents
  // selection waits for that end, and it does not go out after a later navigation command.
  const navigationEndRef = useRef<Promise<void> | undefined>(undefined);
  const navigationEndedRef = useRef<() => void>(() => {});
  const navigationCommandsRef = useRef(0);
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
    setShownSentence(text === undefined ? undefined : { text, ofUndo: false });
  const showUndoSentence = (text: string) => setShownSentence({ text, ofUndo: true });
  // An act of the author ends it: an Undo, input, another Chapter, a command of the tree, or a decision.
  const endUndoSentence = () => setShownSentence((current) => current?.ofUndo === true ? undefined : current);
  // The end of a step of the page takes each other sentence away.
  const keepUndoSentence = () => setShownSentence((current) => current?.ofUndo === true ? current : undefined);
  useLayoutEffect(() => { sentenceStore.current = shownSentence?.ofUndo === true ? shownSentence : undefined; });
  // The Chapter whose switch waits for the Retry-After of a Command Challenge rate limit (#1679).
  const [switchWaiting, setSwitchWaiting] = useState<string>();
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
    return given;
  });
  // The caret of an accepted removal goes to one editor only: the first editor of its Chapter takes it and clears it.
  const [acceptedCaret] = useState(() => ({ current: caret?.accepted }));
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
  // The wait of the current switch, from the click to its end. Closing the view ends it.
  const switchWaitRef = useRef<{ wait: ChallengeAdmissionWait; waiting: boolean } | undefined>(undefined);
  useEffect(() => () => { switchWaitRef.current?.wait.cancel(); }, []);
  // The selection whose quiet step runs, so none of its commands went out.
  const startsRef = useRef<WaitingSelection | undefined>(undefined);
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
  const onEditorFailureRef = useRef<(error: unknown) => void>(() => {});
  const onEarlierBaseRef = useRef<() => void>(() => {});
  const editorState = state.editor;
  // One writing controller owns the Pending Edit Projection of this Editor Session (ADR 0046).
  const writing = useMemo(() => editorState.kind === "editor-ready"
    ? createEditorSessionWritingController({ workspace: editorState, baseUrl, fetchImpl, cryptoImpl, ...writingTimers,
      onFailure: (error) => { onEditorFailureRef.current(error); },
      onEarlierBase: () => { onEarlierBaseRef.current(); }, onUndoLeaves: () => {
        // No key and no selection reaches this editor from the answer to the end of the reopen.
        undoOpensRef.current = { resumes: !readOnlyRef.current };
        // The Undo took this Chapter away, so a selection that did not start waits for the open of the next one.
        if (startsRef.current !== undefined) {
          waitingStore.current = { ...startsRef.current, chapterId: newestRef.current ?? startsRef.current.chapterId };
        }
        startsRef.current = undefined;
        flushSync(() => { setReadOnly(true); });
      }, shownWork, history: histories.of(editorState.session.base_snapshot.chapter_id) })
    : undefined, [editorState, baseUrl, fetchImpl, cryptoImpl, writingTimers, shownWork, histories]);
  useEffect(() => () => { writing?.close(); }, [writing]);
  // A decision can start in an earlier editor part. While it waits for its answer, this part refuses a switch too.
  const decisionWaits = decisionCalls.some((call) => call.phase === "waits");
  useLayoutEffect(() => decisionWaits ? writing?.startDecision() : undefined, [writing, decisionWaits]);
  // Also for an end between the read of the Journal by the open and the start of this part.
  const decisionEnds = decisionCalls.filter((call) => call.phase === "ended").length;
  useLayoutEffect(() => { if (decisionEnds > 0) writing?.decisionEnded(); }, [writing, decisionEnds]);
  const handsOverRef = useRef(false);
  // Ends the hand-over: each held edit goes to the normal capture entry in its order, or the notice shows the input.
  const endHandOver = (typed: ArrivalInput, capture: boolean) => {
    handOverRef.current = undefined;
    typed.stop();
    if (capture && writing !== undefined && !readOnlyRef.current && !navigationCommandRef.current) {
      handsOverRef.current = true;
      for (const item of typed.held()) writing.capture(item.edit, item.origin, item.blocks, item.mark);
      handsOverRef.current = false;
      typed.end("saved");
    } else {
      showUnsaved(typed);
    }
  };
  // The answer of the read of the open suggestions of this editor decides the hand-over, after an open IME
  // composition ended. A complete list with no Proposal gives the input to the writing controller. A Proposal, an
  // incomplete list, a failed read, a Local Edit Journal that stops input, an editor that accepts no input, or a refusal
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
    // A change of only the Undo state or the candidates does not touch the save state or the failure (ADR 0123).
    let shown: { projection: PendingEditProjection; local: boolean } | undefined;
    // A held press can start its Undo in an effect of the editor, before this one.
    let undoing = writing?.snapshot().undoing === true;
    if (undoing) endUndoSentence();
    let stops = false;
    const take = (paint: (show: () => void) => void) => {
      if (writing === undefined) return;
      if (selectedChapterIdRef.current !== currentChapterId) return;
      const now = writing.snapshot();
      // Each input gives a new projection, and the end of the Undo gives none. The hand-over is no new act of the author.
      if (now.local && now.projection !== shown?.projection && !handsOverRef.current || now.undoing && !undoing) {
        endUndoSentence();
      }
      undoing = now.undoing;
      // A refusal of a click during the stop of the input bound does not show after it.
      if (stops && !now.inputStopped) setSwitchRecovery(undefined);
      stops = now.inputStopped;
      if (now.projection === shown?.projection && now.local === shown.local) return;
      shown = now;
      const { projection, local } = now;
      // Paint unjournaled input before the next poll so saved waiters do not treat it as settled.
      const show = () => {
        setPending(projection);
        setSaveState(projection.save_state);
      };
      if (local) paint(show);
      else show();
      if (projection.save_state !== "needs_attention") setEditorFailure(undefined);
    };
    // The new editor can already show an Author Undo of a press that waited for it.
    if (writing?.snapshot().local === true) take((show) => { show(); });
    return writing?.subscribe(() => { take(flushSync); });
  }, [writing, currentChapterId]);

  // A reopen after a settled command of this page reads the Project, the list of Projects, the Chapter `chapterId` (by
  // default the Current Chapter of the page), and the Editor Session at the same time. It does not read the protocol
  // profile again.
  const opened = { profile: state.profile, project: state.project, editor: state.editor };
  const reopen = (chapterId?: string) => reopenControlledProject({ baseUrl, fetchImpl, cryptoImpl, opened, chapterId });

  // The tab found a later Revision: it opens again on it with its text, and shows no sentence (ADR 0107).
  // One catch-up runs for each editor part. It waits for an open IME composition, ends input, and makes the editor
  // read-only. It lets the captured input enter the Journal and the submission in flight settle, and closes the
  // controller before the reopen. An Author Undo that is not sent ends first, and the next editor part does its press. The
  // reopen uses `chapter`, or else the read of a front check in flight. When the reopen keeps the Chapter and opens
  // nothing, or no place takes its input, the editor stays read-only with its text, and the next return to the front reads the Chapter and opens
  // again (`keptRef`).
  const catchingUpRef = useRef(false);
  const [catchingUp, setCatchingUp] = useState(false);
  const frontReadRef = useRef<Promise<GetChapterResponse | undefined>>(undefined);
  const keptRef = useRef<ShownText>(undefined);
  const shownPlacedRef = useRef(false);
  const reopenWith = async (shown: ShownText, read: GetChapterResponse | undefined,
    keepChapter?: true) => {
    const next = await reopenControlledProject({ baseUrl, fetchImpl, cryptoImpl, opened, shown, chapter: read,
      keepChapter });
    // An open that did not take the text of the page leaves the input that is in no Journal to the recovery list. When
    // the list does not take it either, the page is its only place, so the page stays.
    const placed = shownPlacedRef.current || next.kind === "chapter-kept" || writing === undefined || await writing.placeInput();
    if (next.kind === "chapter-kept" || !placed) {
      keptRef.current = shown;
      if (!placed) setSaveState("needs_attention");
      histories.waiting.end(placed ? undefined : "told");
    } else {
      // The new editor of the same Chapter selects a place that this editor did not select, on the later Revision.
      const unselected = unselectedPlaceRef.current;
      if (next.kind === "project-ready" && unselected?.chapterId === next.chapter.chapter.chapter_id) {
        placeStore.current = unselected;
      }
      // The input of this editor part ended, so a new one starts, also when the base did not move (#2562).
      onReopenedAnew(next);
    }
  };
  const catchUp = (chapter?: GetChapterResponse, keepChapter?: true) => {
    if (catchingUpRef.current || writing === undefined) return;
    catchingUpRef.current = true;
    const front = frontReadRef.current;
    void (async () => {
      await writing.whenComposed();
      writing.endInput();
      // The editor is read-only at once, so no input comes after the end of input.
      flushSync(() => { setCatchingUp(true); });
      writing.abandonUndo("command");
      await writing.whenIdle();
      const read = chapter ?? await front;
      const shown = { blocks: writing.snapshot().projection.blocks, candidates: writing.candidatesInMemory(),
        onPlaced: () => { shownPlacedRef.current = true; } };
      writing.close();
      await reopenWith(shown, read, keepChapter);
    })();
  };
  /** Whether each decision of a page that opened for one is settled: then the page opens again (#2562). */
  const decisionSettled = async () => state.atDecision === true && state.editor.kind === "editor-ready"
    && !await hasStoredDecision(state.editor);
  // During a structural command, the catch-up waits for the end of the command, also when its quiet step refuses with
  // `earlier_base`. With `replaced`, another editor part or a hand-over goes on after the command.
  const catchUpWaitsRef = useRef(false);
  onEarlierBaseRef.current = () => {
    if (structureInFlightRef.current) catchUpWaitsRef.current = true;
    else catchUp();
  };
  const endStructure = (replaced = false) => {
    structureInFlightRef.current = false;
    if (catchUpWaitsRef.current && !replaced) catchUp();
    catchUpWaitsRef.current = false;
    histories.waiting.wake();
  };
  const checkFrontRef = useRef<() => void>(() => {});
  // When the tab comes to the front, it waits for the end of an open IME composition, saves its input, and reads the
  // Chapter one time. At a later Revision, the reopen uses that read. A save that finds a later Revision during the
  // check also uses it.
  useEffect(() => {
    if (writing === undefined) return undefined;
    let open = true;
    const front = () => {
      if (document.visibilityState === "visible") writing.listAgain();
      const kept = keptRef.current;
      if (document.visibilityState === "visible" && kept !== undefined) {
        keptRef.current = undefined;
        void readCurrentChapter({ baseUrl, fetchImpl } as StoryOSQueryOptions, state.project.project.project_id,
          currentChapterId, state.project.project_scope.owner_user_id).catch((error: unknown) => {
          // A deleted Chapter gives the same refusal at each read, so the Project tells what opens.
          if (!endRepeats(error)) throw error;
          return undefined;
        }).then((read) => open ? reopenWith(kept, read) : undefined, () => { keptRef.current = kept; });
        return;
      }
      if (document.visibilityState !== "visible" || structureInFlightRef.current || handOverRef.current !== undefined
        || selectedChapterIdRef.current !== currentChapterId || frontReadRef.current !== undefined
        || catchingUpRef.current) return;
      // Input during the quiet step refuses it, so the check waits for the end of that input and its save, and runs
      // again, with no limit: each wait is for the editor, not a timer. An editor that stopped, needs the author, or
      // closed gives another refusal, and that ends the check (#2591). A tab that went to the background ends the
      // check, and its next return to the front starts a new one. A Revision that the tab installed during the read is
      // not earlier than the read, so that read starts no catch-up.
      const check = async () => {
        for (;;) {
          await writing.whenComposed();
          // The end of a wait for the Server is not the end of an input, so the check does not wait for it or shorten it.
          if (document.visibilityState !== "visible" || writing.waitsForAnswer()) return undefined;
          let installed: string | undefined;
          const quiet = await writing.runAfterQuiesce("settled", () => {
            installed = writing.snapshot().projection.authoritative_revision_id;
            return readCurrentChapter({ baseUrl, fetchImpl } as StoryOSQueryOptions, state.project.project.project_id,
              currentChapterId, state.project.project_scope.owner_user_id);
          });
          if (quiet.kind === "ran") {
            const editor = writing.snapshot().projection.authoritative_revision_id;
            return editor !== installed || quiet.result.chapter.current_revision.revision_id === editor
              ? undefined : quiet.result;
          }
          if (quiet.reason !== "incomplete_semantic_intent" || catchingUpRef.current) return undefined;
          await writing.whenIdle();
        }
      };
      const read = check().catch(() => undefined);
      frontReadRef.current = read;
      void read.then((chapter) => {
        frontReadRef.current = undefined;
        if (chapter !== undefined && open && !structureInFlightRef.current) catchUp(chapter);
      });
    };
    checkFrontRef.current = front;
    document.addEventListener("visibilitychange", front);
    return () => {
      open = false;
      document.removeEventListener("visibilitychange", front);
    };
  }, [writing]);

  // A read-only editor has no writing controller and no input to wait for.
  const runWhenQuiet = <Result,>(condition: "journaled" | "settled",
    command: (projection: PendingEditProjection | null) => Promise<Result>) => writing === undefined
    ? command(null).then((result) => ({ kind: "ran" as const, result }))
    : writing.runAfterQuiesce(condition, command);

  // Without a ready editor, a selected Chapter opens read-only.
  const browseChapter = (chapterId: string) => {
    const generation = switchGenerationRef.current + 1;
    switchGenerationRef.current = generation;
    void (async () => {
      const quiet = await runWhenQuiet("journaled", async () => undefined);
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
      setSaveState(surface.save_state);
      setReadOnly(!surface.editable);
    })();
  };

  // The author edits the selected Chapter, so the selection sets the Current Chapter (ADR 0026). The result is true
  // when the command changed the Current Chapter and the workspace opens again at the Chapter. `place` is the match of
  // a search result: the editor of its Chapter selects it.
  // True while a switch with no Arriving Chapter waits for its quiet step, for example for the result of an Author Undo.
  const switchStarts = () => switchWaitRef.current !== undefined && startsRef.current !== undefined
    && newestRef.current === undefined;
  // True while a structure command or a switch works that a later selection cannot replace.
  const structureWorks = () => structureInFlightRef.current && switchWaitRef.current?.waiting !== true && !switchStarts();
  const cancelSwitch = () => {
    switchWaitRef.current?.wait.cancel();
    switchWaitRef.current = undefined;
    startsRef.current = undefined;
    setSwitchWaiting(undefined);
    endArrival();
    endStructure();
  };
  // A selection in the contents during that time replaces only the Arriving Chapter of a switch.
  const takesSelection = () => !structureWorks() || newestRef.current !== undefined;
  // With `leaves`, the page itself goes from that Chapter to the new one, so the presses of ⌘Z go with it.
  const madeRef = useRef<{ from: string; to: string }>(undefined);
  const selectChapter = (chapterId: string, contents = false, place?: SearchPlace, leaves?: string): Promise<boolean> => {
    madeRef.current = leaves === undefined ? undefined : { from: leaves, to: chapterId };
    // Each selection is a later choice of the author than an earlier search result.
    placeChapterRef.current = place?.chapterId;
    placeRef.current = place;
    setPlace(place);
    // A selection waits until the reopen after an Author Undo ended.
    if (undoOpensRef.current !== undefined) return waitFor({ chapterId, contents, place, leaves }, undefined);
    // The latest click of the author wins: with no Arrival Input, a click ends the wait of an earlier switch (#1679).
    const earlier = switchWaitRef.current;
    if (structureWorks()) {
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
      // A deletion runs, and it can wait for the result of an Author Undo.
      if (switchWaitRef.current === undefined) setSwitchRecovery(CHAPTER_BUSY_SENTENCE);
      return Promise.resolve(false);
    }
    // Arrival Input from before the wait for a rate limit stays until the switch ends (ADR 0105).
    if (earlier?.waiting === true && arrivalInputExists()) {
      return waitFor({ chapterId, contents, place, leaves }, newestRef.current);
    }
    if (earlier !== undefined) cancelSwitch();
    // A selection waits until the hand-over ended (ADR 0105).
    if (handOverRef.current !== undefined) {
      return waitFor({ chapterId, contents, place, leaves }, selectedChapterIdRef.current);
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
    // The selection is the latest choice of the author, so an earlier Proposal navigation opens no Chapter after it.
    proposalNavigation.sequence += 1;
    if (state.editor.kind !== "editor-ready" || writing === undefined) {
      browseChapter(chapterId);
      return Promise.resolve(false);
    }
    structureInFlightRef.current = true;
    const editorSessionId = state.editor.session.editor_session.editor_session_id;
    const generation = switchGenerationRef.current + 1;
    switchGenerationRef.current = generation;
    const active = { wait: createChallengeAdmissionWait(writingTimers), waiting: false };
    switchWaitRef.current = active;
    // The arrival ends the earlier editor. During an IME composition the quiet step refuses, and an Author Undo ends
    // with its editor, so then the earlier editor stays as today.
    const arrives = contents && !writing.hasIncompleteInput()
      && (writing.snapshot().undone !== undefined || !writing.undoInProgress());
    newestRef.current = arrives ? chapterId : undefined;
    if (arrives) setArrival(chapterId);
    if (leaves === undefined) endUndoSentence();
    const selection: WaitingSelection = { chapterId, contents, place, leaves };
    // The Chapter that the switch goes to: the newest selection.
    const goal = () => newestRef.current ?? placeChapterRef.current ?? chapterId;
    return (async () => {
      let reopened = false;
      let cancelled = false;
      // True when the switch gave a state to the workspace or a hand-over to this editor part. Then the next editor part
      // or the end of the hand-over runs the waiting selection. A Project with no Current Chapter has no contents of
      // Chapters to select, so the waiting selection ends with the workspace.
      let handedOff = false;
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
        const quiet = await active.wait.retry(() => {
          active.waiting = false;
          startsRef.current = selection;
          setSwitchWaiting(undefined);
          return writing.runAfterQuiesce("settled", async (settled) => {
            if (startsRef.current === selection) startsRef.current = undefined;
            if (generation !== switchGenerationRef.current || switchWaitRef.current !== active
              || undoOpensRef.current !== undefined) return;
            // An Author Undo that waits after a rate limit is not sent. The editor part of after the switch does its press.
            writing.abandonUndo("command");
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
                  handedOff = true;
                  onReopened(next);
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
                  if (arrives && copies.get(chapter)?.noOpenSuggestion !== true) void copies.readSuggestions(chapter);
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
                    setSwitchRecovery(chapterSwitchRecoveryMessage(opened.kind));
                    return;
                  }
                  target = opened.chapter;
                  targets.set(chapter, target);
                }
                // After the wait for a navigation command, or a result that is not known, the step starts again.
                if (await waitForNavigation() || resultUnknownRef.current) {
                  if (generation !== switchGenerationRef.current) return;
                  continue;
                }
                const navigations = navigationCommandsRef.current;
                // A Command Challenge rate limit propagates to the wait. A newer selection after the Command Challenge
                // replaces the command before it goes out.
                const switched = await setOwnedCurrentChapter({
                  baseUrl,
                  fetchImpl,
                  cryptoImpl,
                  projectId: state.project.project.project_id,
                  chapterId: chapter,
                  expectedCurrentChapterId: serverChapterRef.current,
                  expectedTargetRevisionId: target.chapter.current_revision.revision_id,
                  editorSessionId,
                  // A command of a Proposal navigation during the Command Challenge also replaces the command.
                  proceed: () => chapter === goal() && navigationCommandsRef.current === navigations,
                }).catch((error: unknown) => {
                  if (error instanceof SkippedCurrentChapterError) return undefined;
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
              // No editor mounts for a Chapter that a later selection replaced.
              if (chapter !== goal()) continue;
              // The failure screen has no way back to the workspace, so a waiting selection runs from this editor part.
              if (next.kind === "project-blocked" && waitingStore.current !== undefined) {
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
                // has no unsettled input: the quiet step settled the Local Edit Journal of the Editor Session.
                if (typed.hasInput() && next.editor.openedProjection.authoritative_revision_id === typed.revisionId) {
                  inputRef.current = undefined;
                  handOverStore.current = typed;
                } else if (!typed.hasInput() && typed.focused() && next.chapter.chapter.chapter_id === typed.chapterId) {
                  // The editor of the Chapter keeps the focus and the caret of a click in the Arriving Chapter (#1934).
                  const selection = typed.selection();
                  caretStore.current = selection === undefined ? undefined : { chapterId: typed.chapterId, selection };
                }
              }
              const clicked = placeRef.current;
              if (clicked !== undefined && next.kind === "project-ready"
                && next.chapter.chapter.chapter_id === clicked.chapterId) placeStore.current = clicked;
              handedOff = true;
              const made = madeRef.current;
              if (made?.to === chapter) histories.waiting.goTo(made.from, made.to);
              // The editor changes in the task of the check, so no key goes to the Arriving Chapter after it (#1960).
              flushSync(() => { onReopened(next); });
              return;
            }
          });
        }, () => {
          active.waiting = true;
          setSwitchWaiting(chapterId);
        });
        if (quiet === undefined) {
          cancelled = true;
        } else if (quiet.kind === "refused" && quiet.reason === "earlier_base"
          && generation === switchGenerationRef.current) {
          // A save found a later Revision. The tab catches up, and the next editor part runs the selection again.
          waitingStore.current = { chapterId: goal(), contents,
            leaves: madeRef.current?.to === goal() ? madeRef.current.from : undefined,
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
        // A cancelled wait belongs to an earlier click or to a view that closed.
        cancelled ||= switchWaitRef.current !== active;
        if (startsRef.current === selection) startsRef.current = undefined;
        if (!cancelled) endStructure(handedOff);
        // A switch that reached the editor starts this part again. Each other end shows the earlier Chapter again.
        if (!cancelled && generation === switchGenerationRef.current) {
          endArrival();
          newestRef.current = undefined;
          // The Server gave the Editor Session a new base, so this editor accepts no input until a reopen.
          if (movedRef.current) setReadOnly(true);
        }
        if (switchWaitRef.current === active) switchWaitRef.current = undefined;
        if (!cancelled && generation === switchGenerationRef.current && !handedOff) runWaiting();
      }
      return reopened;
    })();
  };

  // A new Chapter has no copy, so its own selection has no Arriving Chapter. During a switch in the contents with no
  // Arrival Input, the new Chapter is the newest selection of that switch, as a later click is (ADR 0105).
  // During a deletion, a switch with Arrival Input, or a switch that keeps the earlier editor, the new Chapter does not
  // open: the tree shows it, and one click opens it (a known limit of #1991).
  const openCreatedChapter = (chapterId: string) => {
    if (structureInFlightRef.current && switchWaitRef.current?.waiting !== true) {
      if (newestRef.current === undefined || arrivalInputExists()) return;
      waitingStore.current = undefined;
      madeRef.current = { from: newestRef.current, to: chapterId };
      newestRef.current = chapterId;
      proposalNavigation.sequence += 1;
      setArrival(chapterId);
      return;
    }
    void selectChapter(chapterId, false, undefined, selectedChapterIdRef.current);
  };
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
    if (waiting?.destination !== undefined) own.navigateProposal(waiting.destination);
    else if (waiting !== undefined) void selectChapter(waiting.chapterId, waiting.contents, waiting.place, waiting.leaves);
  };
  // A switch that gave no Arrival Input to this editor part ended, so the waiting selection runs.
  useEffect(() => { if (handOverRef.current === undefined) runWaiting(); }, []);

  // The row leaves the tree at the click (ADR 0123).
  const removeFromTree = (noun: "章节" | "卷", item: { item: "chapter" | "volume"; id: string },
    remove: (expectedTreeRevision: string) => Promise<{ effect: { kind: string }; receipt: { author_action_sequence: string | null } }>) => {
    if (tree === undefined) return;
    if (structureInFlightRef.current) {
      setSwitchRecovery(`无法删除${noun}：请等当前的章节操作完成。`);
      return;
    }
    if (handOverComposing()) {
      setSwitchRecovery(`无法删除${noun}：请先完成当前输入。`);
      return;
    }
    const change = treeChanges.begin({ kind: "delete", ...item });
    if (change === undefined) return;
    let applied = false;
    let reopened = false;
    let replaced = false;
    let told: "told" | undefined;
    const fails = (sentence: string) => {
      told = "told";
      setSwitchRecovery(sentence);
    };
    structureInFlightRef.current = true;
    refuseHandOver();
    const generation = switchGenerationRef.current + 1;
    switchGenerationRef.current = generation;
    void (async () => {
      try {
        const quiet = await runWhenQuiet("settled", async () => {
          if (generation !== switchGenerationRef.current) return;
          // A rate limit put an Undo from before the command back to "not sent".
          if (writing?.abandonUndo("command") === true) histories.waiting.endNext();
          const latestTree = await getManuscriptTree({
            baseUrl,
            projectId: state.project.project.project_id,
            fetchImpl,
          });
          if (generation !== switchGenerationRef.current) return;
          const removed = await remove(latestTree.tree_revision);
          applied = removed.effect.kind === "authoritative_applied" || removed.effect.kind === "no_effect";
          if (applied) change.applied(undefined, removed.receipt.author_action_sequence);
          if (generation !== switchGenerationRef.current) return;
          if (!applied) {
            fails(`无法删除${noun}。`);
            return;
          }
          // A deletion moves only the bases on its Chapter, so the editor part can stay and keep an earlier sentence.
          keepUndoSentence();
          // The text of the deleted Chapter of this editor goes to the list with the input of the time of the command.
          if (writing !== undefined && (item.id === currentChapterId || latestTree.volumes.some((volume) =>
            volume.volume_id === item.id && volume.chapters.some((chapter) => chapter.chapter_id === currentChapterId)))) {
            catchUpWaitsRef.current = true;
          }
          if (catchUpWaitsRef.current) {
            reopened = true;
            return;
          }
          const next = await reopen();
          if (generation !== switchGenerationRef.current) return;
          reopened = true;
          replaced = true;
          onReopened(next);
        });
        // A save found a later Revision: the tab catches up, and the author deletes again on the later Revision.
        if (quiet.kind === "refused" && quiet.reason === "earlier_base") {
          catchUp();
        } else if (quiet.kind === "refused" && generation === switchGenerationRef.current) {
          fails(quiet.reason === "incomplete_semantic_intent" ? `无法删除${noun}：请先完成当前输入。`
            : quiet.reason === "decision_runs" ? `无法删除${noun}：${DECISION_RUNS_SENTENCE}`
            : quiet.reason === "journal_unavailable" ? `无法删除${noun}：本地编辑需要恢复。` : `无法删除${noun}。`);
        }
      } catch (error: unknown) {
        fails(
          historicalAcknowledgementUnavailable(error)
            ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE
            : `无法删除${noun}。`,
        );
      } finally {
        endStructure(replaced);
        // The tree read of the open ends an applied delete.
        if (!reopened) change.end(told);
      }
    })();
  };

  const removeChapter = (chapterId: string) => removeFromTree("章节", { item: "chapter", id: chapterId },
    (expectedTreeRevision) => deleteOwnedChapter({
    baseUrl, fetchImpl, cryptoImpl, projectId: state.project.project.project_id, chapterId, expectedTreeRevision,
  }));

  const removeVolume = (volumeId: string) => removeFromTree("卷", { item: "volume", id: volumeId },
    (expectedTreeRevision) => deleteOwnedVolume({
    baseUrl, fetchImpl, cryptoImpl, projectId: state.project.project.project_id, volumeId, expectedTreeRevision,
  }));

  /** A command of the page runs that is no opening of a Chapter. */
  const treeOrDecisionRuns = () => decisionCalls.some((call) => call.phase !== "ended") || treeChanges.waits()
    || treeChanges.newRows.length > 0;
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
      const title = chapterName(shownTree, error.chapterId);
      // A press says that its change is in its Chapter only when the page has one there.
      const { edits } = histories.of(error.chapterId);
      const known = !error.held || title !== undefined && (edits.next("undo") !== undefined
        || edits.act() !== undefined && !edits.nextIsOfTree());
      showUndoSentence(known ? laterChapterMessage(title) : AUTHOR_UNDO_UNCHANGED_MESSAGE);
      return;
    }
    if (error instanceof AuthorUndoUnchangedError) {
      if (saveStateRef.current === "needs_attention") return;
      showUndoSentence(AUTHOR_UNDO_UNCHANGED_MESSAGE);
      if (error.earlierBase) checkFrontRef.current();
      return;
    }
    setReadOnly(true);
    setSaveState("needs_attention");
    setEditorFailure(error instanceof Error ? error.message : "Manuscript editor failed");
  };
  onEditorFailureRef.current = onEditorFailure;
  const stopShowsRef = useRef((): boolean => false);
  useLayoutEffect(() => {
    // A stopped editor has no later try, and it shows its own reason.
    const tell = () => { if (!stopShowsRef.current()) showUndoSentence(AUTHOR_UNDO_UNCHANGED_MESSAGE); };
    histories.waiting.tell = tell;
    return () => { if (histories.waiting.tell === tell) histories.waiting.tell = undefined; };
  }, [histories]);
  // The sentence of a refused large edit shows until the next edit that the editor takes.
  const onEditLimit = (limit: EditLimit | undefined) => setShownSentence((current) => limit !== undefined
    ? { text: EDIT_LIMIT_MESSAGES[limit], ofUndo: false }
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
    if (!structureInFlightRef.current) switchGenerationRef.current += 1;
    void selectChapter(clicked.chapterId, false, clicked);
  };
  const own: ProjectEditorHandle = {
    selectChapter, takesSelection, showPlace,
    openCreatedChapter, removeChapter, removeVolume, openedProposal, reportedProposal,
    showRecovery: setSwitchRecovery,
    endUndo: () => {
      endUndoSentence();
      writing?.abandonUndo("command");
    },
    undoAnswer: () => writing?.undoAnswer(),
    saved: async () => {
      if (writing === undefined) return true;
      await writing.whenComposed();
      return await writing.flush() && saveStateRef.current !== "needs_attention";
    },
    navigateProposal: (destination) => {
      endUndoSentence();
      if (destination.focus !== undefined) chooseJump(destination.focus);
      if (handOverComposing()) {
        setSwitchRecovery("请先完成当前输入。");
        return;
      }
      refuseHandOver();
      const selection: WaitingSelection = { chapterId: destination.chapterId, contents: false, destination };
      if (undoOpensRef.current !== undefined) {
        void waitFor(selection, undefined);
        return;
      }
      // The navigation is a later choice than a switch that did not start.
      if (switchStarts()) cancelSwitch();
      startsRef.current = selection;
      navigateProposal({ state, destination,
        navigation: proposalNavigation, writing, baseUrl, fetchImpl, cryptoImpl,
        goesOn: () => {
          if (startsRef.current === selection) startsRef.current = undefined;
          return undoOpensRef.current === undefined;
        },
        onCommandSent: () => {
          navigationCommandsRef.current += 1;
          navigationEndRef.current = new Promise((resolve) => { navigationEndedRef.current = resolve; });
          setNavigationCommand(true);
        },
        // After an effect, the Editor Session has a new base, so this editor accepts no input until a reopen, and the
        // next selection expects the new Current Chapter.
        onCommandEnded: (end) => {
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
          keepUndoSentence(); onProposalOpened(next, focus, notice);
        },
        // It makes a new object also for an equal sentence, and a press that waits goes on at this draw.
        onFailure: setSwitchRecovery, onLocator: openedProposal,
      });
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
    input = createArrivalInput(arrival, arriving, input?.chapterId === arrival && input.focused() ? input.selection()
      : undefined, shownWork);
  }
  inputRef.current = input;
  useSyncExternalStore(input?.subscribe ?? noChanges, () => input?.version());
  // The Arriving Chapter accepts input only when its copy has the fact "no open suggestion", no wait for a Challenge
  // rate limit is active, and no notice is open (ADR 0105).
  const accepting = input !== undefined && arriving?.noOpenSuggestion === true && switchWaiting === undefined
    && unsavedNotice.current === undefined && !input.stopped() && !resultUnknown;
  // While Arrival Input exists, the state line shows the saving state, and the tab asks before it unloads.
  const hasArrivalInput = input?.hasInput() === true || handOver !== undefined;
  const shownSaveState = hasArrivalInput ? "saving" : saveState;
  // Each applied save moves the authoritative revision of the Editor Session.
  const authoritativeRevision = pending?.authoritative_revision_id ?? selectedChapter.chapter.current_revision.revision_id;
  const settlements = useSyncExternalStore(writing?.subscribe ?? noChanges, () => writing?.snapshot().settlements ?? 0);
  // The sentence of an Author Undo shows from its start to its end (ADR 0123).
  // The stop of the input bound is only this value, so its end changes no other stop of the editor.
  const inputStopped = useSyncExternalStore(writing?.subscribe ?? noChanges, () => writing?.snapshot().inputStopped === true);
  const listWrites = useSyncExternalStore(writing?.subscribe ?? noChanges, () => writing?.snapshot().listWrites);
  const alert = inputStopped ? INPUT_BOUND_STOP_MESSAGE : shownSentence?.text ?? proposalNotice;
  const undoing = useSyncExternalStore(writing?.subscribe ?? noChanges, () => writing?.snapshot().undoing === true);
  useSyncExternalStore(histories.waiting.subscribe, histories.waiting.version);
  useEffect(() => {
    if (!hasArrivalInput && writing === undefined) return;
    const prompt = (event: BeforeUnloadEvent) => {
      // An append ends without a render, so the listener reads the controller at the event.
      if (!hasArrivalInput && writing?.hasInputOnlyOnPage() !== true) return;
      event.preventDefault();
      event.returnValue = "";
    };
    globalThis.addEventListener("beforeunload", prompt);
    return () => { globalThis.removeEventListener("beforeunload", prompt); };
  }, [hasArrivalInput, writing]);
  const selectedChapterId = selectedChapter.chapter.chapter_id;
  /** True while the page can go on to another Chapter. */
  const pageOpens = () => switchWaitRef.current !== undefined || undoOpensRef.current !== undefined
    || navigationRuns(proposalNavigation);
  /** The editor takes no input, and the page shows the reason. */
  const stopShows = () => saveState === "needs_attention" || inputStopped || !pageOpens() && (resultUnknown || !catchingUp
    && (readOnly || selectedChapterId !== currentChapterId));
  stopShowsRef.current = stopShows;
  // A message to the assistant targets the Current Chapter, so the author cannot send one during the arrival.
  const sendable = selectedChapterId === currentChapterId && !readOnly && !inputStopped && !resultUnknown && arrival === undefined
    && handOver === undefined;
  const canSubmit = sendable && saveState === "saved";
  const waitsForSave = sendable && saveState === "saving";
  // From the selection, the contents mark the Arriving Chapter as the selected Chapter.
  const markedChapterId = arrival ?? selectedChapterId;
  // An Arriving Chapter with no copy does not show its text, so the editor part still shows the selected Chapter.
  const shownChapterId = arriving === undefined ? selectedChapterId : arrival ?? selectedChapterId;
  const shownTitle = chapterNames.get(shownChapterId) ?? arriving?.title ?? selectedChapter.chapter.title;
  useEffect(() => {
    onStatus({ selectedChapterId: markedChapterId, canSubmit, waitsForSave,
      shown: { chapterId: shownChapterId, title: shownTitle } });
  }, [markedChapterId, canSubmit, waitsForSave, shownChapterId, shownTitle, onStatus]);
  // The saved Chapter text: each applied save moves the Editor Session base, and not the Chapter read (#1944).
  const savedRevision = state.editor.kind === "editor-ready"
    ? state.editor.session.base_snapshot.materialized_revision : selectedChapter.chapter.current_revision;
  return (
    <>
      <div className="manuscript-notice">
        {switchWaiting !== undefined ? <p role="status">{CHAPTER_SWITCH_WAITING_SENTENCE}</p>
          : alert === undefined ? null : (
            <p role="alert">{alert}</p>
          )}
      </div>
      <h2>{shownTitle}</h2>
      <ArrivalNoticeSlot notice={unsavedNotice} />
      <ParagraphFirstLine.Provider value={paragraphFirstLine}>
        <BlockProposalDisplay
          key={selectedChapter.chapter.chapter_id}
          arriving={arrival === undefined ? undefined
            : input === undefined ? { key: "earlier", blocks: editorBlocks }
            : { key: `${arrival}:${input.revisionId}`, blocks: input.blocks(), editable: accepting, input,
              initialSelection: input.focusAt(),
              // An Arriving Chapter that accepts no input moves the Block of the place into view.
              place: !accepting && place?.chapterId === arrival ? place : undefined, history: histories.of(arrival).edits,
              commandRuns: treeOrDecisionRuns }}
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
            // The author stays in this Chapter, and the text that is not saved goes to the later Revision (ADR 0107).
            void decisionSettled().then((settled) => { if (settled) catchUp(undefined, true); }, () => {});
          }}
          shownWork={shownWork}
          decisionCall={decisionCall}
          onDecisionPhase={onDecisionPhase}
          decisionCalls={decisionCalls}
          challengeTimers={writingTimers}
          onAccepted={async (settled, accepted, removed, limit) => {
            // The end of the decision opens this page again.
            if (await decisionSettled()) return;
            // An applied Acceptance whose response has the Editor Session state shows its Revision with no read of the
            // Editor Session (ADR 0106). A decision with no settled response opens the Project with each check of the
            // first open.
            const installed = accepted === undefined ? undefined : await acceptedProjectState(state, accepted);
            // The editor of the new base takes the caret as after a Block Join of a removed Block (ADR 0116).
            const removalCaret = accepted?.effect.kind !== "applied" ? undefined
              : acceptedRemovalCaret(editorBlocks, accepted.effect.authoritative_revision.blocks, removed ?? []);
            const given = removalCaret === undefined ? undefined
              : { chapterId: selectedChapter.chapter.chapter_id, accepted: removalCaret };
            await reopenWithCaret(caretStore, given, async () => {
              const read = limit === undefined ? fetchImpl : stoppedFetch(fetchImpl, limit);
              const next = installed ?? await (settled ? reopenControlledProject({ baseUrl, fetchImpl: read, cryptoImpl,
                opened }) : openControlledProject({ baseUrl, projectId: state.project.project.project_id,
                fetchImpl: read, cryptoImpl }));
              if (limit?.aborted === true) return;
              // After a 撤回 with no answer the author can type, and the Journal can have no room for that input. Then the
              // list takes it before the page of the retry goes.
              if (await writing?.placeInput() === false) {
                throw new Error("The input is only on the page");
              }
              onReopened(next);
            });
          }}
          onUndoCurrentChapter={(chapterId, pressed) => {
            const ended = () => {
              // A new editor part ended this one. When this part stays, it goes on with its base.
              const undone = undoOpensRef.current;
              if (undone === undefined) return;
              undoOpensRef.current = undefined;
              if (undone.resumes) setReadOnly(false);
              runWaiting();
              histories.waiting.wake();
            };
            // The Undo of a new Chapter, or of the removal of a Chapter, can open another Chapter.
            if (chapterId === undefined || chapterId === currentChapterId) {
              ended();
              return;
            }
            undoOpensRef.current ??= { resumes: false };
            // The new editor shows before the flag ends, so no key reaches the earlier one after it.
            void (chapterId !== null ? reopen(chapterId) : openControlledProject({ baseUrl,
              projectId: state.project.project.project_id, fetchImpl, cryptoImpl }))
              .then((next) => {
                const selection = next.kind === "project-ready" ? jumpAfterWait(CHAPTER_START, pressed) : undefined;
                if (next.kind === "project-ready" && selection !== undefined) {
                  caretStore.current = { chapterId: next.chapter.chapter.chapter_id, selection };
                }
                histories.waiting.goTo(currentChapterId, chapterId ?? undefined);
                flushSync(() => { onReopened(next); });
              })
              .finally(ended);
          }}
          onUndoTree={onUndoTree}
          undoOpens={() => undoOpensRef.current !== undefined}
          commandRuns={() => structureInFlightRef.current || treeOrDecisionRuns() || navigationRuns(proposalNavigation)}
          editorStopped={() => decisionCalls.every((call) => call.phase === "ended")
            && (stopShows() || keptRef.current !== undefined)}
          pressChapter={() => pageOpens() ? undefined : selectedChapterId}
          blocks={editorBlocks}
          arrival={handOver}
          initialSelection={handOver === undefined ? caret?.selection : handOver.selection()}
          acceptedCaret={handOver === undefined && selectedChapter.chapter.chapter_id === caret?.chapterId
            ? acceptedCaret : undefined}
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
          editable={!readOnly && !inputStopped && !navigationCommand && !resultUnknown && !catchingUp}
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
        treeRevision={treeOpen?.open === state ? tree?.tree_revision : undefined}
        openTree={treeOpen?.open === state && treeOpen.first}
        open={state}
        reads={state.reads}
      />
      <small
        data-save-state={shownSaveState}
        data-editor-failure={editorFailure ?? (activityStopped ? ACTIVITY_STOPPED_MESSAGE : "")}
        data-unsettled-intent-count={pending?.unsettled_intent_count ?? ""}
        data-authoritative-revision-id={authoritativeRevision}
        data-author-undo-frontier={pending?.author_undo_frontier_sequence ?? ""}
        data-chapter-switch-waiting={switchWaiting ?? ""}
        data-arrival-no-open-suggestion={arriving !== undefined ? String(arriving.noOpenSuggestion)
          : handOver === undefined ? "" : String(copies.get(currentChapterId)?.noOpenSuggestion === true)}
      >
        <SaveStateText state={shownSaveState} revision={authoritativeRevision} settlements={settlements}
          opening={arrival !== undefined && !accepting && !hasArrivalInput}
          undoing={undoing || histories.waiting.undoWaits} />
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
      {state.editor.kind === "editor-ready" ? <LocalRecoveryPanel
        workspace={state.editor}
        // The input from before the stop comes into the Journal after it, each with its projection (#2566).
        refreshKey={pending?.requires_local_reconfirmation === true ? pending : null}
        listWrites={listWrites}
        inputWritten={async () => {
          if (await writing?.placeInput() === false) throw new Error("The input is only on the page");
        }}
        onContinue={async () => {
          const next = await openControlledProject({ baseUrl,
            projectId: state.project.project.project_id, fetchImpl, cryptoImpl });
          onReopenedAnew(next);
        }}
      /> : <StoredRecoveryPanel scope={state.project.project_scope} cryptoImpl={cryptoImpl} />}
    </>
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
  baseUrl,
  fetchImpl,
  cryptoImpl,
  onVolumeCreated,
  onChapterCreated,
  open,
  heldPresses,
  unsavedNotice,
  settingsControl,
  searchTimers,
}: {
  heldPresses: HeldPresses;
  settingsControl: SettingsControl;
  searchTimers: ChallengeAdmissionTimers | undefined;
  project: GetProjectResponse;
  /** The title and the revision of the Project, with a waiting rename over them. */
  name: ProjectChange;
  tree: GetManuscriptTreeResponse;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  onVolumeCreated: () => void;
  onChapterCreated: () => void;
  /** The open of the Project after an Author Undo. */
  open: ProjectOpen;
  unsavedNotice: ArrivalNotice;
}) {
  useTabTitle(workspaceTabTitle(name.title, undefined));
  const [plusSlot, setPlusSlot] = useState<HTMLElement | null>(null);
  // A Project with no Chapter has no match, and the search says so.
  const search = useManuscriptSearch({ projectId: project.project.project_id, baseUrl, fetchImpl,
    chapterTitles: new Map(), currentChapterId: undefined, timers: searchTimers });
  const [addressNotice, setAddressNotice] = useState<string>();
  // Each open of the Project gives the tree of this view.
  const opens = useRef(0);
  const ownChanges = useTreeChanges(() => opens.current, openedTree);
  useLayoutEffect(() => { ownChanges.take(opens.current, openedTree); }, [openedTree]);
  const undo = useEmptyProjectUndo({ projectId: project.project.project_id, opened: openedTree, changes: ownChanges,
    open: { read: () => { opens.current += 1; return open.read(); }, show: open.show }, waiting: heldPresses,
    baseUrl, fetchImpl, cryptoImpl });
  const { changes } = undo;
  const { tree } = changes;
  const reopen = (openAgain: () => void) => { opens.current += 1; openAgain(); };
  const failure = undo.sentence ?? addressNotice;
  // A Project with no Chapter has no Chapter to open from the address.
  const holdAddressConversation = useAddressChapter({ tree, currentChapterId: undefined, canChangeCurrentChapter: false,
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
            baseUrl={baseUrl}
            fetchImpl={fetchImpl}
            cryptoImpl={cryptoImpl}
            onChapterCreated={() => reopen(onChapterCreated)}
            onVolumeUpdated={() => reopen(onVolumeCreated)}
            onRemoveChapter={(chapterId) => {
              const change = changes.begin({ kind: "delete", item: "chapter", id: chapterId });
              if (change === undefined) return;
              void deleteOwnedChapter({
                baseUrl,
                fetchImpl,
                cryptoImpl,
                projectId: project.project.project_id,
                chapterId,
                expectedTreeRevision: tree.tree_revision,
              }).then((removed) => {
                if (
                  removed.effect.kind !== "authoritative_applied"
                  && removed.effect.kind !== "no_effect"
                ) {
                  change.end("told");
                  undo.tell("无法删除章节。");
                  return;
                }
                change.applied(undefined, removed.receipt.author_action_sequence);
                reopen(onChapterCreated);
              }).catch((error: unknown) => {
                change.end("told");
                undo.tell(historicalAcknowledgementUnavailable(error)
                  ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE : "无法删除章节。");
              });
            }}
            onRemoveVolume={(volumeId) => {
              const change = changes.begin({ kind: "delete", item: "volume", id: volumeId });
              if (change === undefined) return;
              void deleteOwnedVolume({
                baseUrl,
                fetchImpl,
                cryptoImpl,
                projectId: project.project.project_id,
                volumeId,
                expectedTreeRevision: tree.tree_revision,
              }).then((removed) => {
                if (
                  removed.effect.kind !== "authoritative_applied"
                  && removed.effect.kind !== "no_effect"
                ) {
                  change.end("told");
                  undo.tell("无法删除卷。");
                  return;
                }
                change.applied(undefined, removed.receipt.author_action_sequence);
                reopen(onVolumeCreated);
              }).catch((error: unknown) => {
                change.end("told");
                undo.tell(historicalAcknowledgementUnavailable(error)
                  ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE : "无法删除卷。");
              });
            }}
          />
          <div className="tree-footer">
            <ProjectSettingsLink projectId={project.project.project_id} onOpen={settingsControl.open} />
          </div>
        </>
      )}
      editor={<>
        <ManuscriptMore controls={undo.controls} />
        <p className="no-chapter-line">还没有章。请在左侧上方的 ＋ 菜单中先创建卷，再创建章。</p>
        <StoredRecoveryPanel scope={project.project_scope} cryptoImpl={cryptoImpl} />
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
    const challenge = await withOneRetry(() => createProjectChallenge({
      baseUrl: props.baseUrl,
      fetchImpl: props.fetchImpl,
      request: {
        command_schema: RELEASE_1_OPERATIONS.createProject.requestSchema,
        create_project_input: createProjectInput,
        idempotency_key: idempotencyKey,
      },
    }));
    const created = await withOneRetry(() => createProject({
      baseUrl: props.baseUrl,
      fetchImpl: props.fetchImpl,
      idempotencyKey,
      antiForgery: challenge.nonce,
      request: {
        command_schema: RELEASE_1_OPERATIONS.createProject.requestSchema,
        prospective_project_id: challenge.prospective_project_id,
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
  // The home page opens or creates one Project at a time. An open that is left behind could release the Web Lock of the
  // Editor Session that the page shows, and each open adds one history entry (#1992).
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
  // A settled command changes the base of the open Editor Session in place, so the key of the editor part uses the
  // base of the state when the view took it. Another render of the view does not start the editor part again.
  const [takenBase, setTakenBase] = useState(() => baseOf(state));
  // The one owner of the title, the revision, and the default first line of the open Project (project-fields.ts).
  const fields = useProjectFields({ baseUrl, fetchImpl, opened: state });
  const openScope = current.kind === "project-ready" || current.kind === "empty-project-ready"
    ? current.project.project_scope : undefined;
  const take = (next: ControlledProjectState) => {
    // A Project with a Chapter and one with none have two views, each with its composer.
    if (next.kind !== current.kind && openScope !== undefined) composerPortOf(openScope)?.leaves();
    setTakenBase(baseOf(next));
    fields.take(next);
    setCurrent(next);
  };
  // The rename and the change of the default first line of the open Project wait for each other, and stay through each
  // change of the view during their wait (ADR 0123). The owner takes each answer that is not a conflict, and the read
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
  const [proposalNotice, setProposalNotice] = useState<string>();
  const proposalNavigation = useRef<ProposalNavigation>({ sequence: 0, queue: Promise.resolve() });
  const proposalLocatorStore = useRef(new Map<string, ProposalLocator[]>());
  const [heldPresses] = useState(() => new HeldPresses());
  // The next workspace of this Project starts with the caret at the start of its Chapter.
  const [caretProjectId, setCaretProjectId] = useState<string>();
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
      removeProjectCopies(openScope);
      setDeleted(true);
    };
    // The delete can come before this view, for example while the page opens the Journal.
    if (isProjectDeleted(openScope.project_id)) shut();
    const stop = onProjectDeleted((projectId) => { if (projectId === openScope.project_id) shut(); });
    return () => { document.removeEventListener("visibilitychange", front); stop(); };
  }, [openScope?.owner_user_id, openScope?.project_id, baseUrl, fetchImpl]);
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
    return <>
      {settings.card}
      <ProjectReadyView
        key={current.project.project.project_id}
        editorKey={`${editorGeneration}:${
          current.project.project.open.kind === "current_chapter"
            ? current.project.project.open.current_chapter_id
            : current.project.project.project_id
        }:${
          current.editor.kind === "editor-ready" ? takenBase : current.editor.kind
        }`}
        state={current}
        baseUrl={baseUrl}
        fetchImpl={fetchImpl}
        cryptoImpl={cryptoImpl}
        proposalNavigation={proposalNavigation.current}
        proposalFocus={proposalFocus}
        proposalNotice={proposalNotice}
        proposalLocatorStore={proposalLocatorStore.current}
        writingTimers={writingTimers}
        searchTimers={searchTimers}
        onProposalOpened={(next, focus, notice) => { setProposalFocus(focus); setProposalNotice(notice); take(next); }}
        onReopened={take}
        onReopenedAnew={(next) => { take(next); setEditorGeneration((value) => value + 1); }}
        name={name!}
        paragraphFirstLine={firstLine.shown}
        onProjectActivity={fields.activity}
        unsavedNotice={unsavedNotice}
        startCaret={caretProjectId === current.project.project.project_id ? CHAPTER_START : undefined}
        settingsControl={settings.control}
        heldPresses={heldPresses}
      />
    </>;
  }
  if (current.kind === "empty-project-ready") {
    return <>
      {settings.card}
      <EmptyProjectReadyView
        key={current.project.project.project_id}
        project={current.project}
        searchTimers={searchTimers}
        name={name!}
        tree={current.tree}
        baseUrl={baseUrl}
        fetchImpl={fetchImpl}
        cryptoImpl={cryptoImpl}
        onVolumeCreated={() => {
          void openControlledProject({
            baseUrl,
            projectId: current.project.project.project_id,
            fetchImpl,
            cryptoImpl,
          }).then(take);
        }}
        onChapterCreated={() => {
          setCaretProjectId(current.project.project.project_id);
          void openControlledProject({
            baseUrl,
            projectId: current.project.project.project_id,
            fetchImpl,
            cryptoImpl,
          }).then(take);
        }}
        open={{ read: () => openControlledProject({ baseUrl, projectId: current.project.project.project_id, fetchImpl,
          cryptoImpl }), show: (next, pressed) => {
            setCaretProjectId(next.kind === "project-ready" && jumpAfterWait(CHAPTER_START, pressed) !== undefined
              ? next.project.project.project_id : undefined);
            take(next);
          } }}
        unsavedNotice={unsavedNotice}
        settingsControl={settings.control}
        heldPresses={heldPresses}
      />
    </>;
  }
  if (current.kind === "protected-ready") {
    return (
      <ProtectedReadyView
        baseUrl={baseUrl}
        fetchImpl={fetchImpl}
        cryptoImpl={cryptoImpl}
        setCurrent={(next) => { openedFromHome(next); take(next); }}
        onCreated={(next) => { openedFromHome(next); setCaretProjectId(fieldsOf(next)?.projectId); take(next); }}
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
