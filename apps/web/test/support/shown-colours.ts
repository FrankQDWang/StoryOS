/** The set of the colours that a page shows now. It reads no colour value of ui-base.css. */
export function shownColours(page: Document = document): "light" | "dark" {
  const probe = page.createElement("i");
  probe.style.color = "light-dark(white, black)";
  page.body.append(probe);
  const { color } = getComputedStyle(probe);
  probe.remove();
  return color === "rgb(0, 0, 0)" ? "dark" : "light";
}
