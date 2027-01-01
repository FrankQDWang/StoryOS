import { beforeAll } from "vitest";

import { deleteJournal } from "../browser-source/scenario.ts";

// The page always has a network, also when the computer loses its network during a test (#2762). A test can still send
// its own event, which is not trusted, and change `onLine`.
Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
for (const type of ["online", "offline"]) {
  addEventListener(type, (event) => {
    if (event.isTrusted) event.stopImmediatePropagation();
  }, { capture: true });
}

/**
 * Clears the shared page state before each browser-source test file.
 *
 * The browser-source files of one lane run in one browser page. Each file gets a new frame, but the
 * frames have one origin, so they share Web Storage and IndexedDB. The product keeps
 * state there, for example the active Editor Session key and the Local Edit Journal. A
 * file that leaves this state can change the path of a later file, and the default file
 * order changes between runs. This reset is a safety net: each test still sets and
 * removes the state that it uses.
 */
beforeAll(async () => {
  sessionStorage.clear();
  localStorage.clear();
  for (const { name } of await indexedDB.databases()) {
    if (name !== undefined) await deleteJournal(name);
  }
});
