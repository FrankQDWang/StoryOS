#!/usr/bin/env python3
"""Refuse a raw style value outside the :root rule of apps/web/src/ui-base.css (docs/design/ui-standards.md).

The guard stops the usual regression by a person or an agent who does not know the standard. It is no defence against
an attacker. It allows a small set and refuses all else:
- In CSS, a colour, radius, text size, font family, shadow, or filter is a variable of its group, `0`, or a keyword with
  no value of its own. A property with a vendor prefix has the check of its property. The groups are the tables of the
  standard. `var()` has no fallback, and a custom property outside the :root rule of ui-base.css is a layout size.
  `--accent` is only on the send button, the export button, and the button 回到底部. Each property whose name ends in `opacity` is 0 or 1,
  also in the :root rule: it only hides or shows a part.
- In TS and TSX, a style is a literal object with only the names of a place or a size, or a call of a function of the
  same file whose written return type is one such object type. A node style sets only those names. No string, also in
  the `${…}` of a template, names a style or is a colour value; only an issue number in brackets, `(#123)`, is free.
  An SVG colour (an attribute, a `setAttribute`, or the key `fill` or `stroke` of an object) is the string `none` or
  `currentColor`. An SVG opacity (an attribute, a `setAttribute`, or a key whose name ends in `opacity`, in camel case
  or with a hyphen) is 0 or 1, as a number or a string. An HTML file has no style.
- The :root rule of ui-base.css has only the variables of the tables of the standard, each one time, with their values.
  Each colour, and each layer of a shadow, has one `light-dark(…, …)`. No other file has the text `color-scheme`, and
  no other style sheet has `data-colours`: only ui-base.css knows which of the two values shows.
scripts/verify-web-source-guards.sh runs this script, and scripts/verify-web-style-values-tests.py tests it."""

from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parent.parent
BASE_FILE = "ui-base.css"
STANDARD = "docs/design/ui-standards.md"
LAYOUT_PROPERTIES = {"--assistant-header-height", "--assistant-panel-width",
                     "--paragraph-gap", "--tree-width"}
PLACE_NAMES = {"left", "top", "right", "bottom", "inset", "width", "height", "minWidth", "maxWidth", "minHeight",
               "maxHeight", "transform", "visibility", "zIndex"}
# The CSS names of the place names, for `setProperty` and `removeProperty`.
PLACE_PROPERTIES = {re.sub(r"[A-Z]", lambda match: "-" + match.group().lower(), name) for name in PLACE_NAMES}
PLACES_TEXT = "a place or a size (left, top, right, bottom, inset, width, height, their min and max, transform, " \
              "visibility, z-index)"
# The groups of the second table of the standard. Each other row is a colour.
TABLE_GROUPS = {"Radius": "radius", "Text size": "text size", "Font": "font", "Shadow": "shadow"}
SCRIPT_STYLE_NAMES = ("CSSStyleSheet", "insertRule", "replaceSync", "adoptedStyleSheets", "attributeStyleMap")
ACCENT_SELECTOR = re.compile(r".*\.(?:send-button|export-button|assistant-to-end)(?::{1,2}[\w-]+(?:\((?:[^()]|\([^()]*\))*\))?)*")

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
VENDOR = re.compile(r"^-(?:webkit|moz|ms|o)-")
# A colour value in a string: a hex colour or a colour function. An issue number in brackets is removed first.
COLOUR_VALUE = re.compile(r"(?<![\w#])#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})(?![\w-])|\b(?:rgba?|hsla?|hwb|lab|lch|"
                          r"oklab|oklch|color|color-mix)\(", re.IGNORECASE)
ISSUE_NUMBER = re.compile(r"\(#\d+\)")
SVG_COLOUR_ATTRIBUTE = r"fill|stroke|color|stopColor|floodColor|lightingColor|stop-color|flood-color|lighting-color"
OPACITY_NAME = r"[\w-]*[oO]pacity"
STRING = re.compile(r"\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`")


