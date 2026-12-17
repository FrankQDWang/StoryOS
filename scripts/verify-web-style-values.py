#!/usr/bin/env python3
"""Refuse a raw style value outside apps/web/src/ui-base.css (docs/design/ui-standards.md, "Base values").

The guard stops the usual regression by a person or an agent who does not know the standard. It is no defence against
an attacker. It allows a small set and refuses all else:
- In a CSS file other than ui-base.css, a colour, radius, text size, font family, shadow, or filter is a variable of its
  group, `0`, or a keyword with no value of its own; `var()` has no fallback; a custom property is a layout size.
- `--accent` is only on the send button and the export button.
- In a TS or TSX file, a style is a literal object with only the names of a place or a size, or a call of a function of
  the same file whose return type is such an object. A node style sets only those names. An SVG colour is `none` or
  `currentColor`. An HTML file has no style.
- The variables of ui-base.css and their values are the rows of the tables of the standard.
scripts/verify-web-source-guards.sh runs this script, and scripts/verify-web-style-values-tests.py tests it."""

from pathlib import Path
import re
import sys

BASE_FILE = "ui-base.css"
STANDARD = "docs/design/ui-standards.md"
LAYOUT_PROPERTIES = {"--assistant-header-height", "--assistant-rail-width", "--assistant-panel-width",
                     "--tree-width"}
PLACE_NAMES = {"left", "top", "right", "bottom", "width", "height", "transform", "visibility"}
ACCENT_SELECTOR = re.compile(r".*\.(?:send-button|export-button)(?::{1,2}[\w-]+(?:\((?:[^()]|\([^()]*\))*\))?)*")

VARIABLE = re.compile(r"var\(\s*(--[\w-]+)\s*\)", re.IGNORECASE)
FALLBACK = re.compile(r"var\(\s*--[\w-]+\s*,", re.IGNORECASE)
NUMBER = re.compile(r"-?\d*\.?\d+(?:[a-z]+|%)?")
COLOUR_PROPERTY = re.compile(
    r"(?:.*-)?color|background(?:-image)?|border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?|"
    r"outline|text-decoration|fill|stroke|column-rule|(?:-webkit-)?mask(?:-image)?|(?:-webkit-)?text-stroke|"
    r"border-image(?:-source)?")
RADIUS_PROPERTY = re.compile(r"border(?:-[a-z]+)*-radius")
KEYWORDS = {"inherit", "initial", "unset"}
COLOUR_WORDS = KEYWORDS | {"none", "transparent", "currentcolor", "solid", "dashed", "dotted", "double", "underline",
                           "overline", "line-through", "wavy", "to", "top", "bottom", "left", "right", "center",
                           "linear-gradient", "radial-gradient", "repeat", "no-repeat", "auto", "thin", "medium",
                           "thick"}
FONT_WORDS = {"inherit", "normal", "italic", "bold", "100", "200", "300", "400", "500", "600", "700", "800", "900"}
LENGTH_WORDS = {"calc", "clamp", "min", "max", "+", "-", "*"}
BRACKETS = {"(": 1, "[": 1, "{": 1, ")": -1, "]": -1, "}": -1}


def group_of(variable: str) -> str:
    """The group of a variable: a group of ui-base.css by its prefix, a layout size, or a colour."""
    for group in ("radius", "text", "font", "shadow"):
        if variable.startswith(f"--{group}-"):
            return group
    return "layout" if variable in LAYOUT_PROPERTIES else "colour"


def groups_of(name: str) -> set[str]:
    """The groups of the variables that a property takes."""
    if RADIUS_PROPERTY.fullmatch(name):
        return {"radius"}
    if COLOUR_PROPERTY.fullmatch(name):
        return {"colour"}
    return {"font-size": {"text"}, "font-family": {"font"}, "font": {"text", "font"}, "box-shadow": {"shadow"},
            "text-shadow": {"shadow"}}.get(name, {"layout"})


def words(value: str) -> list[str]:
    return [word for word in re.split(r"[\s,()/]+", VARIABLE.sub(" ", value.lower())) if word]


