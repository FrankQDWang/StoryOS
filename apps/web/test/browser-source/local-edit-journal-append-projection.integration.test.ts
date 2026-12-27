import { expect, it } from "vitest";
import { act, createElement, useLayoutEffect, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";

import { submitOnePendingAuthorEdit } from "../../src/author-edit-submission.ts";
import { appendAuthorEdit } from "../../src/editor-session.ts";
import { createEditorSessionWritingController } from "../../src/editor-session-writing.ts";
import { rebuildPendingProjection } from "../../src/local-edit-journal.ts";
import { captureManuscriptChange, paragraphsFromPlainTextReplacement, type ManuscriptParagraph }
  from "../../src/manuscript-doc.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { BLOCK, createAppliedAuthorEditResponse, jsonResponse, saveDigest } from "./scenario.ts";

it("recovers a first line that the author took away after a reload before the save, and sends it one time", async () => {
  const test = await openJournalAppendTestWorkspace("flush");
  try {
    const base = test.workspace.session.base_snapshot.materialized_revision.blocks as ManuscriptParagraph[];
    const { first_line: _flush, ...cleared } = base[0]!;
    await appendAuthorEdit(test.workspace, { ...captureManuscriptChange(base, [cleared])!, inputOrigin: "set_first_line",
      undoGroupId: "018f0000-0000-7001-8000-0000002586e1", createdAt: "2026-08-15T08:00:00.000Z" });
    const reopened = await test.reopen();
    const { blocks: rebuilt } = await rebuildPendingProjection(reopened);
    const sent: unknown[] = [];
    const { schema_id: _schema, correlation_id: _correlation, project_scope: _scope, ...session } = reopened.session;
    const revision = { revision_id: "018f0000-0000-7001-8000-0000002586e2", body: "Base", blocks: [cleared] };
    const fetchImpl: typeof fetch = async (_input, init) => {
      const request = JSON.parse(String(init?.body));
      sent.push(request.author_edit_units.map((unit: { normalized_primitives: unknown }) => unit.normalized_primitives));
      const answer = createAppliedAuthorEditResponse({ request, body: revision.body, blocks: [cleared],
        authoritativeRevisionId: revision.revision_id, commandDigest: await saveDigest(init),
        idempotencyKey: new Headers(init?.headers).get("idempotency-key") ?? "" });
      return jsonResponse({ ...answer, effect: { ...answer.effect, authoritative_revision: revision },
        schema_id: "storyos.command.apply-author-edit.response.v3", editor_session_state: { ...session, base_snapshot: {
          ...session.base_snapshot, snapshot_id: "018f0000-0000-7001-8000-0000002586e3", project_activity_position: "1",
          authoritative_head_revision_id: revision.revision_id, materialized_revision: revision } } });
    };
    const saved = await submitOnePendingAuthorEdit({ workspace: reopened, baseUrl: location.origin, fetchImpl });
    expect({ rebuilt, sent, state: saved.save_state, unsettled: saved.unsettled_intent_count, blocks: saved.blocks })
      .toEqual({ rebuilt: [cleared], sent: [[[{ kind: "set_first_line", manuscript_block_id: BLOCK }]]],
        state: "saved", unsettled: 0, blocks: [cleared] });
    expect("first_line" in rebuilt[0]!).toBe(false);
  } finally {
    await test.close();
  }
});

// ADR 0136: the sentence of a refused edit says "2,000 段或约 20 万字", so such a paste fits one Author Edit. The bound
// that the editor measures is not smaller than the request that the freeze sends.
it("builds the request of a paste of 2,000 lines with 200,000 Chinese characters below the size limit", async () => {
  const test = await openJournalAppendTestWorkspace();
  const { freezeOneIntentSubmission } = await import("../../src/author-edit-submission.ts");
  const { AUTHOR_EDIT_MAX_WIRE_BODY_BYTES, authorEditRequestBound, authorEditUnitOf, chapterEditLimit }
    = await import("../../src/author-edit-limit.ts");
  let minted = 0;
  try {
    const base: ManuscriptParagraph[] = [{ manuscript_block_id: BLOCK, block_kind: "paragraph", text: "Base" }];
    const text = Array.from({ length: 2000 }, (_, index) => String.fromCodePoint(0x4e00 + index).repeat(100)).join("\n");
    const pasted = paragraphsFromPlainTextReplacement(base, 0, 4, 0, 4, text,
      () => `018f0000-0000-7001-8000-2385${(minted += 1).toString(16).padStart(8, "0")}`)!;
    const edit = captureManuscriptChange(base, pasted)!;
    await appendAuthorEdit(test.workspace, { ...edit, inputOrigin: "paste",
      undoGroupId: "018f0000-0000-7001-8000-0000000023f5", createdAt: "2026-08-15T08:00:00.000Z" });
    const group = await freezeOneIntentSubmission(test.workspace);
    const size = (request: unknown) => new TextEncoder().encode(JSON.stringify(request)).byteLength;
    const bytes = size(group.frozen_request_body);
    expect({ characters: [...text.replaceAll("\n", "")].length, blocks: pasted.length,
      primitives: edit.kind === "contiguous_replacement" ? edit.primitives.length : 0,
      refused: chapterEditLimit(0, base, edit), fits: bytes < AUTHOR_EDIT_MAX_WIRE_BODY_BYTES,
      bound: authorEditRequestBound([authorEditUnitOf(edit)], 0) >= bytes })
      .toEqual({ characters: 200_000, blocks: 2000, primitives: 2000, refused: undefined, fits: true, bound: true });
  } finally {
    await test.close();
  }
});

// The first owner of the selection is the Block of the candidate, so the confirmation is refused as a whole (ADR 0125).
it("refuses one Tiptap IME intent over a crossing selection from the Block of a candidate and ignores cancellation", async () => {
  const test = await openJournalAppendTestWorkspace();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const id = "018f0000-0000-7001-8000-000000000090";
  const { ManuscriptEditor } = await import("../../src/manuscript-editor.tsx");
  const { applyImeComposition, applyTrustedInput } = await import("../support/browser-command-client.ts");
  let failure: unknown;
  let requests = 0;
  const fetchImpl = () => { requests += 1; return new Promise<Response>(() => {}); };
  const writing = createEditorSessionWritingController({ workspace: test.workspace, baseUrl: location.origin, fetchImpl,
    onFailure: (error) => { failure = error; } });
  const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  try {
    const blockId = test.workspace.openedProjection.blocks[0]!.manuscript_block_id;
    await act(async () => { root.render(createElement(ManuscriptEditor, { blocks: test.workspace.openedProjection.blocks,
      proposals: [{ proposalId: id, operationId: id, revisionId: id, blockId,
        sourceRunId: id, sourceDecisionId: id, text: "Old", eligible: true, expectedHeads: [id] }],
      openCandidates: [{ blockId, proposalId: id, operationId: id }], editable: true, writing })); });
    await expect.poll(() => host.querySelector(".block-proposal-text")).not.toBeNull();
    const surface = host.querySelector<HTMLElement>("[data-manuscript-editor]")!;
    const select = () => {
      surface.focus();
      const first = surface.querySelector("p")!.firstChild!;
      const last = surface.querySelector(".block-proposal-text")!.firstChild!;
      window.getSelection()!.setBaseAndExtent(first, 1, last, 2);
      document.dispatchEvent(new Event("selectionchange"));
    };
    select();
    const selected = window.getSelection()!.toString();
    await applyImeComposition({ text: "provisional", replacementStart: 1, replacementEnd: 8, selectionStart: 11, selectionEnd: 11 });
    expect(requests).toBe(0);
    await applyImeComposition({ operation: "cancel" });
    // A cancelled composition restores the start selection.
    await expect.poll(() => window.getSelection()!.toString()).toBe(selected);
    await expect.poll(() => writing.hasIncompleteInput()).toBe(false);
    expect(requests).toBe(0);
    select();
    await applyImeComposition({ text: "provisional", replacementStart: 1, replacementEnd: 8, selectionStart: 11, selectionEnd: 11 });
    await applyTrustedInput({ operation: "insert_text", text: "Complete 中文" });
    await expect.poll(() => host.querySelector("[data-proposal-input-refused]")?.textContent)
      .toBe("请先接受或拒绝。");
    expect({ requests, incomplete: writing.hasIncompleteInput(),
      chapter: surface.querySelector("p")!.textContent, candidate: surface.querySelector(".block-proposal-text")!.textContent,
      failure }).toEqual({ requests: 0, incomplete: false, chapter: "Base", candidate: "Old",
      failure: undefined });
  } finally { await act(async () => { root.unmount(); }); writing.close(); host.remove(); await test.close();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: previousAct }); }
});