def table_rows(standard: str) -> dict[str, tuple[int, str, str]]:
    """The variables of the tables of "Base values" in the standard, each with its line, its value, and its group. A
    table with the columns Light and Dark gives the value `light-dark(light, dark)`."""
    section = re.search(r"^## Base values\n(.*?)(?=^## )", standard, re.MULTILINE | re.DOTALL)
    if section is None:
        return {}
    first = standard.count("\n", 0, section.start(1)) + 1
    rows, group, two_values = {}, "colour", False
    for index, row in enumerate(section.group(1).split("\n")):
        cells = [cell.strip() for cell in row.strip().strip("|").split("|")] if row.startswith("|") else []
        if cells and cells[0] == "Group":
            two_values = cells[2:4] == ["Light", "Dark"]
        if len(cells) < 3 or cells[0] in ("Group", "---"):
            continue
        group = TABLE_GROUPS.get(cells[0], "colour") if cells[0] else group
        variables = re.findall(r"`(--[\w-]+)`", cells[1])
        values = re.findall(r"`([^`]*)`", cells[2])
        if two_values:
            values = [f"light-dark({light}, {dark})"
                      for light, dark in zip(values, re.findall(r"`([^`]*)`", cells[3]))]
        for variable, value in zip(variables, values if len(values) == len(variables) else []):
            rows[variable] = (first + index, " ".join(value.split()), group)
    return rows


def read_groups(standard: str) -> dict[str, str]:
    """The group of each variable: the group of its table row, or a layout size."""
    return {**{name: group for name, (_, _, group) in table_rows(standard).items()},
            **{name: "layout size" for name in LAYOUT_PROPERTIES}}


def groups_of(name: str) -> set[str]:
    """The groups of the variables that a property takes."""
    if RADIUS_PROPERTY.fullmatch(name):
        return {"radius"}
    if COLOUR_PROPERTY.fullmatch(name):
        return {"colour"}
    return {"font-size": {"text size"}, "font-family": {"font"}, "font": {"text size", "font"},
            "box-shadow": {"shadow"}, "text-shadow": {"shadow"}}.get(name, {"layout size"})


def words(value: str) -> list[str]:
    return [word for word in re.split(r"[\s,()/]+", VARIABLE.sub(" ", value.lower())) if word]


def one_variable_or_inherit(value: str) -> bool:
    return VARIABLE.fullmatch(value) is not None or value.lower() == "inherit"


def raw_kinds(name: str, value: str, groups: dict[str, str]) -> list[str]:
    """Each problem of one CSS declaration outside the :root rule of ui-base.css, with what to do."""
    value = re.sub(r"\s*!important\s*$", "", value, flags=re.IGNORECASE)
    shown = f"`{name}: {value}`"
    name = VENDOR.sub("", name)
    raw = [group for group, found in (
        ("colour", COLOUR_PROPERTY.fullmatch(name) and any(not NUMBER.fullmatch(word) and word not in COLOUR_WORDS
                                                           for word in words(value))),
        ("radius", RADIUS_PROPERTY.fullmatch(name) and any(word not in ("0", *KEYWORDS) for word in words(value))),
        ("text size", name == "font-size" and not one_variable_or_inherit(value)),
        ("font", name == "font-family" and not one_variable_or_inherit(value)),
        # A unitless line height after the slash is no text size.
        ("text size or font", name == "font" and any(word not in FONT_WORDS for word in re.sub(
            r"/\s*\d*\.?\d+(?![\w%])", " ", VARIABLE.sub(" ", value.lower())).split())),
        ("shadow", (name in ("box-shadow", "text-shadow") and any(word not in ("none", *KEYWORDS)
                                                                  for word in words(value)))
         or "drop-shadow(" in value.lower())) if found]
    kinds = [f"{shown} has a raw {group}. Use a {group} variable of the tables of {STANDARD}, \"Base values\"."
             for group in raw]
    if FALLBACK.search(value):
        kinds.append(f"{shown} has a var() fallback. Remove the fallback: each variable has its value in ui-base.css.")
    if name.startswith("--") and name not in LAYOUT_PROPERTIES:
        kinds.append(f"{shown} makes a new custom property. Add a value only to the :root rule of ui-base.css and to "
                     f"a table of {STANDARD}, or use a variable of the tables.")
    if name in LAYOUT_PROPERTIES and any(not NUMBER.fullmatch(word) and word not in LENGTH_WORDS
                                         for word in words(value)):
        kinds.append(f"{shown} gives a layout size a value that is no length. Give a length, calc(), clamp(), min(), "
                     "or max().")
    if name in ("filter", "backdrop-filter") and value.lower() not in ("none", *KEYWORDS) and "shadow" not in raw:
        kinds.append(f"{shown} changes the colours with a filter. Use a colour variable of the tables in its place.")
    allowed = groups_of(name)
    for variable in VARIABLE.findall(value):
        if variable not in groups:
            kinds.append(f"`{variable}` is in no table of {STANDARD} and is no layout size. Use a variable of the "
                         "tables.")
        elif groups[variable] not in allowed:
            kinds.append(f"`{variable}` is a {groups[variable]}, and `{name}` takes a {' or a '.join(sorted(allowed))}. "
                         f"Use a variable of that group.")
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


