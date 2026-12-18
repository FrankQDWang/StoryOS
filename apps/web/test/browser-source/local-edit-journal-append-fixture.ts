import type { FirstLine } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { openEditorWorkspace } from "../../src/editor-session.ts";
import type { ReplaceSelectionEdit } from "../../src/editor-types.ts";
import {
  OWNER,
  PROJECT,
  SESSION,
  closeTrackedDatabases,
  createBrowserScenario,
  deleteJournal,
  jsonResponse,
  requireEditorReady,
  trackDatabase,
} from "./scenario.ts";

export const FIRST_APPEND_EDIT: ReplaceSelectionEdit = {
  from: 4,
  to: 4,
  text: "!",
  resultingBody: "Base!",
  inputOrigin: "typing",
  undoGroupId: "018f0000-0000-7001-8000-000000000040",
  createdAt: "2026-08-15T08:00:00.000Z",
};

export const SECOND_APPEND_EDIT: ReplaceSelectionEdit = {
  from: 5,
  to: 5,
  text: "?",
  resultingBody: "Base!?",
  inputOrigin: "typing",
  undoGroupId: "018f0000-0000-7001-8000-000000000040",
  createdAt: "2026-08-15T08:00:00.001Z",
};

export function withDigest(
  cryptoImpl: Crypto,
  digest: SubtleCrypto["digest"],
): Crypto {
  const subtle = new Proxy(cryptoImpl.subtle, {
    get(target, property) {
      if (property === "digest") return digest;
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return new Proxy(cryptoImpl, {
    get(target, property) {
      if (property === "subtle") return subtle;
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export function createPausedDigestCrypto(cryptoImpl: Crypto) {
  let releaseDigest!: () => void;
  let reachedDigest!: () => void;
  const release = new Promise<void>((resolve) => { releaseDigest = resolve; });
  const reached = new Promise<void>((resolve) => { reachedDigest = resolve; });
  let shouldPause = true;
  const digest: SubtleCrypto["digest"] = async (algorithm, data) => {
    if (shouldPause) {
      shouldPause = false;
      reachedDigest();
      await release;
    }
    return cryptoImpl.subtle.digest(algorithm, data);
  };
  return { cryptoImpl: withDigest(cryptoImpl, digest), reached, release: releaseDigest };
}

/**
 * A crypto whose `pauseNext` holds a later digest until its release, and whose `failNext` refuses the next digest.
 * Other digests run at once. `count` gives the number of digests.
 */
export function createPausableDigestCrypto(cryptoImpl: Crypto) {
  let pause: { after: number; reached: () => void; release: Promise<void> } | undefined;
  let failure = false;
  let count = 0;
  const digest: SubtleCrypto["digest"] = async (algorithm, data) => {
    count += 1;
    if (failure) {
      failure = false;
      throw new Error("digest failed");
    }
    const current = pause;
    if (current !== undefined && current.after > 0) current.after -= 1;
    else if (current !== undefined) {
      pause = undefined;
      current.reached();
      await current.release;
    }
    return cryptoImpl.subtle.digest(algorithm, data);
  };
  return {
    cryptoImpl: withDigest(cryptoImpl, digest),
    count: () => count,
    /** Holds the digest that comes after the next `after` digests. */
    pauseNext(after = 0) {
      let reached!: () => void;
      let release!: () => void;
      const reachedDigest = new Promise<void>((resolve) => { reached = resolve; });
      pause = { after, reached, release: new Promise<void>((resolve) => { release = resolve; }) };
      return { reached: reachedDigest, release };
    },
    failNext() { failure = true; },
  };
}

/** Holds a store of the Journal `name` with a readwrite transaction of a second connection until the release. */
export async function holdJournalStore(name: string, storeName: string) {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onsuccess = () => { resolve(request.result); };
    request.onerror = () => { reject(request.error ?? new Error("no Journal")); };
  });
  const transaction = database.transaction(storeName, "readwrite");
  const store = transaction.objectStore(storeName);
  let held = true;
  let count: number | undefined;
  // A transaction with no open request commits, so the hold keeps one read open until the release.
  const keep = () => {
    const request = store.count();
    request.onsuccess = () => {
      count = request.result;
      if (held) keep();
    };
  };
  keep();
  const ended = new Promise<void>((resolve) => { transaction.oncomplete = () => { resolve(); }; });
  return {
    count: () => count,
    async release() {
      if (!held) return;
      held = false;
      await ended;
      database.close();
    },
  };
}

export function withDigestBudget(cryptoImpl: Crypto, remaining: number): Crypto {
  const digest: SubtleCrypto["digest"] = async (algorithm, data) => {
    if (remaining === 0) {
      throw new Error("unexpected Journal digest after validated append");
    }
    remaining -= 1;
    return cryptoImpl.subtle.digest(algorithm, data);
  };
  return withDigest(cryptoImpl, digest);
}

/** Opens a workspace of the scenario. The one Block of the base has the first line `firstLine` when the test gives it. */
export async function openJournalAppendTestWorkspace(firstLine?: FirstLine) {
  const scenario = createBrowserScenario();
  if (firstLine !== undefined) {
    const revision = scenario.chapter.chapter.current_revision;
    const withValue = { ...revision, blocks: revision.blocks.map((block) => ({ ...block, first_line: firstLine })) };
    scenario.chapter.chapter.current_revision = withValue;
    scenario.session.base_snapshot.materialized_revision = withValue;
  }
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path.endsWith("/anti-forgery-challenges")) {
      return jsonResponse({
        nonce: "a".repeat(64),
        expires_at: "2026-08-13T08:05:00.000Z",
        limit_profile_revision: "storyos.foundation.absolute.v1",
      });
    }
    if (path.endsWith("/editor-sessions")) return jsonResponse(scenario.session);
    if (path.endsWith(`/editor-sessions/${SESSION}`)) {
      return jsonResponse({
        ...scenario.session,
        schema_id: "storyos.query.editor-session.response.v2",
      });
    }
    throw new Error(`unexpected fetch ${init?.method ?? "GET"} ${path}`);
  };
  const openDatabases = new Set<IDBDatabase>();
  await deleteJournal(scenario.journalName);
  async function open() {
    const workspace = await openEditorWorkspace({
      baseUrl: location.origin,
      project: scenario.project,
      chapter: scenario.chapter,
      profile: scenario.profile,
      fetchImpl,
      indexedDBImpl: indexedDB,
      cryptoImpl: crypto,
    });
    requireEditorReady(workspace);
    trackDatabase(workspace.database, openDatabases);
    return workspace;
  }
  const workspace = await open();
  return {
    workspace,
    reopen: open,
    async close() {
      closeTrackedDatabases(openDatabases);
      sessionStorage.removeItem(`active_session:${OWNER}:${PROJECT}`);
      await deleteJournal(scenario.journalName);
    },
  };
}