it("keeps newer captured input visible when an earlier Author Edit settles", async () => {
  const test = await openJournalAppendTestWorkspace();
  const { ManuscriptEditor } = await import("../../src/manuscript-editor.tsx");
  const { applyTrustedInput } = await import("../support/browser-command-client.ts");
  const { createBrowserScenario, createAppliedAuthorEditResponse } = await import("./scenario.ts");
  const { digestApplyAuthorEdit } = await import("../../../../generated/typescript/storyos-public-release-1/client.mjs");
  const scenario = createBrowserScenario();
  let canonical = { ...scenario.session, schema_id: "storyos.query.editor-session.response.v2" };
  let reached!: () => void, release!: () => void;
  const requested = new Promise<void>((resolve) => { reached = resolve; });
  const responseGate = new Promise<void>((resolve) => { release = resolve; });
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = String(input);
    if (path.includes("/editor-sessions/")) return Response.json(canonical);
    if (!path.endsWith("/manuscript/author-edits")) throw new Error(`Unexpected request ${path}`);
    const request = JSON.parse(String(init?.body));
    const response = createAppliedAuthorEditResponse({ request, body: "Base!",
      commandDigest: await digestApplyAuthorEdit(request), idempotencyKey: new Headers(init?.headers).get("idempotency-key")! });
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("Base!"));
    canonical = { ...canonical, base_snapshot: { ...canonical.base_snapshot,
      snapshot_id: "018f0000-0000-7001-8000-000000000080", project_activity_position: "1",
      authoritative_head_revision_id: response.effect.kind === "authoritative_applied"
        ? response.effect.authoritative_revision.revision_id : "",
      materialized_revision: { ...canonical.base_snapshot.materialized_revision, revision_id: "018f0000-0000-7001-8000-000000000034",
        body: "Base!", blocks: canonical.base_snapshot.materialized_revision.blocks.map((block) => ({ ...block, text: "Base!" })) },
      materialized_payload_digest: { ...canonical.base_snapshot.materialized_payload_digest,
        value_hex_lowercase: [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("") } } };
    reached(); await responseGate;
    return Response.json(response);
  };
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  let failure: unknown, installedBody: string | null | undefined;
  const writing = createEditorSessionWritingController({ workspace: test.workspace, baseUrl: location.origin, fetchImpl,
    onFailure: (error) => { failure = error; } });
  function View() {
    const { projection } = useSyncExternalStore(writing.subscribe, writing.snapshot);
    if (projection.authoritative_revision_id !== scenario.session.base_snapshot.authoritative_head_revision_id) {
      queueMicrotask(() => { installedBody ??= host.querySelector("[data-manuscript-editor] p")?.textContent; });
    }
    return createElement(ManuscriptEditor, { blocks: projection.blocks, editable: true, writing });
  }
  const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  try {
    await act(async () => { root.render(createElement(View)); });
    const surface = host.querySelector<HTMLElement>("[data-manuscript-editor]")!;
    surface.focus();
    const text = surface.querySelector("p")!.firstChild!;
    window.getSelection()!.setBaseAndExtent(text, 4, text, 4);
    await applyTrustedInput({ operation: "insert_text", text: "!" });
    const flushing = writing.flush();
    await requested;
    await applyTrustedInput({ operation: "insert_text", text: "?" });
    expect(surface.querySelector("p")!.textContent).toBe("Base!?");
    await act(async () => { release(); await flushing; await writing.whenIdle(); });
    expect(installedBody).toBe("Base!?");
    expect(surface.querySelector("p")!.textContent).toBe("Base!?");
    expect(failure).toBeUndefined();
  } finally { release(); await act(async () => { root.unmount(); }); writing.close(); host.remove(); await test.close();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: previousAct }); }
});


