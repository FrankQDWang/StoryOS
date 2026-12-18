/**
 * The computed colour of a variable of ui-base.css (docs/design/ui-standards.md, "Base values"), so that a test reads a
 * base value from its variable. The page has the style sheet.
 */
export function baseColour(variable: `--${string}`): string {
  if (getComputedStyle(document.documentElement).getPropertyValue(variable).trim() === "") {
    throw new Error(`The page has no value for ${variable}.`);
  }
  const probe = document.createElement("i");
  probe.style.color = `var(${variable})`;
  document.body.append(probe);
  const colour = getComputedStyle(probe).color;
  probe.remove();
  return colour;
}
