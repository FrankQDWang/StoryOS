import { expect, it } from "vitest";
import { act, createElement, useLayoutEffect, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";

import { freezeOneIntentSubmission, submitOnePendingAuthorEdit } from "../../src/author-edit-submission.ts";
import { appendAuthorEdit } from "../../src/editor-session.ts";
import { createEditorSessionWritingController } from "../../src/editor-session-writing.ts";
import { readJournalSnapshot, rebuildPendingProjection } from "../../src/local-edit-journal.ts";
import { captureManuscriptChange, paragraphsFromPlainTextReplacement, type ManuscriptParagraph }
  from "../../src/manuscript-doc.ts";
import {
  FIRST_APPEND_EDIT,
  SECOND_APPEND_EDIT,
  openJournalAppendTestWorkspace,
  withDigestBudget,
} from "./local-edit-journal-append-fixture.ts";
import { BLOCK, createAppliedAuthorEditResponse, jsonResponse, requireDigestValue } from "./scenario.ts";

it("returns the valid append projection without a second Journal reconstruction", async () => {
  const test = await openJournalAppendTestWorkspace();
  try {
    await appendAuthorEdit(test.workspace, FIRST_APPEND_EDIT);
    test.workspace.cryptoImpl = withDigestBudget(crypto, 2);

    const projection = await appendAuthorEdit(test.workspace, SECOND_APPEND_EDIT);
    test.workspace.cryptoImpl = crypto;

    expect(projection).toEqual({
      body: "Base!?",
      blocks: [{
        ...test.workspace.session.base_snapshot.materialized_revision.blocks[0]!,
        text: "Base!?",
      }],
      save_state: "saving",
      unsettled_intent_count: 2,
      chapter_text_unsettled: true,
      authoritative_revision_id:
        test.workspace.session.base_snapshot.authoritative_head_revision_id,
    });
    expect(await rebuildPendingProjection(test.workspace)).toEqual(projection);
  } finally {
    test.workspace.cryptoImpl = crypto;
    await test.close();
  }
});

it("rebuilds a unit of join, replace, and retype (删除段落 on the first Block) after a reload before the save", async () => {
  const test = await openJournalAppendTestWorkspace();
  const second = "018f0000-0000-7001-8000-0000000023f1";
  const group = { inputOrigin: "deletion" as const, undoGroupId: "018f0000-0000-7001-8000-0000000023f2" };
  const append = async (previous: ManuscriptParagraph[], next: ManuscriptParagraph[], createdAt: string) => {
    const edit = captureManuscriptChange(previous, next)!;
    return appendAuthorEdit(test.workspace, { ...edit, ...group, createdAt });
  };
  try {
    const base: ManuscriptParagraph[] = [{ manuscript_block_id: BLOCK, block_kind: "paragraph", text: "Base" }];
    const split: ManuscriptParagraph[] = [{ ...base[0]!, text: "Ba" },
      { manuscript_block_id: second, block_kind: "paragraph", text: "se" }];
    const heading: ManuscriptParagraph[] = [{ ...split[0]!, block_kind: "heading" }, split[1]!];
    const deleted: ManuscriptParagraph[] = [{ manuscript_block_id: BLOCK, block_kind: "paragraph", text: "se" }];
    await append(base, split, "2026-08-15T08:00:00.000Z");
    await append(split, heading, "2026-08-15T08:00:00.001Z");
    const unit = captureManuscriptChange(heading, deleted);
    const projection = await append(heading, deleted, "2026-08-15T08:00:00.002Z");
    const reopened = await test.reopen();
    expect({ unit: unit?.kind === "contiguous_replacement" ? unit.primitives.map((primitive) => primitive.kind) : [],
      appended: projection.blocks, rebuilt: (await rebuildPendingProjection(reopened)).blocks }).toEqual({
      unit: ["join_blocks", "replace_block_selection", "retype_block"], appended: deleted, rebuilt: deleted });
  } finally {
    await test.close();
  }
});

it("keeps the first line of a first-line edit over the first line of the base after a reload before the save",
  async () => {
    const test = await openJournalAppendTestWorkspace("indented");
    try {
      const base = test.workspace.session.base_snapshot.materialized_revision.blocks as ManuscriptParagraph[];
      const flush: ManuscriptParagraph[] = [{ ...base[0]!, first_line: "flush" }];
      // A first-line edit is a hard boundary: it has its own group, and the editor freezes it at once.
      const projection = await appendAuthorEdit(test.workspace, { ...captureManuscriptChange(base, flush)!,
        inputOrigin: "set_first_line", undoGroupId: "018f0000-0000-7001-8000-0000002365e1",
        createdAt: "2026-08-15T08:00:00.000Z" });
      const group = await freezeOneIntentSubmission(test.workspace, crypto);
      const reopened = await test.reopen();
      expect({ base: base[0]!.first_line, appended: projection.blocks, group: group.ordered_coverage.length,
        rebuilt: (await rebuildPendingProjection(reopened)).blocks }).toEqual({ base: "indented", appended: flush,
        group: 1, rebuilt: flush });
    } finally {
      await test.close();
    }
  });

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
    let commandDigest: ReturnType<typeof requireDigestValue> | undefined;
    const fetchImpl: typeof fetch = async (_input, init) => {
      const request = JSON.parse(String(init?.body));
      if (request.canonical_command_digest !== undefined) {
        commandDigest = requireDigestValue(request.canonical_command_digest, "command digest");
        return jsonResponse({ nonce: "a".repeat(64), expires_at: "2099-08-13T08:05:00.000Z",
          limit_profile_revision: "storyos.foundation.absolute.v1" });
      }
      sent.push(request.author_edit_units.map((unit: { normalized_primitives: unknown }) => unit.normalized_primitives));
      const answer = createAppliedAuthorEditResponse({ request, body: revision.body, blocks: [cleared],
        authoritativeRevisionId: revision.revision_id, commandDigest: commandDigest!,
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

// #2382: a paste of a line break and a line at the end of the paragraph keeps the text of the first Block.
it("stores a paste that makes a new paragraph after the text of a paragraph as one record, and rebuilds it after a "
  + "reload", async () => {
  const test = await openJournalAppendTestWorkspace();
  const added = "018f0000-0000-7001-8000-0000000023f3";
  const undoGroupId = "018f0000-0000-7001-8000-0000000023f4";
  try {
    const base: ManuscriptParagraph[] = [{ manuscript_block_id: BLOCK, block_kind: "paragraph", text: "Base" }];
    const pasted = paragraphsFromPlainTextReplacement(base, 0, 4, 0, 4, "\n二", () => added)!;
    const edit = captureManuscriptChange(base, pasted)!;
    const projection = await appendAuthorEdit(test.workspace, { ...edit, inputOrigin: "paste", undoGroupId,
      createdAt: "2026-08-15T08:00:00.000Z" });
    const reopened = await test.reopen();
    const records = (await readJournalSnapshot(reopened)).records;
    const stored = [base[0], { manuscript_block_id: added, block_kind: "paragraph", text: "二" }];
    const unit = [{ kind: "replace_block_selection", manuscript_block_id: BLOCK, from: 4, to: 4, text: "二" },
      { kind: "split_block", manuscript_block_id: BLOCK, offset: 4, new_manuscript_block_id: added }];
    expect({ unit: edit.kind === "contiguous_replacement" ? edit.primitives : [], appended: projection.blocks,
      rebuilt: (await rebuildPendingProjection(reopened)).blocks,
      records: records.map((record) => [record.input_origin, record.undo_group_binding,
        record.author_edit_unit?.normalized_primitives]) }).toEqual({ unit, appended: stored, rebuilt: stored,
      records: [["paste", { kind: "direct_author_input", undo_group_id: undoGroupId }, unit]] });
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

// #2382: Enter over a selection from the end of a paragraph into the next one gives a join, a replacement, and a split.
it("stores Enter over a selection from the end of a paragraph into the next one as a split, "
  + "and the next letter after it in the same save, because both wait behind a request", async () => {
  const test = await openJournalAppendTestWorkspace();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const { ManuscriptEditor } = await import("../../src/manuscript-editor.tsx");
  const { applyTrustedInput } = await import("../support/browser-command-client.ts");
  const { userEvent } = await import("vitest/browser");
  let failure: unknown;
  const writing = createEditorSessionWritingController({ workspace: test.workspace, baseUrl: location.origin,
    fetchImpl: () => new Promise<Response>(() => {}), onFailure: (error) => { failure = error; } });
  const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  try {
    function View() {
      const { projection } = useSyncExternalStore(writing.subscribe, writing.snapshot);
      return createElement(ManuscriptEditor, { blocks: projection.blocks, editable: true, writing });
    }
    await act(async () => { root.render(createElement(View)); });
    const surface = host.querySelector<HTMLElement>("[data-manuscript-editor]")!;
    const place = async (from: [number, number], to = from) => {
      surface.focus();
      const text = (index: number) => surface.querySelectorAll(":scope > p")[index]!.firstChild!;
      window.getSelection()!.setBaseAndExtent(text(from[0]), from[1], text(to[0]), to[1]);
      document.dispatchEvent(new Event("selectionchange"));
      await new Promise(requestAnimationFrame);
    };
    await place([0, 2]);
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => [...surface.querySelectorAll("p")].map((block) => block.textContent)).toEqual(["Ba", "se"]);
    const split = surface.querySelectorAll(":scope > p")[1]!.getAttribute("data-id");
    // From the end of "Ba" to after the "s" of "se".
    await place([0, 2], [1, 1]);
    await userEvent.keyboard("{Enter}");
    await applyTrustedInput({ operation: "insert_text", text: "x" });
    await expect.poll(() => [...surface.querySelectorAll("p")].map((block) => block.textContent)).toEqual(["Ba", "xe"]);
    const ids = [...surface.querySelectorAll("p")].map((block) => block.getAttribute("data-id"));
    await expect.poll(async () => (await readJournalSnapshot(test.workspace)).records.length).toBe(3);
    const records = (await readJournalSnapshot(test.workspace)).records;
    const groups = records.map((record) => record.undo_group_binding.undo_group_id);
    expect({ records: records.map((record) => [record.input_origin, record.author_edit_unit?.normalized_primitives]),
      groups: new Set(groups).size, failure }).toEqual({ records: [
      ["split_block", [{ kind: "split_block", manuscript_block_id: BLOCK, offset: 2, new_manuscript_block_id: split }]],
      ["split_block", [
        { kind: "join_blocks", left_manuscript_block_id: BLOCK, right_manuscript_block_id: split },
        { kind: "replace_block_selection", manuscript_block_id: BLOCK, from: 2, to: 3, text: "" },
        { kind: "split_block", manuscript_block_id: BLOCK, offset: 2, new_manuscript_block_id: ids[1] }]],
      ["typing", [{ kind: "replace_block_selection", manuscript_block_id: ids[1], from: 0, to: 0, text: "x" }]]],
    groups: 2, failure: undefined });
  } finally { await act(async () => { root.unmount(); }); writing.close(); host.remove(); await test.close();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: previousAct }); }
});

// ADR 0126: a first-line change is its own group, and the next letter starts a later one. One replay of the Journal
// after a reload gives the text and the first line.
it("rebuilds a first-line change and the typing after it in one replay after a reload", async () => {
  const test = await openJournalAppendTestWorkspace();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const { ManuscriptEditor } = await import("../../src/manuscript-editor.tsx");
  const { applyTrustedInput } = await import("../support/browser-command-client.ts");
  const { userEvent } = await import("vitest/browser");
  let failure: unknown;
  const writing = createEditorSessionWritingController({ workspace: test.workspace, baseUrl: location.origin,
    fetchImpl: () => new Promise<Response>(() => {}), onFailure: (error) => { failure = error; } });
  const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  try {
    function View() {
      const { projection } = useSyncExternalStore(writing.subscribe, writing.snapshot);
      return createElement(ManuscriptEditor, { blocks: projection.blocks, editable: true, writing });
    }
    await act(async () => { root.render(createElement(View)); });
    const surface = host.querySelector<HTMLElement>("[data-manuscript-editor]")!;
    surface.focus();
    const text = surface.querySelector("p")!.firstChild!;
    window.getSelection()!.setBaseAndExtent(text, 0, text, 0);
    document.dispatchEvent(new Event("selectionchange"));
    await new Promise(requestAnimationFrame);
    await userEvent.keyboard("{Backspace}");
    await applyTrustedInput({ operation: "insert_text", text: "x" });
    await expect.poll(async () => (await readJournalSnapshot(test.workspace)).records.length).toBe(2);
    const records = (await readJournalSnapshot(test.workspace)).records;
    const reopened = await test.reopen();
    expect({ records: records.map((record) => [record.input_origin, record.author_edit_unit?.normalized_primitives]),
      groups: new Set(records.map((record) => record.undo_group_binding.undo_group_id)).size,
      rebuilt: (await rebuildPendingProjection(reopened)).blocks, failure }).toEqual({ records: [
      ["set_first_line", [{ kind: "set_first_line", manuscript_block_id: BLOCK, first_line: "flush" }]],
      ["typing", [{ kind: "replace_block_selection", manuscript_block_id: BLOCK, from: 0, to: 0, text: "x" }]]],
    groups: 2, rebuilt: [{ manuscript_block_id: BLOCK, block_kind: "paragraph", text: "xBase", first_line: "flush" }],
    failure: undefined });
  } finally { await act(async () => { root.unmount(); }); writing.close(); host.remove(); await test.close();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: previousAct }); }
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
  const { readJournalSnapshot } = await import("../../src/local-edit-journal.ts");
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
    expect((await readJournalSnapshot(test.workspace)).records).toEqual([]);
    expect(requests).toBe(0);
    await applyImeComposition({ operation: "cancel" });
    // A cancelled composition restores the start selection.
    await expect.poll(() => window.getSelection()!.toString()).toBe(selected);
    await expect.poll(() => writing.hasIncompleteInput()).toBe(false);
    expect((await readJournalSnapshot(test.workspace)).records).toEqual([]);
    expect(requests).toBe(0);
    select();
    await applyImeComposition({ text: "provisional", replacementStart: 1, replacementEnd: 8, selectionStart: 11, selectionEnd: 11 });
    expect((await readJournalSnapshot(test.workspace)).records).toEqual([]);
    await applyTrustedInput({ operation: "insert_text", text: "Complete 中文" });
    await expect.poll(() => host.querySelector("[data-proposal-input-refused]")?.textContent)
      .toBe("请先接受或拒绝。");
    expect({ records: (await readJournalSnapshot(test.workspace)).records, requests, incomplete: writing.hasIncompleteInput(),
      chapter: surface.querySelector("p")!.textContent, candidate: surface.querySelector(".block-proposal-text")!.textContent,
      failure }).toEqual({ records: [], requests: 0, incomplete: false, chapter: "Base", candidate: "Old",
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
    if (path.endsWith("/anti-forgery-challenges")) return Response.json({ nonce: "a".repeat(64),
      expires_at: new Date(Date.now() + 60_000).toISOString(), limit_profile_revision: "storyos.foundation.absolute.v1" });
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
    expect((await rebuildPendingProjection(test.workspace)).body).toBe("Base!?");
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
    if (path.endsWith("/anti-forgery-challenges")) return Response.json({ nonce: "a".repeat(64),
      expires_at: new Date(Date.now() + 60_000).toISOString(), limit_profile_revision: "storyos.foundation.absolute.v1" });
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


it("keeps author input when a Journal projection read before that input completes after it", async () => {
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
    const journal = await rebuildPendingProjection(test.workspace);
    expect({ text: surface.querySelector("p")!.textContent, installed: writing.snapshot().projection, failure })
      .toEqual({ text: "Base!", installed: journal, failure: undefined });
    expect(journal.save_state).toBe("saving");
  } finally { await act(async () => { root.unmount(); }); writing.close(); host.remove(); await test.close();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: previousAct }); }
});


it("shows a changed Journal projection before its install completes", async () => {
  const test = await openJournalAppendTestWorkspace();
  const { ManuscriptEditor } = await import("../../src/manuscript-editor.tsx");
  const { submitOnePendingAuthorEdit } = await import("../../src/author-edit-submission.ts");
  const { createBrowserScenario, createAppliedAuthorEditResponse } = await import("./scenario.ts");
  const { digestApplyAuthorEdit } = await import("../../../../generated/typescript/storyos-public-release-1/client.mjs");
  const scenario = createBrowserScenario();
  let canonical = { ...scenario.session, schema_id: "storyos.query.editor-session.response.v2" };
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = String(input);
    if (path.endsWith("/anti-forgery-challenges")) return Response.json({ nonce: "a".repeat(64),
      expires_at: new Date(Date.now() + 60_000).toISOString(), limit_profile_revision: "storyos.foundation.absolute.v1" });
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
    return Response.json(response);
  };
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  let failure: unknown;
  const writing = createEditorSessionWritingController({ workspace: test.workspace, baseUrl: location.origin, fetchImpl,
    onFailure: (error) => { failure = error; } });
  function View() {
    const { projection } = useSyncExternalStore(writing.subscribe, writing.snapshot);
    return createElement(ManuscriptEditor, { blocks: projection.blocks, editable: true, writing });
  }
  const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  try {
    await act(async () => { root.render(createElement(View)); });
    const surface = host.querySelector<HTMLElement>("[data-manuscript-editor]")!;
    // An Author Edit settles outside the editor.
    await appendAuthorEdit(test.workspace, FIRST_APPEND_EDIT);
    const settled = await submitOnePendingAuthorEdit({ workspace: test.workspace, baseUrl: location.origin, fetchImpl });
    let shown: string | null = null;
    await act(async () => {
      await writing.refresh();
      shown = surface.querySelector("p")!.textContent;
    });
    expect({ shown, installed: writing.snapshot().projection, failure })
      .toEqual({ shown: "Base!", installed: settled, failure: undefined });
  } finally { await act(async () => { root.unmount(); }); writing.close(); host.remove(); await test.close();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: previousAct }); }
});

