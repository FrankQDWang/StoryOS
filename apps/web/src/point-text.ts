/** The node and the offset of the text at a point of the window, or undefined with no text there. */
export function textPlaceAt(x: number, y: number): { node: Node; offset: number } | undefined {
  const at = document.caretPositionFromPoint?.(x, y) ?? document.caretRangeFromPoint?.(x, y);
  if (at == null) return undefined;
  return "offsetNode" in at ? { node: at.offsetNode, offset: at.offset } : { node: at.startContainer, offset: at.startOffset };
}
