import { expect } from "vitest";

/** Opens the search below the top row of the tree with the search symbol, if it is not open. */
export async function openSearch(root: ParentNode): Promise<void> {
  const field = () => root.querySelector('input[name="manuscript-search-query"]');
  if (field() === null) root.querySelector<HTMLButtonElement>("[data-search-toggle]")!.click();
  await expect.poll(() => field() !== null).toBe(true);
}