def closing(text: str, start: int) -> int:
    """The index after the bracket that closes the bracket at `start`."""
    depth = 0
    for index in range(start, len(text)):
        depth += BRACKETS.get(text[index], 0)
        if depth == 0:
            return index + 1
    return len(text)


def alternatives(selector: str) -> list[str]:
    """The selectors that a selector with `:is()` or `:where()` lists."""
    found = re.search(r":(?:is|where)\(", selector)
    if found is None:
        return [selector]
    end = closing(selector, found.end() - 1)
    return [each for part in top_level(selector[found.end():end - 1], ",")
            for each in alternatives(selector[:found.start()] + part.strip() + selector[end:])]


def shown_colours(relative: str, text: str, *names: str) -> list[str]:
    """Each line of a file other than ui-base.css that asks which of the two values of the colours shows, or sets it."""
    return [f"{relative}:{number}: `{name}` is only for {BASE_FILE}. Use a colour variable of the tables: it has the "
            "light value and the dark value."
            for number, line in enumerate(text.split("\n"), 1) for name in names if name in line.lower()]


def check_css(relative: str, text: str, groups: dict[str, str]) -> list[str]:
    text = re.sub(r"/\*.*?\*/", lambda match: "\n" * match.group().count("\n"), text, flags=re.DOTALL)
    failures = [] if relative == BASE_FILE else shown_colours(relative, text, "color-scheme", "data-colours")
    for line, selector, name, value in declarations(text):
        if relative != BASE_FILE or selector != ":root":
            failures += [f"{relative}:{line}: {kind}" for kind in raw_kinds(name, value, groups)]
        # Also in the :root rule: an opacity only hides or shows a part.
        plain = re.sub(r"\s*!important\s*$", "", value, flags=re.IGNORECASE)
        if VENDOR.sub("", name).endswith("opacity") and plain.lower() not in ("0", "1", *KEYWORDS):
            failures.append(f"{relative}:{line}: `{name}: {plain}` gives a part opacity. Use `--faint` for a disabled "
                            "control, or 0 or 1 to hide or show a part.")
        if re.search(r"var\(\s*--accent(?!-pale)", value, re.IGNORECASE) and not all(
                ACCENT_SELECTOR.fullmatch(each.strip()) for part in top_level(selector, ",")
                for each in alternatives(part)):
            failures.append(f"{relative}:{line}: `--accent` is only for the send button, the export button, and 回到底部, "
                            f"and `{selector}` is another place. Use another colour variable.")
    return failures


def without_script_comments(text: str) -> str:
    strings_or_comments = re.compile(r"(\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|//[^\n]*|/\*.*?\*/",
                                     re.DOTALL)
    return strings_or_comments.sub(lambda match: match.group(1) or "\n" * match.group().count("\n"), text)


def without_strings(text: str) -> str:
    """The text with each string as its quotes and spaces, so that each place in the text stays the same."""
    return STRING.sub(lambda match: match.group()[0] + re.sub(r"[^\n]", " ", match.group()[1:-1]) + match.group()[-1],
                      text)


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


def branches(blank: str, text: str) -> list[tuple[str, str]]:
    """The results of an expression: each branch of a conditional, without the brackets around it."""
    offset = len(blank) - len(blank.lstrip())
    blank, text = blank.strip(), text[offset:offset + len(blank.strip())]
    if blank.startswith("(") and closing(blank, 0) == len(blank):
        return branches(blank[1:-1], text[1:-1])
    parts = conditional(blank)
    if parts is None:
        return [(blank, text)]
    question, colon = parts
    return branches(blank[question + 1:colon], text[question + 1:colon]) + branches(blank[colon + 1:], text[colon + 1:])


def place_functions(blank: str) -> set[str]:
    """The functions of a file whose written return type is one object type with only place and size names."""
    names = set()
    for match in re.finditer(r"\bfunction\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(", blank):
        after = closing(blank, match.end() - 1)
        returned = re.match(r"\s*:\s*\{", blank[after:])
        if returned is None:
            continue
        start = after + returned.end() - 1
        end = closing(blank, start)
        members = [member.strip() for part in top_level(blank[start + 1:end - 1], ";")
                   for member in top_level(part, ",") if member.strip()]
        keys = [re.match(r"([A-Za-z_$][\w$]*)\??\s*:", member) for member in members]
        if re.match(r"\s*\{", blank[end:]) and members and all(key and key.group(1) in PLACE_NAMES for key in keys):
            names.add(match.group(1))
    return names


