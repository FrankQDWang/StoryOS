#!/usr/bin/env python3
"""Refuse a raw style value outside apps/web/src/ui-base.css (docs/design/ui-standards.md, "Base values").

The rule allows a small set and refuses all else. In a CSS file other than ui-base.css, a colour, radius, text size,
font family, or shadow is a variable, `0`, or a keyword with no value of its own; `var()` has no fallback; a custom
property is a layout size. `--accent` is only on the send button and the export button. An inline style of a TS or TSX
file sets only a place, a size, or the visibility. scripts/verify-web-source-guards.sh runs this script, and
scripts/verify-web-style-values-tests.py tests it."""

from pathlib import Path
import re
import sys

BASE_FILE = "ui-base.css"
LAYOUT_PROPERTIES = {"--assistant-header-height", "--assistant-rail-width", "--assistant-toggle-size",
                     "--assistant-panel-width", "--tree-width"}
INLINE_NAMES = {"left", "top", "right", "bottom", "width", "height", "transform", "visibility"} | LAYOUT_PROPERTIES
ACCENT_SELECTOR = re.compile(r".*\.(?:send-button|export-button)(?::{1,2}[\w-]+(?:\((?:[^()]|\([^()]*\))*\))?)*")

VARIABLE = re.compile(r"var\(\s*--[\w-]+\s*\)")
FALLBACK = re.compile(r"var\(\s*--[\w-]+\s*,")
NUMBER = re.compile(r"-?\d*\.?\d+(?:[a-z]+|%)?")
COLOUR_PROPERTY = re.compile(
    r"(?:.*-)?color|background(?:-image)?|border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?|"
    r"outline|text-decoration|fill|stroke|column-rule|(?:-webkit-)?mask(?:-image)?")
KEYWORDS = {"inherit", "initial", "unset"}
# The words of a colour value that are no colour of their own.
COLOUR_WORDS = KEYWORDS | {"none", "transparent", "currentcolor", "solid", "dashed", "dotted", "double", "underline",
                           "overline", "line-through", "wavy", "to", "top", "bottom", "left", "right", "center",
                           "linear-gradient", "radial-gradient", "repeat", "no-repeat", "auto", "thin", "medium",
                           "thick"}
FONT_WORDS = {"inherit", "normal", "italic", "bold", "100", "200", "300", "400", "500", "600", "700", "800", "900"}


def words(value: str) -> list[str]:
    return [word for word in re.split(r"[\s,()/]+", VARIABLE.sub(" ", value.lower())) if word]


def one_variable_or_inherit(value: str) -> bool:
    return VARIABLE.fullmatch(value) is not None or value == "inherit"


def raw_kinds(name: str, value: str) -> list[str]:
    """The kinds of raw value in one CSS declaration outside ui-base.css."""
    kinds = []
    if FALLBACK.search(value):
        kinds.append("var() fallback")
    if name.startswith("--") and name not in LAYOUT_PROPERTIES:
        kinds.append("custom property")
    if COLOUR_PROPERTY.fullmatch(name) and any(not NUMBER.fullmatch(word) and word not in COLOUR_WORDS
                                                for word in words(value)):
        kinds.append("colour")
    if re.fullmatch(r"border(?:-[a-z]+)*-radius", name) and any(word not in ("0", *KEYWORDS) for word in words(value)):
        kinds.append("radius")
    if name == "font-size" and not one_variable_or_inherit(value):
        kinds.append("text size")
    if name == "font-family" and not one_variable_or_inherit(value):
        kinds.append("font family")
    # A unitless line height after the slash is no text size.
    if name == "font" and any(word not in FONT_WORDS for word in
                              re.sub(r"/\s*\d*\.?\d+(?![\w%])", " ", VARIABLE.sub(" ", value.lower())).split()):
        kinds.append("text size or font family")
    if name in ("box-shadow", "text-shadow") and any(word not in ("none", *KEYWORDS) for word in words(value)):
        kinds.append("shadow")
    if "drop-shadow(" in value.lower():
        kinds.append("shadow")
    return kinds


def declarations(text: str):
    """Each declaration of a CSS text, also in a nested rule: (line, innermost selector, name, value)."""
    selectors: list[str] = []
    start = 0
    for match in re.finditer(r"[{};]", text):
        part = text[start:match.start()]
        line = text.count("\n", 0, start + len(part) - len(part.lstrip())) + 1
        start = match.end()
        if match.group() == "{":
            selectors.append(" ".join(part.split()))
            continue
        if ":" in part and not part.strip().startswith("@"):
            name, value = part.split(":", 1)
            yield line, selectors[-1] if selectors else "", name.strip().lower(), " ".join(value.split())
        if match.group() == "}" and selectors:
            selectors.pop()


def check_css(relative: str, text: str) -> list[str]:
    failures = []
    text = re.sub(r"/\*.*?\*/", lambda match: "\n" * match.group().count("\n"), text, flags=re.DOTALL)
    for line, selector, name, value in declarations(text):
        if relative != BASE_FILE:
            failures += [f"{relative}:{line}: raw {kind}: {name}: {value}" for kind in raw_kinds(name, value)]
        if re.search(r"var\(\s*--accent", value) and not all(ACCENT_SELECTOR.fullmatch(part.strip())
                                                               for part in selector.split(",")):
            failures.append(f"{relative}:{line}: --accent outside the send button and the export button: {selector}")
    return failures


def without_script_comments(text: str) -> str:
    strings_or_comments = re.compile(r"(\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|//[^\n]*|/\*.*?\*/",
                                     re.DOTALL)
    return strings_or_comments.sub(lambda match: match.group(1) or "\n" * match.group().count("\n"), text)


def braces(text: str, start: int) -> str:
    """The text from the brace at `start` to the brace that closes it."""
    depth = 0
    for index in range(start, len(text)):
        depth += {"{": 1, "}": -1}.get(text[index], 0)
        if depth == 0:
            return text[start:index + 1]
    return text[start:]


def check_script(relative: str, text: str) -> list[str]:
    text = without_script_comments(text)
    failures = [f"{relative}: --accent outside the send button and the export button"] if "--accent" in text else []
    names = []
    for match in re.finditer(r"\bstyle=\{", text):
        names += [(match.start(), next(group for group in key.groups() if group is not None))
                  for key in re.finditer(r"[{,]\s*(?:([A-Za-z_$][\w$]*)|\"([^\"]*)\"|'([^']*)')\s*:",
                                         braces(text, match.end() - 1))]
    for match in re.finditer(r"\.style\.(?:setProperty\(\s*[\"'`]([^\"'`]*)|([A-Za-z]+)\s*=(?!=))", text):
        names.append((match.start(), match.group(1) or match.group(2)))
    for position, name in names:
        if name not in INLINE_NAMES:
            failures.append(f"{relative}:{text.count(chr(10), 0, position) + 1}: inline style sets {name}")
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
