import { useCallback, useEffect, useState, type ReactNode } from "react";

import { ColumnDividers } from "./column-dividers.tsx";
import { WritingAssistantPanel, type AssistantContext, type ConversationOpener } from "./writing-assistant-panel.tsx";
import type { ProposalFocus } from "./proposal-focus.ts";
import type { ProposalLocator } from "./block-proposal-display.tsx";
import type { AssistantRequestRecord } from "./assistant-request-record.ts";
import { SymbolButton } from "./symbol-button.tsx";
import { PanelSymbol } from "./ui-symbols.tsx";
import { useSaveKey } from "./save-key.ts";
import { useBrowserUndoOfFocus } from "./undo-key.ts";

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
  tree,
  editor,
  drawer,
  assistant,
  onOpenedProposal, onNavigateProposal, holdAddressConversation = false, onConversationOpener, onRequestRecord,
}: {
  /** Gets the request record of the panel, and `undefined` when it goes. */
  onRequestRecord?: (record: AssistantRequestRecord | undefined) => void;
  /**
   * Gets the function that opens the panel and a Conversation in it with no page load, and `undefined` when it goes. A
   * new function of this prop gets it again.
   */
  onConversationOpener?: (open: ConversationOpener | undefined) => void;
  tree: ReactNode;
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
  const [collapsed, setCollapsed] = useState(false);
  // A state, so that the dividers measure the workspace before the first paint.
  const [workspace, setWorkspace] = useState<HTMLElement | null>(null);
  const [requestedConversation] = useState(() => addressParameter("conversation"));
  const [panelOpener, setPanelOpener] = useState<ConversationOpener>();
  const takeOpener = useCallback((open: ConversationOpener | undefined) => setPanelOpener(() => open), []);
  const reveal = useCallback(() => setCollapsed(false), []);
  useEffect(() => {
    if (onConversationOpener === undefined || panelOpener === undefined) return;
    onConversationOpener((conversationId) => {
      const result = panelOpener(conversationId);
      if (result.opened) setCollapsed(false);
      return result;
    });
    return () => onConversationOpener(undefined);
  }, [onConversationOpener, panelOpener]);
  // The panel opens the Conversation of the address one time. A reload then shows the Conversation that the panel
  // records, and not the Conversation of the address again.
  useEffect(() => {
    if (requestedConversation === undefined || holdAddressConversation) return;
    removeAddressParameter("conversation");
  }, [holdAddressConversation]);
  return (
    <section
      ref={setWorkspace}
      className={collapsed ? "workspace agent-is-collapsed" : "workspace"}
      data-writing-workspace=""
    >
      <ColumnDividers workspace={workspace} collapsed={collapsed} />
      <aside className="tree-panel">{tree}</aside>
      <section className="editor-panel">{editor}</section>
      {drawer}
      <WritingAssistantPanel
        key={assistant === undefined ? "unbound" : `${assistant.scope.owner_user_id}:${assistant.scope.project_id}`}
        collapsed={collapsed}
        context={assistant}
        requestedConversationId={holdAddressConversation ? undefined : requestedConversation}
        onOpenedProposal={onOpenedProposal}
        onRequestRecord={onRequestRecord}
        onNavigateProposal={onNavigateProposal}
        onOpener={takeOpener}
        onReveal={reveal}
      />
      <SymbolButton className="symbol-button assistant-toggle" data-assistant-toggle=""
        aria-controls="writing-assistant-panel" aria-expanded={!collapsed}
        name={collapsed ? "展开写作助手" : "收起写作助手"} onClick={() => setCollapsed((value) => !value)}>
        <PanelSymbol />
      </SymbolButton>
    </section>
  );
}