def style_expression(blank: str, text: str, places: set[str]) -> list[str]:
    """Each problem of the expression of a `style` attribute. `blank` is `text` with no strings."""
    problems = []
    for branch_blank, branch_text in branches(blank, text):
        if branch_blank == "undefined":
            continue
        if branch_blank.startswith("{") and closing(branch_blank, 0) == len(branch_blank):
            start = 1
            for part in top_level(branch_blank[1:-1], ","):
                entry = branch_text[start:start + len(part)].strip()
                start += len(part) + 1
                found = re.match(r"(?:([A-Za-z_$][\w$]*)|\"([^\"]*)\"|'([^']*)')\s*(?::|$)", entry)
                name = next(group for group in found.groups() if group is not None) if found else None
                if entry and name not in PLACE_NAMES:
                    problems.append(f"An inline style sets `{name or entry.split(':')[0].strip()}`. Set only "
                                    f"{PLACES_TEXT} inline, and give each other look by a class of a CSS file.")
            continue
        call = re.match(r"([A-Za-z_$][\w$]*)\s*\(", branch_blank)
        if call and call.group(1) in places and closing(branch_blank, call.end() - 1) == len(branch_blank):
            continue
        problems.append(f"`style={{{' '.join(branch_text.split())}}}` is no literal place. Give an object with only "
                        f"{PLACES_TEXT}, or call a function of this file whose written return type is one object type "
                        "with only these names.")
    return problems


def svg_value_problem(blank: str, text: str, colour: bool) -> bool:
    """True when a branch of an SVG value is not allowed: a colour is the string `none` or `currentColor`, and an
    opacity is 0 or 1, as a number or a string. A value in the braces of a TSX attribute has the braces."""
    if blank.startswith("{") and closing(blank, 0) == len(blank):
        blank, text = blank[1:-1], text[1:-1]
    for _, branch in branches(blank, text):
        quoted = len(branch) >= 2 and branch[0] in "\"'`" and branch[-1] == branch[0]
        content = branch[1:-1] if quoted else branch
        if (colour and not (quoted and content in ("none", "currentColor"))) \
                or (not colour and content not in ("0", "1")):
            return True
    return False


def value_end(blank: str, start: int) -> int:
    """The end of the value that starts at `start`: a `,` or a `;` in no bracket, or the bracket that closes around it."""
    depth = 0
    for index in range(start, len(blank)):
        depth += BRACKETS.get(blank[index], 0)
        if depth < 0 or (depth == 0 and blank[index] in ",;"):
            return index
    return len(blank)


def strings_of(text: str, offset: int = 0):
    """Each string of a script, with its place and the text to read: a template without its `${…}` parts, and then
    each string in those parts."""
    for match in STRING.finditer(text):
        start, content = offset + match.start(), match.group()[1:-1]
        if match.group()[0] != "`":
            yield start, match.group(), content
            continue
        blank, literal, index = without_strings(content), [], 0
        for part in re.finditer(r"\$\{", blank):
            end = closing(blank, part.end() - 1) if part.start() >= index else None
            if end is None:
                continue
            literal.append(content[index:part.start()])
            yield from strings_of(content[part.end():end - 1], start + 1 + part.end())
            index = end
        literal.append(content[index:])
        yield start, match.group(), " ".join(literal)