// ADR 0136: a record joins the open run of its group only when one Author Edit can have the run with it. Two small
// records go as one group. A second record of 300,000 quotes, 600 KB in JSON, waits until the group of the first one
// settles. While a group is in flight, each such record starts its own chain, so each later group fits.
it.each([
  { name: "two small records", text: "a", inFlight: false, held: false, chains: [2] },
  { name: "two large records", text: "\"".repeat(300_000), inFlight: false, held: true, chains: [1] },
  { name: "two large follower records", text: "\"".repeat(300_000), inFlight: true, held: false,
    chains: [1, 1, 1] },
])("puts '$name' of one undo group in runs that one Author Edit can have", async ({ text, inFlight, held, chains }) => {
  const test = await openJournalAppendTestWorkspace();
  const { freezeOneIntentSubmission } = await import("../../src/author-edit-submission.ts");
  const undoGroupId = "018f0000-0000-7001-8000-0000000023f6";
  try {
    let blocks: ManuscriptParagraph[] = [{ manuscript_block_id: BLOCK, block_kind: "paragraph", text: "Base" }];
    const type = async (typed: string, createdAt: string) => {
      const next = [{ ...blocks[0]!, text: `${blocks[0]!.text}${typed}` }];
      await appendAuthorEdit(test.workspace, { ...captureManuscriptChange(blocks, next)!, inputOrigin: "typing",
        undoGroupId, createdAt });
      blocks = next;
    };
    if (inFlight) {
      await type("!", "2026-08-15T08:00:00.000Z");
      await freezeOneIntentSubmission(test.workspace);
    }
    await type(text, "2026-08-15T08:00:00.100Z");
    const second = await type(text, "2026-08-15T08:00:00.200Z").then(() => false, (error: Error) => error.message);
    const snapshot = await readJournalSnapshot(test.workspace);
    expect({ held: second, chains: snapshot.payloadChains.map((chain) => chain.ordered_patch_refs.length) })
      .toEqual({ held: held && "Local Edit Journal requires prior group settlement", chains });
  } finally {
    await test.close();
  }
});