def one_variable_or_inherit(value: str) -> bool:
    return VARIABLE.fullmatch(value) is not None or value.lower() == "inherit"


def raw_kinds(name: str, value: str) -> list[str]:
    """The kinds of raw value in one CSS declaration outside ui-base.css."""
    kinds = []
    if FALLBACK.search(value):
        kinds.append("var() fallback")
    if name.startswith("--") and name not in LAYOUT_PROPERTIES:
        kinds.append("custom property")
    if name in LAYOUT_PROPERTIES and any(not NUMBER.fullmatch(word) and word not in LENGTH_WORDS
                                         for word in words(value)):
        kinds.append("value in a layout size")
    if COLOUR_PROPERTY.fullmatch(name) and any(not NUMBER.fullmatch(word) and word not in COLOUR_WORDS
                                                for word in words(value)):
        kinds.append("colour")
    if RADIUS_PROPERTY.fullmatch(name) and any(word not in ("0", *KEYWORDS) for word in words(value)):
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
    elif name in ("filter", "backdrop-filter") and value.lower() not in ("none", *KEYWORDS):
        kinds.append("filter")
    allowed = groups_of(name)
    kinds += [f"variable of the group {group_of(variable)}" for variable in VARIABLE.findall(value)
              if group_of(variable) not in allowed]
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


def top_level(text: str, separator: str) -> list[str]:
    """The parts of `text` between the `separator` characters that are in no bracket."""
    parts, depth, start = [], 0, 0
    for index, character in enumerate(text):
        depth += BRACKETS.get(character, 0)
        if character == separator and depth == 0:
            parts.append(text[start:index])
            start = index + 1
    return parts + [text[start:]]


def alternatives(selector: str) -> list[str]:
    """The selectors that a selector with `:is()` or `:where()` lists."""
    found = re.search(r":(?:is|where)\(([^()]*)\)", selector)
    if found is None:
        return [selector]
    return [each for part in top_level(found.group(1), ",")
            for each in alternatives(selector[:found.start()] + part.strip() + selector[found.end():])]


def check_css(relative: str, text: str) -> list[str]:
    failures = []
    text = re.sub(r"/\*.*?\*/", lambda match: "\n" * match.group().count("\n"), text, flags=re.DOTALL)
    for line, selector, name, value in declarations(text):
        if relative != BASE_FILE:
            failures += [f"{relative}:{line}: raw {kind}: {name}: {value}" for kind in raw_kinds(name, value)]
        if re.search(r"var\(\s*--accent", value, re.IGNORECASE) and not all(
                ACCENT_SELECTOR.fullmatch(each.strip()) for part in top_level(selector, ",")
                for each in alternatives(part)):
            failures.append(f"{relative}:{line}: --accent outside the send button and the export button: {selector}")
    return failures


def without_script_comments(text: str) -> str:
    strings_or_comments = re.compile(r"(\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|//[^\n]*|/\*.*?\*/",
                                     re.DOTALL)
    return strings_or_comments.sub(lambda match: match.group(1) or "\n" * match.group().count("\n"), text)


def without_strings(text: str) -> str:
    """The text with each string as its quotes and spaces, so that each place in the text stays the same."""
    return re.sub(r"\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`",
                  lambda match: match.group()[0] + re.sub(r"[^\n]", " ", match.group()[1:-1]) + match.group()[-1], text)


def closing(text: str, start: int) -> int:
    """The index after the bracket that closes the bracket at `start`."""
    depth = 0
    for index in range(start, len(text)):
        depth += BRACKETS.get(text[index], 0)
        if depth == 0:
            return index + 1
    return len(text)


def conditional(blank: str) -> tuple[int, int] | None:
    """The places of the `?` and the `:` of a conditional expression that is in no bracket."""
    depth, question, nested = 0, None, 0
    for index, character in enumerate(blank):
        depth += BRACKETS.get(character, 0)
        if depth != 0:
            continue
        is_question = character == "?" and blank[index + 1:index + 2] not in ("?", ".") and blank[index - 1:index] != "?"
        if is_question and question is None:
            question = index
        elif is_question:
            nested += 1
        elif character == ":" and question is not None:
            if nested == 0:
                return question, index
            nested -= 1
    return None