def check_script(relative: str, text: str) -> list[str]:
    text = without_script_comments(text)
    blank = without_strings(text)

    def line(position: int) -> int:
        return text.count("\n", 0, position) + 1

    failures = shown_colours(relative, text, "color-scheme")
    if re.search("--accent", text, re.IGNORECASE):
        failures.append(f"{relative}: `--accent` is only for the send button, the export button, and 回到底部, in "
                        "CSS. Use a class of a CSS file.")
    for match in STRING.finditer(text):
        content = match.group()[1:-1]
        if content == "style" or re.search(r"style\s*=|<style", content):
            failures.append(f"{relative}:{line(match.start())}: The string {match.group()} names a style. Give a look "
                            f"by a class of a CSS file, and {PLACES_TEXT} by `element.style.NAME`.")
    for match in re.finditer(rf"\b({'|'.join(SCRIPT_STYLE_NAMES)})\b", blank):
        failures.append(f"{relative}:{line(match.start())}: `{match.group()}` makes a style in script. Give the look "
                        "by a class of a CSS file.")
    places = place_functions(blank)
    for match in re.finditer(r"(?<![\w$-])style(?![\w$-])", blank):
        start = match.start()
        jsx = re.compile(r"style\s*=\s*\{").match(blank, start)
        node = re.compile(r"\.style\.([A-Za-z]+)\b").match(blank, start - 1)
        if jsx and blank[start - 1:start].isspace():
            end = closing(blank, jsx.end() - 1)
            failures += [f"{relative}:{line(start)}: {problem}" for problem in
                         style_expression(blank[jsx.end():end - 1], text[jsx.end():end - 1], places)]
        elif node and node.group(1) in ("setProperty", "removeProperty"):
            named = re.compile(r"\s*\(\s*[\"'`]([^\"'`]*)[\"'`]").match(text, node.end())
            if named is None or named.group(1) not in PLACE_PROPERTIES | LAYOUT_PROPERTIES:
                failures.append(f"{relative}:{line(start)}: `{node.group(1)}` sets "
                                f"`{named.group(1) if named else 'a name that is not written'}`. Write the name of "
                                f"{PLACES_TEXT} or of a layout size, and give each other look by a class of a CSS "
                                "file.")
        elif node and node.group(1) not in PLACE_NAMES:
            failures.append(f"{relative}:{line(start)}: An inline style sets `{node.group(1)}`. Set only {PLACES_TEXT} "
                            "inline, and give each other look by a class of a CSS file.")
        elif not node:
            snippet = text[start:start + 40].split("\n")[0].strip()
            failures.append(f"{relative}:{line(start)}: `{snippet}` is a style in another form. Set {PLACES_TEXT} by "
                            "`element.style.NAME` or `style={{…}}`, and each other look by a class of a CSS file.")
    def svg_value(position: int, shown: str, value_blank: str, value_text: str, colour: bool) -> None:
        if svg_value_problem(value_blank.strip(), value_text.strip(), colour):
            failures.append(f"{relative}:{line(position)}: The SVG {'colour' if colour else 'opacity'} `{shown}` is no "
                            + ("`none` or `currentColor`. Use currentColor, and give the colour by the CSS `color` of "
                               "a class." if colour else "0 or 1. Use `--faint` by a class for a disabled control, or "
                               "0 or 1 to hide or show a part."))

    for match in re.finditer(rf"\bsetAttribute(?:NS)?\s*\((?:[^,()]*,)?\s*[\"'`](fill|stroke|{OPACITY_NAME})[\"'`]\s*,",
                             text):
        end = value_end(blank, match.end())
        svg_value(match.start(), match.group(1), blank[match.end():end], text[match.end():end],
                  match.group(1) in ("fill", "stroke"))
    if relative.endswith(".tsx"):
        for match in re.finditer(rf"(?<=\s)({SVG_COLOUR_ATTRIBUTE}|{OPACITY_NAME})\s*=\s*([\"'{{])", blank):
            start = match.end() - 1
            end = closing(blank, start) if match.group(2) == "{" else blank.index(match.group(2), start + 1) + 1
            svg_value(match.start(1), f"{match.group(1)}={' '.join(text[start:end].split())}", blank[start:end],
                      text[start:end], re.fullmatch(OPACITY_NAME, match.group(1)) is None)
    # A key of an object, on a line that no rule above refused (a key of a style object has its own message).
    refused = {failure.split(":")[1] for failure in failures}
    for match in re.finditer(rf"[{{,]\s*(?:(fill|stroke|{OPACITY_NAME})|([\"'])(fill|stroke|{OPACITY_NAME})\2)\s*:(?!:)",
                             text):
        if blank[match.start()] not in "{," or str(line(match.end())) in refused:
            continue
        name = match.group(1) or match.group(3)
        end = value_end(blank, match.end())
        svg_value(match.end(), f"{name}: {' '.join(text[match.end():end].split())}", blank[match.end():end],
                  text[match.end():end], name in ("fill", "stroke"))
    # A colour value in a string, on a line that no rule above refused.
    refused = {failure.split(":")[1] for failure in failures}
    for start, shown, content in strings_of(text):
        if COLOUR_VALUE.search(ISSUE_NUMBER.sub("", content)) and str(line(start)) not in refused:
            failures.append(f"{relative}:{line(start)}: The string {shown} is a colour value. Use a class of a CSS file "
                            "with a colour variable, or currentColor in an SVG.")
    return failures