it("keeps input that the author types before the effects of a settled projection render occur", async () => {
  const test = await openJournalAppendTestWorkspace();
  const { ManuscriptEditor } = await import("../../src/manuscript-editor.tsx");
  const { applyTrustedInput } = await import("../support/browser-command-client.ts");
  const { createBrowserScenario, createAppliedAuthorEditResponse } = await import("./scenario.ts");
  const { digestApplyAuthorEdit } = await import("../../../../generated/typescript/storyos-public-release-1/client.mjs");
  const scenario = createBrowserScenario();
  let canonical = { ...scenario.session, schema_id: "storyos.query.editor-session.response.v2" };
  let submissions = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = String(input);
    if (path.includes("/editor-sessions/")) return Response.json(canonical);
    if (!path.endsWith("/manuscript/author-edits")) throw new Error(`No request handler: ${path}`);
    // Subsequent input stays in the Journal. This test monitors only the first settlement.
    if ((submissions += 1) > 1) return new Promise<Response>(() => {});
    const request = JSON.parse(String(init?.body));
    const response = createAppliedAuthorEditResponse({ request, body: "Base!",
      commandDigest: await digestApplyAuthorEdit(request), idempotencyKey: new Headers(init?.headers).get("idempotency-key")! });
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("Base!"));
    canonical = { ...canonical, base_snapshot: { ...canonical.base_snapshot,
      snapshot_id: "018f0000-0000-7001-8000-000000000080", project_activity_position: "1",
      authoritative_head_revision_id: response.effect.kind === "authoritative_applied"
        ? response.effect.authoritative_revision.revision_id : "",
      materialized_revision: { ...canonical.base_snapshot.materialized_revision, revision_id: "018f0000-0000-7001-8000-000000000034",
        body: "Base!", blocks: canonical.base_snapshot.materialized_revision.blocks.map((block) => ({ ...block, text: "Base!" })) },
      materialized_payload_digest: { ...canonical.base_snapshot.materialized_payload_digest,
        value_hex_lowercase: [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("") } } };
    return Response.json(response);
  };
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  let failure: unknown, typed = false;
  const initialRevision = test.workspace.openedProjection.authoritative_revision_id;
  const writing = createEditorSessionWritingController({ workspace: test.workspace, baseUrl: location.origin, fetchImpl,
    onFailure: (error) => { failure = error; } });
  function View() {
    const { projection } = useSyncExternalStore(writing.subscribe, writing.snapshot);
    // The author types after the settled render commits and before its passive effects occur.
    useLayoutEffect(() => {
      if (typed || projection.save_state !== "saved" || projection.authoritative_revision_id === initialRevision) return;
      typed = true;
      queueMicrotask(() => { document.execCommand("insertText", false, "?"); });
    }, [projection]);
    return createElement(ManuscriptEditor, { blocks: projection.blocks, editable: true, writing });
  }
  const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  try {
    root.render(createElement(View));
    await expect.poll(() => host.querySelector("[data-manuscript-editor] p")?.textContent).toBe("Base");
    const surface = host.querySelector<HTMLElement>("[data-manuscript-editor]")!;
    surface.focus();
    const text = surface.querySelector("p")!.firstChild!;
    window.getSelection()!.setBaseAndExtent(text, 4, text, 4);
    await applyTrustedInput({ operation: "insert_text", text: "!" });
    const replaced: (string | null)[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "characterData") replaced.push(record.oldValue);
        else replaced.push(...[...record.removedNodes].map((node) => node.textContent));
      }
    });
    observer.observe(surface, { subtree: true, childList: true, characterData: true, characterDataOldValue: true });
    await writing.flush();
    await expect.poll(() => typed).toBe(true);
    await expect.poll(async () => (await rebuildPendingProjection(test.workspace)).body).toBe("Base!?");
    observer.disconnect();
    expect({ newestReplaced: replaced.includes("Base!?"), text: surface.querySelector("p")!.textContent, failure })
      .toEqual({ newestReplaced: false, text: "Base!?", failure: undefined });
  } finally { root.unmount(); writing.close(); host.remove(); await test.close();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: previousAct }); }
});


