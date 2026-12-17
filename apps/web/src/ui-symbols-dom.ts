// The line of each symbol of ui-symbols.tsx, and the symbols that the editor builds with no React.

/** Each line shows 1.3 px wide at each size of its symbol. */
export const line = { fill: "none", stroke: "currentColor", strokeWidth: 1.3, strokeLinecap: "round",
  strokeLinejoin: "round", vectorEffect: "non-scaling-stroke" } as const;
export const CROSS = "M4 4l8 8M12 4l-8 8";
export const CHECK = "M3.5 8.5l3 3 6-7";

const SVG = "http://www.w3.org/2000/svg";

/** The check of 接受 or the cross of 拒绝 in a candidate, as the RemoveSymbol and the CheckSymbol show them. */
export function decisionSymbol(kind: "accept" | "reject") {
  const size = kind === "accept" ? "12" : "10";
  return [`${SVG} svg`, { viewBox: "0 0 16 16", width: size, height: size, "aria-hidden": "true", focusable: "false" },
    [`${SVG} path`, { d: kind === "accept" ? CHECK : CROSS, fill: line.fill, stroke: line.stroke,
      "stroke-width": String(line.strokeWidth), "stroke-linecap": line.strokeLinecap,
      "stroke-linejoin": line.strokeLinejoin, "vector-effect": line.vectorEffect }]] as const;
}
