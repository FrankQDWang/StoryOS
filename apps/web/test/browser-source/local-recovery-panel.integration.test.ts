import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { LocalRecoveryPanel } from "../../src/local-recovery-panel.tsx";
import { openEditorWorkspace, appendAuthorEdit, rebuildPendingProjection, submitOnePendingAuthorEdit } from "../../src/editor-session.ts";
import { candidateTextsFromJournal, readJournalSnapshot, validateJournalSnapshot } from "../../src/local-edit-journal.ts";
import { readLocalRecovery } from "../../src/local-edit-recovery.ts";
import { validateRecoveryDispositions } from "../../src/local-recovery-record.ts";
import { BLOCK, OWNER, PROJECT, SESSION, createBrowserScenario, deleteJournal, jsonResponse, requireEditorReady } from "./scenario.ts";

it.each(["multi_block", "candidate"] as const)("keeps complete %s recovery visible through Copy, explicit continuation and reload", async (kind) => {
  const scenario = createBrowserScenario();
  const target = { proposal_id: "018f0000-0000-7001-8000-000000000101", operation_id: "018f0000-0000-7001-8000-000000000102",
    revision_id: "018f0000-0000-7001-8000-000000000103", manuscript_block_id: BLOCK };
  if (kind === "multi_block") {
    const revision = { ...scenario.chapter.chapter.current_revision, body: "Base\nSecond", blocks: [
      { manuscript_block_id: BLOCK, block_kind: "paragraph" as const, text: "Base" },
      { manuscript_block_id: "018f0000-0000-7001-8000-0000000000b2", block_kind: "paragraph" as const, text: "Second" },
    ] };
    scenario.chapter.chapter.current_revision = revision;
    scenario.session.base_snapshot.materialized_revision = revision;
    scenario.session.base_snapshot.materialized_payload_digest.value_hex_lowercase = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(revision.body)))].map((n) => n.toString(16).padStart(2, "0")).join("");
  }
  let posts = 0;
  const fetchImpl: typeof fetch = async (input) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path.endsWith("/anti-forgery-challenges")) return jsonResponse({ nonce: "a".repeat(64), expires_at: "2026-12-13T08:05:00.000Z", limit_profile_revision: "storyos.foundation.absolute.v1" });
    if (path.endsWith("/editor-sessions")) return jsonResponse(scenario.session);
    if (path.endsWith(`/editor-sessions/${SESSION}`)) return jsonResponse({ ...scenario.session, schema_id: "storyos.query.editor-session.response.v2" });
    if (path.endsWith("/manuscript/author-edits")) { posts += 1; throw new Error("Acknowledgement lost"); }
    if (path.includes("/manuscript/author-edit-outcomes/")) return jsonResponse({
      schema_id: "storyos.query.apply-author-edit-outcome.response.v1", correlation_id: "018f0000-0000-7001-8000-000000000082",
      project_scope: scenario.project.project_scope, outcome: { outcome_kind: "requires_reconfirmation",
        command_id: "018f0000-0000-7001-8000-000000000031", author_command_admission_id: "018f0000-0000-7001-8000-000000000032",
        reconfirmation_reason: "direct_edit_intent_unrecoverable" } });
    throw new Error(`Unexpected request ${path}`);
  };
  const open = async () => {
    const state = await openEditorWorkspace({ baseUrl: location.origin,
      project: scenario.project, chapter: scenario.chapter, profile: scenario.profile, fetchImpl });
    requireEditorReady(state); return state;
  };
  await deleteJournal(scenario.journalName);
  let workspace = await open();
  const host = document.createElement("div"); document.body.append(host);
  let root = createRoot(host);
  const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  try {
    if (kind === "candidate") await appendAuthorEdit(workspace, { kind: "candidate_selection", target, expectedProposalHeads: [target.revision_id], priorText: "Candidate", from: 9, to: 9, text: "!", resultingBody: "Candidate!" });
    else await appendAuthorEdit(workspace, { manuscript_block_id: BLOCK, from: 4, to: 4, text: "!", resultingBody: "Base!\nSecond" });
    // Cut after strict local persistence and before the first Author Edit POST.
    workspace.database.close(); workspace = await open();
    expect(posts).toBe(0);
    const before = await validateJournalSnapshot(workspace, await readJournalSnapshot(workspace));
    const completeText = kind === "candidate" ? "Candidate!" : "Base!\nSecond";
    expect(before.bodyBySequence.get(before.records.at(-1)!.local_intent_sequence)).toBe(completeText);
    const projection = await submitOnePendingAuthorEdit({ workspace, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto });
    expect(projection.save_state).toBe("needs_attention");
    let continued = false;
    const render = async () => act(async () => root.render(createElement(LocalRecoveryPanel, { workspace, refreshKey: "0", onContinue: async () => { continued = true; } })));
    await render();
    await expect.poll(() => host.querySelector("[data-local-recovery-text]")?.textContent).toBe(completeText);
    expect(host.textContent).toContain("服务器无法恢复原写入请求");
    await act(async () => host.querySelector<HTMLButtonElement>("[data-local-recovery-copy]")!.click());
    expect(clipboard).toHaveBeenCalledWith(completeText); expect(posts).toBe(1);
    await act(async () => host.querySelector<HTMLButtonElement>("[data-local-recovery-continue]")!.click());
    await expect.poll(() => continued).toBe(true);
    const retained = await readLocalRecovery(workspace);
    expect(retained[0]?.text).toBe(completeText);
    expect([...await candidateTextsFromJournal(workspace)]).toEqual([]);
    expect(await rebuildPendingProjection(workspace)).toMatchObject({ body: scenario.chapter.chapter.current_revision.body, save_state: "saved", unsettled_intent_count: 0 });
    await appendAuthorEdit(workspace, { manuscript_block_id: BLOCK, from: 4, to: 4, text: "+", resultingBody: kind === "candidate" ? "Base+" : "Base+\nSecond" });
    await act(async () => root.unmount());
    workspace.database.close(); workspace = await open(); root = createRoot(host);
    await render();
    await expect.poll(() => host.querySelector("[data-local-recovery-text]")?.textContent).toBe(completeText);
    expect(host.querySelector("[data-local-recovery-continue]")).toBeNull();
    expect(await readLocalRecovery(workspace)).toEqual(retained);
    expect(workspace.openedProjection.body).toBe(kind === "candidate" ? "Base+" : "Base+\nSecond");
    expect(posts).toBe(1);
  } finally {
    await act(async () => root.unmount()); clipboard.mockRestore(); host.remove(); workspace.database.close();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: previousAct });
    sessionStorage.removeItem(`active_session:${OWNER}:${PROJECT}`); await deleteJournal(scenario.journalName);
  }
});