def place_functions(blank: str) -> set[str]:
    """The functions of a file whose return type is an object type of place and size names only."""
    names = set()
    for match in re.finditer(r"\bfunction\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(", blank):
        returned = re.match(r"\s*:\s*\{([^{}]*)\}", blank[closing(blank, match.end() - 1):])
        keys = re.findall(r"([A-Za-z_$][\w$]*)\??\s*:", returned.group(1)) if returned else []
        if keys and set(keys) <= PLACE_NAMES:
            names.add(match.group(1))
    return names


def style_expression(blank: str, text: str, places: set[str]) -> list[str]:
    """The names that the expression of a `style` attribute sets outside the allowed forms. `blank` has no strings."""
    offset = len(blank) - len(blank.lstrip())
    blank, text = blank.strip(), text[offset:offset + len(blank.strip())]
    while blank.startswith("(") and closing(blank, 0) == len(blank):
        blank, text = blank[1:-1], text[1:-1]
        offset = len(blank) - len(blank.lstrip())
        blank, text = blank.strip(), text[offset:offset + len(blank.strip())]
    parts = conditional(blank)
    if parts is not None:
        question, colon = parts
        return (style_expression(blank[question + 1:colon], text[question + 1:colon], places)
                + style_expression(blank[colon + 1:], text[colon + 1:], places))
    if blank == "undefined":
        return []
    if blank.startswith("{") and closing(blank, 0) == len(blank):
        names, start = [], 1
        for part in top_level(blank[1:-1], ","):
            entry = text[start:start + len(part)].strip()
            start += len(part) + 1
            found = re.match(r"(?:([A-Za-z_$][\w$]*)|\"([^\"]*)\"|'([^']*)')\s*(?::|$)", entry)
            name = next(group for group in found.groups() if group is not None) if found else None
            if entry and name not in PLACE_NAMES:
                names.append(name or entry.split(":")[0].strip())
        return names
    call = re.fullmatch(r"([A-Za-z_$][\w$]*)\s*\(.*\)", blank, re.DOTALL)
    if call and call.group(1) in places and closing(blank, call.end(1) + blank[call.end(1):].index("(")) == len(blank):
        return []
    return [f"no literal place: {' '.join(text.split())}"]


def check_script(relative: str, text: str) -> list[str]:
    text = without_script_comments(text)
    blank = without_strings(text)

    def line(position: int) -> int:
        return text.count("\n", 0, position) + 1

    failures = [f"{relative}: --accent outside the send button and the export button"] \
        if re.search("--accent", text, re.IGNORECASE) else []
    places = place_functions(blank)
    attribute = re.compile(r"style\s*=\s*\{")
    member = re.compile(r"\.style\.([A-Za-z]+)\b")
    for match in re.finditer(r"\bstyle\b|\battributeStyleMap\b", blank):
        start = match.start()
        jsx = attribute.match(blank, start)
        node = member.match(blank, start - 1)
        if jsx and blank[start - 1:start].isspace():
            end = closing(blank, jsx.end() - 1)
            failures += [f"{relative}:{line(start)}: inline style sets {name}" for name in
                         style_expression(blank[jsx.end():end - 1], text[jsx.end():end - 1], places)]
        elif node and node.group(1) in ("setProperty", "removeProperty"):
            named = re.compile(r"\s*\(\s*[\"'`]([^\"'`]*)[\"'`]").match(text, node.end())
            name = named.group(1) if named else "a property with no literal name"
            if name not in PLACE_NAMES | LAYOUT_PROPERTIES:
                failures.append(f"{relative}:{line(start)}: inline style sets {name}")
        elif node and node.group(1) not in PLACE_NAMES:
            failures.append(f"{relative}:{line(start)}: inline style sets {node.group(1)}")
        elif not node:
            failures.append(f"{relative}:{line(start)}: a style in another form: "
                            f"{text[start:start + 40].split(chr(10))[0].strip()}")
    for match in re.finditer(r"\bsetAttribute(?:NS)?\s*\((?:[^,()]*,)?\s*[\"'`]style[\"'`]", text):
        failures.append(f"{relative}:{line(match.start())}: a style attribute")
    for match in re.finditer(r"<style\b", blank):
        failures.append(f"{relative}:{line(match.start())}: a style element")
    if relative.endswith(".tsx"):
        for match in re.finditer(r"\s(fill|stroke|color|stopColor|floodColor|lightingColor)=([\"'{])", blank):
            end = closing(blank, match.end() - 1) if match.group(2) == "{" else blank.index(match.group(2),
                                                                                              match.end()) + 1
            value = text[match.end() - 1:end]
            if value not in ('"none"', '"currentColor"'):
                failures.append(f"{relative}:{line(match.start(1))}: SVG colour {match.group(1)}={value}")
    return failures