it("keeps author input when a read of the browser store that started before it ends after it", async () => {
  const test = await openJournalAppendTestWorkspace();
  const { ManuscriptEditor } = await import("../../src/manuscript-editor.tsx");
  const { applyTrustedInput } = await import("../support/browser-command-client.ts");
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  let failure: unknown;
  // The submission stays unsettled, so the Journal keeps the input as local work.
  const writing = createEditorSessionWritingController({ workspace: test.workspace, baseUrl: location.origin,
    fetchImpl: () => new Promise<Response>(() => {}), onFailure: (error) => { failure = error; } });
  function View() {
    const { projection } = useSyncExternalStore(writing.subscribe, writing.snapshot);
    return createElement(ManuscriptEditor, { blocks: projection.blocks, editable: true, writing });
  }
  const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  try {
    await act(async () => { root.render(createElement(View)); });
    const surface = host.querySelector<HTMLElement>("[data-manuscript-editor]")!;
    // A background reader, for example a refresh after a settlement, reads the Journal before the input.
    const earlier = writing.refresh();
    surface.focus();
    const text = surface.querySelector("p")!.firstChild!;
    window.getSelection()!.setBaseAndExtent(text, 4, text, 4);
    await applyTrustedInput({ operation: "insert_text", text: "!" });
    await act(async () => { await earlier; await writing.whenIdle(); });
    const { body, save_state } = writing.snapshot().projection;
    expect({ text: surface.querySelector("p")!.textContent, body, save_state, failure })
      .toEqual({ text: "Base!", body: "Base!", save_state: "saving", failure: undefined });
  } finally { await act(async () => { root.unmount(); }); writing.close(); host.remove(); await test.close();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: previousAct }); }
});