// A retained record whose group left the working set with the collected prefix (#1775). The record keeps the group.
const leftMaterial = { format_version: 1, disposition: "retained_for_manual_reentry",
  group: { journal_submission_group_id: "018f0000-0000-7001-8000-000000000901",
    covered_sequence_range: { first: 1, last: 1 }, ordered_coverage: [{ local_intent_sequence: 1 }],
    settlement: { kind: "outcome_query_requires_reconfirmation" } } };
it.each([
  ["the group left before the boundary", {}, true],
  ["no boundary", { workingBoundary: undefined }, false],
  ["the group is after the boundary", { workingBoundary: { last_sequence: 0 } }, false],
  ["a record of the group is in the working set", { records: [{ local_intent_sequence: 1 }] }, false],
  ["the group is kept two times", { localRecovery: [leftMaterial, leftMaterial] }, false],
  ["another disposition", { localRecovery: [{ ...leftMaterial, disposition: "awaiting_author_choice" }] }, false],
  ["another settlement", { localRecovery: [{ ...leftMaterial,
    group: { ...leftMaterial.group, settlement: { kind: "applied_receipt_settled" } } }] }, false],
] as const)("accepts a retained record whose group is not in the working set only when %s", (_name, change, valid) => {
  const snapshot = { localRecovery: [leftMaterial], groups: [], records: [], payloadChains: [],
    workingBoundary: { last_sequence: 1 },
    bodyBySequence: new Map(), blocksBySequence: new Map(), ...change };
  const validate = () => validateRecoveryDispositions(snapshot as never);
  if (valid) expect(validate).not.toThrow();
  else expect(validate).toThrow("Local recovery record is corrupt");
});
