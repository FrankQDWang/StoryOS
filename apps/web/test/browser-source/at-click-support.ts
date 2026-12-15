// Support of the tests of an action that shows at the click (ADR 0123).

/**
 * `fetchImpl` with each request whose path `holds` names held until `release`. The request goes out after it, and
 * `release` ends the hold for each later request.
 */
export function heldRequests(fetchImpl: typeof fetch,
  holds: (path: string, method: string) => boolean = (path) => path.endsWith("/anti-forgery-challenges")) {
  const waiting: (() => void)[] = [];
  let holding = true;
  const held: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (holding && holds(path, method)) await new Promise<void>((resolve) => { waiting.push(resolve); });
    return fetchImpl(input, init);
  };
  return { fetchImpl: held, held: () => waiting.length,
    release: () => { holding = false; for (const resolve of waiting.splice(0)) resolve(); } };
}

/**
 * Records the value of `read` at each change of the page from now: each value that differs from the value before it.
 * `stop` ends the record and gives the values.
 */
export function recordPages<T>(read: () => T) {
  const values: (string | undefined)[] = [JSON.stringify(read())];
  const observer = new MutationObserver(() => {
    const now = JSON.stringify(read());
    if (values.at(-1) !== now) values.push(now);
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  return { stop: (): T[] => {
    observer.disconnect();
    const now = JSON.stringify(read());
    if (values.at(-1) !== now) values.push(now);
    return values.map((value) => (value === undefined ? undefined : JSON.parse(value)) as T);
  } };
}
