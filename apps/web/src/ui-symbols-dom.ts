// The line of each symbol of ui-symbols.tsx, and the symbols that the editor builds with no React. The style guard
// takes only the literal `none` or `currentColor` for a `fill` or a `stroke` key.

/** Each line shows 1.3 px wide at each size of its symbol. */
export const line = { fill: "none", stroke: "currentColor", strokeWidth: 1.3, strokeLinecap: "round",
  strokeLinejoin: "round", vectorEffect: "non-scaling-stroke" } as const;
/** The path and the size of the two symbols that the editor also builds with no React. */
export const CROSS = { path: "M4 4l8 8M12 4l-8 8", size: "10" } as const;
export const CHECK = { path: "M3.5 8.5l3 3 6-7", size: "12" } as const;

const SVG = "http://www.w3.org/2000/svg";

/** The check of 接受 or the cross of 拒绝 in a candidate, as the RemoveSymbol and the CheckSymbol show them. */
export function decisionSymbol(kind: "accept" | "reject") {
  const { path, size } = kind === "accept" ? CHECK : CROSS;
  return [`${SVG} svg`, { viewBox: "0 0 16 16", width: size, height: size, "aria-hidden": "true", focusable: "false" },
    [`${SVG} path`, { d: path, fill: "none", stroke: "currentColor",
      "stroke-width": String(line.strokeWidth), "stroke-linecap": line.strokeLinecap,
      "stroke-linejoin": line.strokeLinejoin, "vector-effect": line.vectorEffect }]] as const;
}
