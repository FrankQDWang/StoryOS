// ADR 0107: one Editor Session is open in one tab.

/**
 * The name of the Web Lock of an Editor Session. The tab that has the Session open holds it, so that no other open tab
 * opens that Session.
 */
export function editorSessionLock(editorSessionId: string): string {
  return `storyos-editor-session:${editorSessionId}`;
}

// The Editor Sessions whose lock this page holds, and the end of each lock.
const heldSessions = new Map<string, () => void>();

/**
 * Takes the lock of an Editor Session for this page. It is false when another page holds the lock: the browser command
 * "Duplicate tab" copies `sessionStorage`, and two pages of one Editor Session would freeze and settle the Journal
 * records of each other.
 */
export async function lockEditorSession(editorSessionId: string): Promise<boolean> {
  const locks = globalThis.navigator?.locks;
  if (heldSessions.has(editorSessionId) || locks === undefined) return true;
  return new Promise<boolean>((resolve, reject) => {
    locks.request(editorSessionLock(editorSessionId), { ifAvailable: true }, (lock) => {
      if (lock === null) {
        resolve(false);
        return undefined;
      }
      return new Promise<void>((release) => {
        heldSessions.set(editorSessionId, release);
        resolve(true);
      });
    }).catch(reject);
  });
}

/** Tells if this page holds the lock of the Editor Session `editorSessionId`: an editor of this page has it open. */
export function holdsEditorSessionLock(editorSessionId: string): boolean {
  return heldSessions.has(editorSessionId);
}

/** Ends the lock of each Editor Session of this page other than `editorSessionId`, after `sessionStorage` names it. */
export function releaseEarlierEditorSessions(editorSessionId: string): void {
  for (const [held, release] of heldSessions) {
    if (held === editorSessionId) continue;
    heldSessions.delete(held);
    release();
  }
}

/** Ends the lock of the Editor Session `editorSessionId` of this page, when this page has it. */
export function releaseEditorSession(editorSessionId: string): void {
  const release = heldSessions.get(editorSessionId);
  if (release === undefined) return;
  heldSessions.delete(editorSessionId);
  release();
}

// The client id of this page in `navigator.locks.query()`, which a lock with a random name gives.
let ownClientId: Promise<string | undefined> | undefined;

function clientIdOfPage(locks: LockManager): Promise<string | undefined> {
  ownClientId ??= new Promise<string | undefined>((resolve) => {
    const name = `storyos-client:${crypto.randomUUID()}`;
    void locks.request(name, async () => {
      resolve((await locks.query()).held?.find((lock) => lock.name === name)?.clientId);
    }).catch(() => resolve(undefined));
  }).then((clientId) => {
    // A failed answer is not kept, so the next load asks again.
    if (clientId === undefined) ownClientId = undefined;
    return clientId;
  });
  return ownClientId;
}

/**
 * Takes the lock of the stored Editor Session of a load (ADR 0122). When the scan of a new tab holds the lock in the mode
 * `shared` (`lockSessionForScan`), the load waits for the end of the scan. It is false at once when a page holds the
 * lock `exclusive`, or when the request of another page is before it in the queue: two pages of one Session, as after
 * "Duplicate tab", never both wait.
 */
export async function lockStoredEditorSession(editorSessionId: string): Promise<boolean> {
  const locks = globalThis.navigator?.locks;
  if (await lockEditorSession(editorSessionId) || locks === undefined) return true;
  const name = editorSessionLock(editorSessionId);
  const own = await clientIdOfPage(locks);
  const stop = new AbortController();
  let granted = false;
  return new Promise<boolean>((resolve, reject) => {
    locks.request(name, { signal: stop.signal }, () => {
      granted = true;
      return new Promise<void>((release) => {
        heldSessions.set(editorSessionId, release);
        resolve(true);
      });
    }).catch((error: unknown) => stop.signal.aborted ? resolve(false) : reject(error));
    // The request is in the queue now, so no later exclusive request comes before it.
    void locks.query().then((state) => {
      if (granted) return;
      const exclusive = (lock: LockInfo) => lock.name === name && lock.mode === "exclusive";
      const queue = (state.pending ?? []).filter(exclusive);
      // An abort after the grant changes nothing.
      if (own === undefined || (state.held ?? []).some(exclusive)
        || queue.findIndex((lock) => lock.clientId === own) !== 0) stop.abort();
    }, () => stop.abort());
  });
}

/**
 * Takes the lock of an Editor Session in the mode `shared` for the scan of the partitions of closed tabs. It
 * gives the end of the lock, or undefined when another page holds the lock `exclusive` or waits for it.
 */
export async function lockSessionForScan(editorSessionId: string): Promise<(() => void) | undefined> {
  const locks = globalThis.navigator?.locks;
  if (locks === undefined) return undefined;
  return new Promise<(() => void) | undefined>((resolve, reject) => {
    locks.request(editorSessionLock(editorSessionId), { mode: "shared", ifAvailable: true }, (lock) => {
      if (lock === null) {
        resolve(undefined);
        return undefined;
      }
      return new Promise<void>((release) => resolve(release));
    }).catch(reject);
  });
}
