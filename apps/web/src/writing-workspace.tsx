import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { ColumnDividers } from "./column-dividers.tsx";
import { FocusModeButton } from "./focus-mode.tsx";
import { LookSwitch } from "./look-switch.tsx";
import { WritingAssistantPanel, type AssistantContext, type ConversationOpener } from "./writing-assistant-panel.tsx";
import type { ProposalFocus } from "./proposal-focus.ts";
import type { ProposalLocator } from "./block-proposal-display.tsx";
import { showScrollThumb } from "./scroll-thumb.ts";
import type { AssistantRequestRecord } from "./assistant-request-record.ts";
import { SymbolButton } from "./symbol-button.tsx";
import { ShowTree } from "./tree-sentence.tsx";
import { PanelSymbol } from "./ui-symbols.tsx";
import { useSaveKey } from "./save-key.ts";
import { useBrowserUndoOfFocus } from "./undo-key.ts";
import type { WorkspaceColumns } from "./workspace-columns.ts";

/** The value of one parameter of the workspace address, for example `?conversation={conversation_id}`. */
export function addressParameter(name: "conversation" | "chapter"): string | undefined {
  return new URLSearchParams(globalThis.location?.search ?? "").get(name) ?? undefined;
}

/** Removes one parameter from the address, so that a reload does not use it again. */
export function removeAddressParameter(name: "conversation" | "chapter"): void {
  const address = new URL(globalThis.location.href);
  address.searchParams.delete(name);
  globalThis.history.replaceState(globalThis.history.state, "", address);
}

export function WritingWorkspace({
  columns: { open, show, toggle, toggleFocusMode },
  tree,
  more,
  editor,
  drawer,
  assistant,
  onOpenedProposal, onNavigateProposal, holdAddressConversation = false, onConversationOpener, onRequestRecord,
}: {
  columns: WorkspaceColumns;
  /** Gets the request record of the panel, and `undefined` when it goes. */
  onRequestRecord?: (record: AssistantRequestRecord | undefined) => void;
  /**
   * Gets the function that opens the panel and a Conversation in it with no page load, and `undefined` when it goes. A
   * new function of this prop gets it again.
   */
  onConversationOpener?: (open: ConversationOpener | undefined) => void;
  tree: ReactNode;
  /** The `ManuscriptMore` of the shown editor. */
  more: ReactNode;
  editor: ReactNode;
  /** The open `ManuscriptDrawer`. */
  drawer?: ReactNode;
  assistant?: AssistantContext;
  onNavigateProposal?: (destination: ProposalFocus) => void;
  onOpenedProposal?: (locator: ProposalLocator, state: string) => void;
  /** True while the workspace opens the Chapter of its address. The Conversation of the address waits for that open. */
  holdAddressConversation?: boolean;
}) {
  useBrowserUndoOfFocus();
  useSaveKey();
  // A state, so that the dividers measure the workspace before the first paint.
  const [workspace, setWorkspace] = useState<HTMLElement | null>(null);
  const [requestedConversation] = useState(() => addressParameter("conversation"));
  const [panelOpener, setPanelOpener] = useState<ConversationOpener>();
  const takeOpener = useCallback((open: ConversationOpener | undefined) => setPanelOpener(() => open), []);
  const showTree = useCallback(() => { show("tree"); }, [show]);
  const reveal = useCallback(() => { show("assistant"); }, [show]);
  useEffect(() => {
    if (onConversationOpener === undefined || panelOpener === undefined) return;
    onConversationOpener((conversationId) => {
      const result = panelOpener(conversationId);
      if (result.opened) reveal();
      return result;
    });
    return () => onConversationOpener(undefined);
  }, [onConversationOpener, panelOpener, reveal]);
  // The panel opens the Conversation of the address one time. A reload then shows the Conversation that the panel
  // records, and not the Conversation of the address again.
  useEffect(() => {
    if (requestedConversation === undefined || holdAddressConversation) return;
    removeAddressParameter("conversation");
  }, [holdAddressConversation]);
  const focusModeButton = useRef<HTMLButtonElement>(null);
  const focusMode = open.focusMode === true;
  /** The columns that do not show, with no rail. */
  const away = !focusMode ? undefined : (["tree", "assistant"] as const).filter((side) => !open[side]).join(" ");
  // The focus of a column that goes away comes to the button of the focus mode.
  useLayoutEffect(() => {
    if (document.activeElement?.checkVisibility({ visibilityProperty: true }) === false) focusModeButton.current?.focus();
  }, [away]);
  return (
    <section ref={setWorkspace} className="workspace" data-writing-workspace="" data-away={away}>
      <ColumnDividers workspace={workspace} open={open} />
      <SymbolButton className="symbol-button tree-toggle" data-tree-toggle="" aria-controls="manuscript-tree-panel"
        aria-expanded={open.tree} name={open.tree ? "收起目录" : "展开目录"} onClick={() => { toggle("tree"); }}>
        <PanelSymbol />
      </SymbolButton>
      <aside id="manuscript-tree-panel" className="tree-panel">
        <div className="tree-body" hidden={!open.tree}><ShowTree value={showTree}>{tree}</ShowTree></div>
      </aside>
      <div className="manuscript-symbols">
        <LookSwitch />
        <FocusModeButton ref={focusModeButton} on={focusMode} onToggle={toggleFocusMode} />
        {more}
      </div>
      <section className="editor-panel" onScroll={(event) => { showScrollThumb(event.currentTarget); }}>{editor}</section>
      {drawer}
      <WritingAssistantPanel
        key={assistant === undefined ? "unbound" : `${assistant.scope.owner_user_id}:${assistant.scope.project_id}`}
        collapsed={!open.assistant}
        context={assistant}
        requestedConversationId={holdAddressConversation ? undefined : requestedConversation}
        onOpenedProposal={onOpenedProposal}
        onRequestRecord={onRequestRecord}
        onNavigateProposal={onNavigateProposal}
        onOpener={takeOpener}
        onReveal={reveal}
      />
      <SymbolButton className="symbol-button assistant-toggle" data-assistant-toggle=""
        aria-controls="writing-assistant-panel" aria-expanded={open.assistant}
        name={open.assistant ? "收起写作助手" : "展开写作助手"} onClick={() => { toggle("assistant"); }}>
        <PanelSymbol />
      </SymbolButton>
    </section>
  );
}
