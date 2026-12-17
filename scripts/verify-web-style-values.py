#!/usr/bin/env python3
"""Refuse a raw style value outside apps/web/src/ui-base.css (docs/design/ui-standards.md, "Base values").

A raw colour, radius, text size, shadow, or font family in another CSS file or in an inline style of a TS or TSX
file fails. So does `--accent` outside the send button and the main button of the export card.
scripts/verify-web-source-guards.sh runs this script, and scripts/verify-web-style-values-tests.py tests it."""

from pathlib import Path
import re
import sys

BASE_FILE = "ui-base.css"
# The rules that can use the accent colour: the send button and the main button of the export card.
ACCENT_SELECTORS = (".send-button", ".export-button")
NAMED_COLOURS = (
    "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood "
    "cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod "
    "darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon "
    "darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray "
    "dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green "
    "greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon "
    "lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon "
    "lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen "
    "magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue "
    "mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy "
    "oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred "
    "papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown "
    "salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen "
    "steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen"
).split()
RAW_COLOUR = re.compile(
    r"#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(|"
    r"(?<![\w-])(?:" + "|".join(NAMED_COLOURS) + r")(?![\w-])", re.IGNORECASE)
VARIABLE = re.compile(r"var\([^()]*(?:\([^()]*\)[^()]*)*\)")
LENGTH = re.compile(r"(?<![\w.-])\d*\.?\d+(?:[a-z]+|%)?(?![\w.])", re.IGNORECASE)
SIZE_KEYWORD = re.compile(r"\b(?:xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|smaller|larger)\b")
FAMILY = re.compile(r"[\"']|(?<![\w-])(?:serif|sans-serif|monospace|cursive|fantasy|math|system-ui|ui-[a-z-]+|"
                    r"-apple-system|BlinkMacSystemFont)(?![\w-])", re.IGNORECASE)
COMMENT = re.compile(r"/\*.*?\*/", re.DOTALL)
RULE = re.compile(r"([^{}]*)\{([^{}]*)\}")
DECLARATION = re.compile(r"(-{0,2}[A-Za-z][\w-]*)\s*:\s*([^;]*)")


def raw_kinds(name: str, value: str) -> list[str]:
    """The kinds of raw value in one declaration, with `name` in the CSS (kebab) form."""
    if name.startswith("--"):
        return ["colour"] if RAW_COLOUR.search(value) else []
    kinds = []
    if RAW_COLOUR.search(value):
        kinds.append("colour")
    rest = VARIABLE.sub(" ", value).strip()
    if re.fullmatch(r"border(?:-[a-z]+)*-radius", name) and any(m.group() != "0" for m in LENGTH.finditer(rest)):
        kinds.append("radius")
    if name == "font-size" and (LENGTH.search(rest) or SIZE_KEYWORD.search(rest)):
        kinds.append("text size")
    if name == "font":
        # The value after a slash is the line height, which is not a text size.
        size_part = re.sub(r"/\s*\S+", " ", re.sub(r"\b[1-9]00\b|\bbold(er)?\b|\blighter\b", " ", rest))
        if LENGTH.search(size_part) or SIZE_KEYWORD.search(size_part):
            kinds.append("text size")
    if name in ("box-shadow", "text-shadow") and rest not in ("", "none") or "drop-shadow(" in value:
        kinds.append("shadow")
    if name in ("font", "font-family") and FAMILY.search(rest):
        kinds.append("font family")
    return kinds


def check_css(relative: str, text: str) -> list[str]:
    failures = []
    text = COMMENT.sub(lambda match: "\n" * match.group().count("\n"), text)
    for rule in RULE.finditer(text):
        selector = " ".join(rule.group(1).split())
        line = text.count("\n", 0, rule.start(2)) + 1
        for declaration in DECLARATION.finditer(rule.group(2)):
            name, value = declaration.group(1), declaration.group(2).strip()
            at = line + rule.group(2).count("\n", 0, declaration.start())
            if relative != BASE_FILE:
                failures += [f"{relative}:{at}: raw {kind}: {name}: {value}" for kind in raw_kinds(name, value)]
            if "var(--accent" in value and not any(allowed in selector for allowed in ACCENT_SELECTORS):
                failures.append(f"{relative}:{at}: --accent outside the send button and the export button: {selector}")
    return failures


def inline_styles(text: str) -> list[tuple[int, str]]:
    """Each literal inline style of a TS or TSX file: a `style={{ ... }}` object or a `.style` assignment."""
    found = []
    literal = re.compile(r"style=\{\{(.*?)\}\}|\.style\.(?:cssText\s*=\s*|setProperty\()(.*?)[;\n]", re.DOTALL)
    for match in literal.finditer(text):
        found.append((text.count("\n", 0, match.start()) + 1, match.group(1) or match.group(2)))
    for match in re.finditer(r"\.style\.([A-Za-z]+)\s*=\s*([^;\n]*)", text):
        found.append((text.count("\n", 0, match.start()) + 1, f"{match.group(1)}: {match.group(2)}"))
    return found


def kebab(name: str) -> str:
    return re.sub(r"[A-Z]", lambda match: "-" + match.group().lower(), name)


def check_script(relative: str, text: str) -> list[str]:
    failures = []
    if "--accent" in text:
        failures.append(f"{relative}: --accent outside the send button and the export button")
    for line, style in inline_styles(text):
        if RAW_COLOUR.search(style):
            failures.append(f"{relative}:{line}: raw colour in an inline style: {style.strip()}")
        for pair in re.finditer(r"([\w\"'-]+)\s*:\s*([^,]*)", style):
            name = kebab(pair.group(1).strip("\"'"))
            value = re.sub(r"^([\"'`])(.*)\1$", r"\2", pair.group(2).strip())
            kinds = [kind for kind in raw_kinds(name, value) if kind != "colour"]
            if name in ("font-size", "border-radius") and re.fullmatch(r"\d+(?:\.\d+)?", value) and value != "0":
                kinds = kinds or ["radius" if name == "border-radius" else "text size"]
            failures += [f"{relative}:{line}: raw {kind} in an inline style: {name}: {value}" for kind in kinds]
    return failures


def check(source: Path) -> list[str]:
    failures = []
    for path in sorted(source.rglob("*")):
        relative = path.relative_to(source).as_posix()
        if path.suffix == ".css":
            failures += check_css(relative, path.read_text(encoding="utf-8"))
        elif path.suffix in (".ts", ".tsx"):
            failures += check_script(relative, path.read_text(encoding="utf-8"))
    return failures


def main() -> int:
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent.parent / "apps/web/src"
    failures = check(source)
    if failures:
        print("A raw style value is outside apps/web/src/ui-base.css (docs/design/ui-standards.md):", file=sys.stderr)
        print("\n".join(failures), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
