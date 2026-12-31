import { expect } from "vitest";

const FIELD = 'input[name="manuscript-search-query"]';

/** Opens the search of the tree with its symbol, if it is not open, and gives its field. */
export async function openSearch(root: ParentNode): Promise<HTMLInputElement> {
  const field = () => root.querySelector<HTMLInputElement>(FIELD);
  if (field() === null) root.querySelector<HTMLButtonElement>("[data-search-toggle]")!.click();
  await expect.poll(() => field() !== null).toBe(true);
  return field()!;
}

/** Puts `text` in the search field as one typed change. The search starts after the typing pause. */
export function typeSearch(field: HTMLInputElement, text: string): void {
  const view = field.ownerDocument.defaultView!;
  Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, "value")!.set!.call(field, text);
  field.dispatchEvent(new view.Event("input", { bubbles: true }));
}

/** Opens 逐处查看, if it is not open, and gives the matches in the order of the drawer, also in the form with 换 and 不换. */
export async function showMatches(root: ParentNode): Promise<HTMLElement[]> {
  const rows = () => [...root.querySelectorAll<HTMLElement>("[data-search-match], [data-manuscript-drawer=tree] [data-replacement-place]")];
  if (rows().length === 0) {
    await expect.poll(() => root.querySelector("[data-search-each]")).not.toBeNull();
    root.querySelector<HTMLElement>("[data-search-each]")!.click();
    await expect.poll(() => rows().length).toBeGreaterThan(0);
  }
  return rows();
}

/** Searches the manuscript for `query`, waits for its answer, and gives the line of the count, which has its facts. */
export async function searchManuscriptFor(root: ParentNode, query: string, timeout = 5_000): Promise<Element> {
  typeSearch(await openSearch(root), query);
  await expect.poll(() => root.querySelector("[data-search-outcome]")?.getAttribute("data-search-query"), { timeout })
    .toBe(query);
  return root.querySelector("[data-search-outcome]")!;
}