def check_html(relative: str, text: str) -> list[str]:
    text = re.sub(r"<!--.*?-->", lambda match: "\n" * match.group().count("\n"), text, flags=re.DOTALL)
    return [f"{relative}:{text.count(chr(10), 0, match.start()) + 1}: An HTML file has a style. Put the look in a CSS "
            "file, and link the file."
            for match in re.finditer(r"<style\b|\sstyle\s*=", text, re.IGNORECASE)] \
        + shown_colours(relative, text, "color-scheme")


def two_colours(value: str) -> bool:
    """True when `value` is one `light-dark(light, dark)` of two colour values."""
    return value.startswith("light-dark(") and closing(value, len("light-dark")) == len(value) \
        and [COLOUR_VALUE.match(part.strip()) is not None and len(top_level(part.strip(), " ")) == 1
             for part in top_level(value[len("light-dark("):-1], ",")] == [True, True]


def each_colour_has_two_values(value: str, group: str) -> bool:
    """True when a colour is one `light-dark(light, dark)`, or when each layer of a shadow has one, after its lengths."""
    if group == "colour":
        return two_colours(value)
    return all(two_colours(parts[-1]) and all(NUMBER.fullmatch(part) or part == "inset" for part in parts[:-1])
               for layer in top_level(value, ",") for parts in [top_level(layer.strip(), " ")])


def check_base(base: str, standard: str) -> list[str]:
    """The variables of the :root rule of ui-base.css and the rows of the standard are one list with the same values."""
    base = re.sub(r"/\*.*?\*/", lambda match: "\n" * match.group().count("\n"), base, flags=re.DOTALL)
    defined: dict[str, tuple[int, str]] = {}
    rows = table_rows(standard)
    failures = []
    for line, selector, name, value in declarations(base):
        if selector != ":root":
            continue
        if not name.startswith("--"):
            failures.append(f"apps/web/src/{BASE_FILE}:{line}: `{name}: {value}` is in the :root rule, which has only "
                            "the variables of the tables. Put it in another rule, with the variables of the tables.")
        elif name in defined:
            failures.append(f"apps/web/src/{BASE_FILE}:{line}: `{name}` is in the :root rule a second time. Remove one "
                            "of the two.")
        else:
            defined[name] = (line, value)
    for name, (line, value) in defined.items():
        if name in rows and rows[name][2] in ("colour", "shadow") \
                and not each_colour_has_two_values(value, rows[name][2]):
            failures.append(f"apps/web/src/{BASE_FILE}:{line}: `{name}: {value}` does not have two values for each "
                            "colour. Give a colour, and the colour of each layer of a shadow, as `light-dark(…, …)`, "
                            "first the light value and then the dark value.")
        if name not in rows:
            failures.append(f"apps/web/src/{BASE_FILE}:{line}: {name} is in no table of {STANDARD}, \"Base values\": "
                            "add its row there, or remove it here")
        elif rows[name][1] != value:
            failures.append(f"{STANDARD}:{rows[name][0]}: {name} is `{rows[name][1]}`, but apps/web/src/{BASE_FILE}:"
                            f"{line} has `{value}`: change the one that is wrong")
    failures += [f"{STANDARD}:{line}: {name} is not in apps/web/src/{BASE_FILE}: add it there, or remove the row"
                 for name, (line, _, _) in rows.items() if name not in defined]
    return failures


def check(source: Path, groups: dict[str, str] | None = None) -> list[str]:
    if groups is None:
        groups = read_groups((ROOT / STANDARD).read_text(encoding="utf-8"))
    failures = []
    for path in sorted(source.rglob("*")):
        relative = path.relative_to(source).as_posix()
        if path.suffix == ".css":
            failures += check_css(relative, path.read_text(encoding="utf-8"), groups)
        elif path.suffix in (".ts", ".tsx"):
            failures += check_script(relative, path.read_text(encoding="utf-8"))
        elif path.suffix == ".html":
            failures += check_html(relative, path.read_text(encoding="utf-8"))
    return failures


def main() -> int:
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "apps/web/src"
    failures = check(source)
    if len(sys.argv) == 1:
        failures += check_html("apps/web/index.html", (ROOT / "apps/web/index.html").read_text(encoding="utf-8"))
        failures += check_base((source / BASE_FILE).read_text(encoding="utf-8"),
                               (ROOT / STANDARD).read_text(encoding="utf-8"))
    if failures:
        print(f"The style guard refused these lines ({STANDARD}). Each line says what to do:", file=sys.stderr)
        print("\n".join(failures), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