def check_html(relative: str, text: str) -> list[str]:
    text = re.sub(r"<!--.*?-->", lambda match: "\n" * match.group().count("\n"), text, flags=re.DOTALL)
    return [f"{relative}:{text.count(chr(10), 0, match.start()) + 1}: a style in HTML"
            for match in re.finditer(r"<style\b|\sstyle\s*=", text, re.IGNORECASE)]


def table_values(standard: str) -> dict[str, tuple[int, str]]:
    """The variables of the tables of "Base values" in the standard, each with its line and its value."""
    section = re.search(r"^## Base values\n(.*?)(?=^## )", standard, re.MULTILINE | re.DOTALL)
    if section is None:
        return {}
    first = standard.count("\n", 0, section.start(1)) + 1
    rows = {}
    for index, row in enumerate(section.group(1).split("\n")):
        cells = [cell.strip() for cell in row.strip().strip("|").split("|")] if row.startswith("|") else []
        if len(cells) < 3:
            continue
        variables = re.findall(r"`(--[\w-]+)`", cells[1])
        values = re.findall(r"`([^`]*)`", cells[2])
        for variable, value in zip(variables, values if len(values) == len(variables) else []):
            rows[variable] = (first + index, " ".join(value.split()))
    return rows


def check_base(base: str, standard: str) -> list[str]:
    """The variables of ui-base.css and the rows of the standard are one list with the same values."""
    base = re.sub(r"/\*.*?\*/", lambda match: "\n" * match.group().count("\n"), base, flags=re.DOTALL)
    defined = {name: (line, value) for line, selector, name, value in declarations(base)
               if selector == ":root" and name.startswith("--")}
    rows = table_values(standard)
    failures = []
    for name, (line, value) in defined.items():
        if name not in rows:
            failures.append(f"apps/web/src/{BASE_FILE}:{line}: {name} is in no table of {STANDARD}, \"Base values\": "
                            "add its row there, or remove it here")
        elif rows[name][1] != value:
            failures.append(f"{STANDARD}:{rows[name][0]}: {name} is `{rows[name][1]}`, but apps/web/src/{BASE_FILE}:"
                            f"{line} has `{value}`: change the one that is wrong")
    failures += [f"{STANDARD}:{line}: {name} is not in apps/web/src/{BASE_FILE}: add it there, or remove the row"
                 for name, (line, _) in rows.items() if name not in defined]
    return failures


def check(source: Path) -> list[str]:
    failures = []
    for path in sorted(source.rglob("*")):
        relative = path.relative_to(source).as_posix()
        if path.suffix == ".css":
            failures += check_css(relative, path.read_text(encoding="utf-8"))
        elif path.suffix in (".ts", ".tsx"):
            failures += check_script(relative, path.read_text(encoding="utf-8"))
        elif path.suffix == ".html":
            failures += check_html(relative, path.read_text(encoding="utf-8"))
    return failures


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else root / "apps/web/src"
    failures = check(source)
    if len(sys.argv) == 1:
        failures += check_html("apps/web/index.html", (root / "apps/web/index.html").read_text(encoding="utf-8"))
        failures += check_base((source / BASE_FILE).read_text(encoding="utf-8"),
                               (root / STANDARD).read_text(encoding="utf-8"))
    if failures:
        print("A raw style value is outside apps/web/src/ui-base.css (docs/design/ui-standards.md):", file=sys.stderr)
        print("\n".join(failures), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
