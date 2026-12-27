import { expect, onTestFinished } from "vitest";

import { projectEditLock } from "../../src/project-edit-lock.ts";

/** Another tab (an iframe) takes the edit of the Project, as after a click on 在这里编辑. It gives the end of that tab. */
export async function editInOtherTab(projectId: string): Promise<() => void> {
  const frame = document.createElement("iframe");
  // A test that fails leaves no lock to the next one.
  onTestFinished(() => { frame.remove(); });
  // Outside the body, which the open of a page in a test replaces.
  document.documentElement.append(frame);
  await new Promise<void>((held) => {
    frame.contentWindow!.navigator.locks.request(projectEditLock(projectId), { steal: true }, () => {
      held();
      return new Promise<never>(() => {});
    }).catch(() => {});
  });
  return () => { frame.remove(); };
}

/** A request with no network fails with the `TypeError` of its own tab. */
const fetchOf = (tab: Window & typeof globalThis, fetchImpl: typeof fetch): typeof fetch => (input, init) =>
  fetchImpl(input, init).catch((error: unknown) => {
    throw error instanceof TypeError ? new tab.TypeError(error.message) : error;
  });

/** Opens the Project in a second tab: a frame that runs the page with its own modules, in the same browser. */
export async function openSecondTab(fetchImpl: typeof fetch) {
  const frame = document.createElement("iframe");
  onTestFinished(() => { frame.remove(); });
  frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%";
  document.documentElement.append(frame);
  const tab = frame.contentWindow! as Window & typeof globalThis;
  // The test runner changes each dynamic import of a module that it serves.
  Object.assign(tab, { fetchImpl: fetchOf(tab, fetchImpl), __vitest_browser_runner__: { wrapDynamicImport: (load: () => unknown) => load() } });
  const script = tab.document.createElement("script");
  script.type = "module";
  script.src = new URL("./second-tab.ts", import.meta.url).href;
  tab.document.head.append(script);
  const find = <Item extends HTMLElement>(selector: string) => tab.document.querySelector<Item>(selector);
  await expect.poll(() => find("[data-edit-here]:not(:disabled)"), { timeout: 10_000 }).not.toBeNull();
  return { tab, find, close: () => { frame.remove(); } };
}
