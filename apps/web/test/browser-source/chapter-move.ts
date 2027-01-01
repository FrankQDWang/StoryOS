import { applyTrustedInput } from "../support/browser-command-client.ts";
import { element } from "./decision-page.ts";

const rowOf = (chapterId: string) => `li[data-chapter-id="${chapterId}"]`;

/** Drags the Chapter `moved` to the place directly before or after the Chapter `other`. */
export async function movesChapter(moved: string, side: "before" | "after", other: string): Promise<void> {
  await applyTrustedInput({ operation: "pointer_down", selector: `${rowOf(moved)} [data-chapter-title]` });
  const box = element(rowOf(other))!.getBoundingClientRect();
  await applyTrustedInput({ operation: "pointer_move", selector: "nav", x: box.left + 20, y: box.top + box.height * (side === "before" ? 0.2 : 0.8) });
  await applyTrustedInput({ operation: "pointer_up" });
  // A pointer that stays on a row makes the page read its Chapter, also in the next test.
  await applyTrustedInput({ operation: "pointer_move", selector: "body", x: 1, y: 1 });
}
