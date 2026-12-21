#!/usr/bin/env python3
"""Finds two store tests that make the same test IDs (issue 2234).

The store tests of crates/storyos-adapter-postgres share one database. A test makes its IDs,
idempotency keys, and nonces from a 4-hex suffix, such as `8a09` in
`018f0000-0000-7001-8000-000000008a09`. When two tests make the same suffix, the second of the
two in one run fails, and it passes alone.

The check reads the code with no comments and takes each hex value of a test function as the
suffixes that it claims:

- a 3-hex string, such as `"3f1"` or `"resp_3f1"`, is a prefix: the 16 suffixes `3f10` to `3f1f`;
- a 4-hex string, such as `"c900"`, is one suffix;
- a 3-hex number, such as `0x3f0`, is a Fixture lead: the 8 prefixes `3f0` to `3f7`;
- a 4-hex number, such as `0x3114`, is a base: the suffixes from it to it plus its step.

The step of a base is an upper limit of the values that code makes from it by addition:

- the additions right after it: `0x3114 + 2`;
- for a direct argument of a function, the step of the function: `set_current_chapter_call(&store,
  0x1240)` issues `base + 9`, so it claims `1240` to `1249`. A row `set_current_chapter: 0x1240` of
  `sequence_rows!` is the base argument of `set_current_chapter_call`;
- for another number of a test, as in a table, the largest constant that the test adds to a name
  (`suffix + 10`), and the step of each function that gets a name of the test.

The step of a function is the largest addition in it, and the step of each function that gets a
name from it, plus the addition of the argument: `undo_call` adds `base + 9`.
A name that the function binds from an addition or a range, as `base` in `for (base, _) in
[(first_base, false), (first_base + 0x10, true)]`, and an argument that is another expression, as a
struct literal, add the largest addition of the function. A base parameter is a `u16`, or a struct
with a `u16` field. A function is known by its name and the count of its parameters, because two
modules can have one name. An argument that is a reference, a string, or a number holds no base.

A constant above 0x40 is not a step, and a step is at most 0x40. The check does not read a value
that a function returns. A value outside each test function, as in a helper of the test file,
belongs to the code outside a test of that file. An ID of tests/fixture.sql, such as
`018f0000-0000-7001-8000-000000000101`, is a suffix of the fixture database. The check fails when
two tests claim one suffix.

The check cannot read a count of a loop or a list, so in test code (a file with `tests` in its
path) it permits a lead only in the forms that it reads, and refuses each other use (issue 2517):

- a 3-hex or 4-hex number is a whole argument, a whole item of a list or a tuple, the value of a
  `let`, a `const`, a `static`, or a field, a match arm, a compared value, or the first argument of
  a function of `LEAD_FUNCTIONS` with the digit count of that function;
- a 3-hex number is not the argument of a function that adds 8 or more to it;
- a name that the file binds from a lead, and a `u16` parameter or field, is not an operand of an
  operator and not the start of a range, and a name bound from a lead is not the receiver of a
  method. A 4-hex `let` or `for` name of a test can add a constant step up to 0x40 in that test,
  and a `u16` parameter whose name does not start with `lead` can add one in its function, because
  the check reads these steps;
- a number that code parses from a string is not an operand.

`lead_prefix(lead, index)` and `lead_suffix(lead, index)` claim the 8 prefixes of the lead, and
`block_suffix(base, offset)` claims to the end of the 16-block of the base, because the tests space
their bases by 0x10. Only the bodies of `LEAD_FILE` have no refusal.

The check does not see a lead that reaches arithmetic through a parameter of a closure, a
parameter of another type than `u16`, or a name of another file, such as a `const` of another
module. A function of `LEAD_FILE` stops its test at run time when a value goes outside its claim.
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE_DIR = ROOT / "crates/storyos-adapter-postgres/src"
# A test function, and the body of a test that runs it through `put_back_after`, as
# `a_head_test_body`.
TEST = re.compile(
    r"#\[tokio::test[^\]]*\]\s*(?:#\[[^\]]*\]\s*)*(?:pub(?:\([^)]*\))?\s+)?async\s+fn\s+(\w+)"
    r"|\basync\s+fn\s+(\w+_test_body)\b"
)
FUNCTION = re.compile(r"\bfn\s+(\w+)\s*(?:<[^>{]*>)?\s*\(")
SELF = re.compile(r"\s*&?\s*(?:'\w+\s+)?(?:mut\s+)?self\b")
# A parameter and its type, and a struct with a `u16` field, as `MeasuredReorder { project_suffix: u16 }`.
PARAMETER = re.compile(r"\s*(?:mut\s+)?([a-z_][a-z0-9_]*)\s*:\s*([A-Za-z_]\w*)\s*", re.S)
U16_STRUCT = re.compile(r"\bstruct\s+([A-Z]\w*)\s*(?:<[^>{]*>)?\s*\{[^}]*:\s*u16\b")
# An argument that gives a name, as in `base` or `first_base + 0x10`, and one that gives a 4-hex number.
# A `u16` parameter gets no reference, so `&scope` is not a base.
NAME_ARGUMENT = re.compile(r"\s*([a-z_][a-z0-9_]*)(?:\.[a-z_][a-z0-9_]*)*\b(?!\s*(?:[(!.]|::))")
LITERAL_ARGUMENT = re.compile(r"\s*(0x[0-9a-f]{4})(?:_u16)?\b")
# An argument that holds no base: a reference, a string, a char, a number, or a constant.
NO_BASE = re.compile(r"\s*(?:&|r?#*\"|'|[0-9]|(?:true|false|None)\s*$)")
NUMBER = re.compile(r"\b0x([0-9a-f]{3}|[0-9a-f]{4})(?:_?(?:u16|u32|u64|usize|i32|i64))?\b")
STRING = re.compile(r'"(?:resp_)?([0-9a-f]{3}|[0-9a-f]{4})(?:_[a-z_]+)?"')
# A name with an addition, as in `suffix + 10`, and one term of an addition: a constant or a name,
# with its call, method calls, and cast, as in `+ u16::try_from(index).unwrap()` or `+ index as u16`.
ADDED = re.compile(r"\b(?<![+\w])[a-z_][a-z0-9_]*\b(?=\s*\+(?![=+]))")
ATOM = re.compile(r"\s*\+(?!=)\s*(?:(0x[0-9a-f]+|[0-9]+)(?:_u16|_u32|_usize)?\b|[a-z_][a-z0-9_]*(?:::[a-z_]\w*)*)")
TAIL = re.compile(r"\s*(?:::<[^>]*>)?\s*\(|\.[a-z_]\w*|\s+as\s+[a-z0-9]+\b")
# `0x3150..` steps through the 16-block of the number.
RANGE = re.compile(r"\s*\.\.")
RANGE_ANYWHERE = re.compile(r"[\w)]\s*\.\.")
# `let PATTERN =` and `for PATTERN in`: the names that the pattern binds.
BINDING = re.compile(r"\b(let|for)\s+((?:mut\s+)?(?:[a-z_][a-z0-9_]*|\([^=]*?\)))\s*(?::[^=;]*)?(?:=(?!=)|\bin\b)")
CALL = re.compile(r"\b([a-z_][a-z0-9_]*)\s*(?:::<[^>]*>)?\s*\(")
CHAR = re.compile(r"'(?:\\.|[^'\\])'")
RAW = re.compile(r'r(#*)"')
LITERAL_START = re.compile(r"/[/*]|\"|'|r#*\"")
BLANK = re.compile(r"[^\n]")
ARGUMENT_MARK = re.compile(r"[()\[\]{},]")
DERIVED_MARK = re.compile(r"[()\[\];{]")
OUTSIDE = "the code outside a test"
# A row of `sequence_rows!`, as `create_volume: 0x5e00`: the name of the command and its base.
SEQUENCE_ROWS = re.compile(r"\bsequence_rows!\s*\(")
SEQUENCE_ROW = re.compile(r"\b([a-z_][a-z0-9_]*)\s*:\s*(0x[0-9a-f]{4})(?:_u16)?\b")
FIXTURE_ID = re.compile(r"018f0000-0000-7001-8000-00000000([0-9a-f]{4})\b")
# The functions of `LEAD_FILE` that compute a test ID from a lead, and the digit count of the lead.
LEAD_FILE = "shared_tests/test_leads.rs"
LEAD_FUNCTIONS = {"lead_prefix": 3, "lead_suffix": 3, "block_suffix": 4}
# A file of test code has `tests` in its path, as `shared_tests/support.rs` or `undo_tests.rs`.
TEST_CODE = re.compile(r"tests")
# The marks around a lead number that the guard reads: an argument, an item, a value, or a match arm.
PERMITTED_BEFORE = re.compile(r"(?:[(\[{,:]|=>|[=!]=|(?<![=!<>+\-*/%&|^])=)\s*$")
PERMITTED_AFTER = re.compile(r"\s*(?:[)\]},;{]|=>|&&|\|\|)")
LEAD_FIELD = re.compile(r"\b([a-z_][a-z0-9_]*)\s*:\s*0x([0-9a-f]{3}|[0-9a-f]{4})(?:_?u16|_?u32)?\s*[,}]")
# A lead in a `let` or a `for`, and a lead of a field or of a `const` or a `static`, which is outside
# the test that uses it and so gets no step of that test.
LEADS = ("lead3", "lead4", "field", "constant")
STRUCT = re.compile(r"\bstruct\s+[A-Z]\w*\s*(?:<[^>{]*>)?\s*\{")
# A name of type `u16`: a parameter, a field, or a `let` with that type.
U16_NAME = re.compile(r"\b([a-z_][a-z0-9_]*)\s*:\s*u16\b")
CONSTANT = re.compile(r"\b(?:const|static)\s+([A-Za-z_]\w*)\s*:[^=;]*=([^;]*);")
# An operator after or before an operand, and a method of a receiver. `&` and `*` before a name and
# `-` with no operand before it are references, dereferences, and negations.
OPERAND_AFTER = re.compile(r"(?:\s+as\s+\w+)?\s*(?:<<=?|>>=?|[+\-*/%^|&]=?)(?![>&|])")
OPERAND_BEFORE = re.compile(r"(?:[\w)\]]\s*(?:[+\-*/%^|&]|<<|>>)|\.\.=?)\s*$")
# A closure parameter, as `|base|`, is no operand of `|`.
CLOSURE_PARAMETER = re.compile(r"[|,]\s*$")
METHOD = re.compile(r"\s*\.\s*[a-z_]\w*\s*(?:::<[^>]*>)?\s*\(")
NAME_RANGE = re.compile(r"(?<![\w.])([a-z_][a-z0-9_]*)\s*\.\.(?!\.)")
PARSE = re.compile(r"\bfrom_str_radix\s*\(")
# The calls that keep each item of their receiver.
ITERATION = (".into_iter()", ".iter()", ".copied()", ".cloned()", ".rev()")
# A constant that the guard reads as a step, as in `suffix + 1`, with no other operator after it.
CONSTANT_STEP = re.compile(r"\s*\+\s*(0x[0-9a-f]{1,2}|[0-9]{1,2})(?:_?u16|_?u32)?\b(?!\s*(?:<<|>>|[+\-*/%^|&]|\.\.|\.\s*[a-z_]))")
PARSE_TAIL = re.compile(r"(?:\s*\.\s*[a-z_]\w*\s*\(\s*\))*")

# A larger constant is not a step of a suffix.
LARGEST_STEP = 0x40


def skip_literal(text: str, index: int) -> int:
    """The index after the string, raw string, char, or line comment at `index`, or `index`."""
    if text.startswith("//", index):
        end = text.find("\n", index)
        return len(text) if end < 0 else end
    raw = RAW.match(text, index)
    if raw and not (index > 0 and (text[index - 1].isalnum() or text[index - 1] == "_")):
        return text.index('"' + raw.group(1), raw.end()) + 1 + len(raw.group(1))
    if text[index] == '"':
        cursor = index + 1
        while text[cursor] != '"':
            cursor += 2 if text[cursor] == "\\" else 1
        return cursor + 1
    char = CHAR.match(text, index)
    return char.end() if char else index


def literals(text: str):
    """Each comment and literal of `text`: its start, its end, and whether it is a comment."""
    index = 0
    while found := LITERAL_START.search(text, index):
        start = found.start()
        if text.startswith("/*", start):
            depth, end = 0, start
            while end < len(text):
                if text.startswith("/*", end):
                    depth, end = depth + 1, end + 2
                elif text.startswith("*/", end):
                    depth, end = depth - 1, end + 2
                    if depth == 0:
                        break
                else:
                    end += 1
            yield start, end, True
        else:
            end = skip_literal(text, start)
            if end == start:
                index = start + 1
                continue
            yield start, end, text.startswith("//", start)
        index = end


def code(text: str) -> str:
    """The text with each comment as spaces, so that each scan reads only code at its own index."""
    out, last = [], 0
    for start, end, comment in literals(text):
        out.append(text[last:start])
        out.append(BLANK.sub(" ", text[start:end]) if comment else text[start:end])
        last = end
    out.append(text[last:])
    return "".join(out)


def bare(text: str) -> str:
    """The code with the content of each string and char as spaces, at the same indexes, so that a
    scan of functions, calls, and steps does not read SQL or other text in a string. A scan of the
    bare text needs to skip no literal."""
    out, last = [], 0
    for start, end, _ in literals(text):
        quote = "'" if text[start] == "'" else '"'
        out.append(text[last:start] + quote + BLANK.sub(" ", text[start + 1 : end - 1]) + quote)
        last = end
    out.append(text[last:])
    return "".join(out)


def block_end(text: str, start: int, opening: str = "{", closing: str = "}") -> int:
    """The index of the bracket that closes the bracket at `start`, in a bare text."""
    depth = 0
    for bracket in re.finditer(f"[{re.escape(opening + closing)}]", text[start:]):
        depth += 1 if bracket.group(0) == opening else -1
        if depth == 0:
            return start + bracket.start()
    raise SystemExit(f"the block at {start} has no end")


def arguments(text: str, opening: int) -> list[tuple[int, int]]:
    """The spans of the top-level arguments of the call or the function whose `(` is at `opening`."""
    spans, depth, start = [], 0, opening + 1
    close = block_end(text, opening, "(", ")")
    for mark in ARGUMENT_MARK.finditer(text, opening + 1, close):
        if mark.group(0) in "([{":
            depth += 1
        elif mark.group(0) in ")]}":
            depth -= 1
        elif depth == 0:
            spans.append((start, mark.start()))
            start = mark.end()
    if text[start:close].strip():
        spans.append((start, close))
    return spans


def body_start(text: str, opening: int) -> int | None:
    """The index of the `{` of the body of the function whose parameter list opens at `opening`, or
    None for a declaration with no body. A `;` of a return type, as in `[KeptState; 2]`, does not end it."""
    index, depth = block_end(text, opening, "(", ")") + 1, 0
    while index < len(text) and not (depth == 0 and text[index] in "{;"):
        depth += text[index] in "([" and 1 or text[index] in ")]" and -1 or 0
        index += 1
    return index if index < len(text) and text[index] == "{" else None


def functions(text: str, carriers: set[str]):
    """Each function with a body: its key, the position of each base parameter, and its body. A base
    parameter is a `u16` or a struct of `carriers`.

    The key is the name and the count of the parameters, because two modules can have one function
    name. A `self` parameter has no position, so the positions are those of a method call. A parameter
    whose name starts with `lead` is a Fixture lead, and the lead claims its prefixes.
    """
    for match in FUNCTION.finditer(text):
        start = body_start(text, match.end() - 1)
        if start is None:
            continue
        parameters = [text[start:end] for start, end in arguments(text, match.end() - 1)]
        if parameters and SELF.match(parameters[0]):
            parameters = parameters[1:]
        positions = {}
        for position, parameter in enumerate(parameters):
            found = PARAMETER.fullmatch(parameter)
            if found and found.group(2) in carriers and not found.group(1).startswith("lead"):
                positions[found.group(1)] = position
        yield f"{match.group(1)}/{len(parameters)}", positions, start, block_end(text, start)


# A step: the largest constant that code adds to a base, and whether code adds a name to it. A name
# steps to the end of the 16-block of the base and its constant, because the tests space their bases
# by 0x10.
NO_STEP = (0, False)


def join(*steps: tuple[int, bool]) -> tuple[int, bool]:
    return max((constant for constant, _ in steps), default=0), any(named for _, named in steps)


def add(one: tuple[int, bool], other: tuple[int, bool]) -> tuple[int, bool]:
    return min(one[0] + other[0], LARGEST_STEP), one[1] or other[1]


def chain(text: str, index: int) -> tuple[tuple[int, bool], int]:
    """The step of the additions that start at `index`, and the index after them: `+ 0x30 + index as
    u16` gives the constant 0x30 and a name. A constant above 0x40 is not a step."""
    constant, named = 0, False
    while atom := ATOM.match(text, index):
        index = atom.end()
        if atom.group(1):
            number = int(atom.group(1), 0)
            constant += number if number <= LARGEST_STEP else 0
            continue
        named = True
        while tail := TAIL.match(text, index):
            index = block_end(text, tail.end() - 1, "(", ")") + 1 if tail.group(0).endswith("(") else tail.end()
    return (min(constant, LARGEST_STEP), named), index


def body_steps(body: str) -> list[tuple[int, bool]]:
    """The step of each addition to a name in `body`, as in `first_base + 0x10` or `base + offset`."""
    return [chain(body, match.end())[0] for match in ADDED.finditer(body)]


def bindings(body: str):
    """Each `let` and `for` binding of `body`: its keyword, its pattern, the names of the pattern, and
    the start and the end of its value."""
    for binding in BINDING.finditer(body):
        end, depth = len(body), 0
        for mark in DERIVED_MARK.finditer(body, binding.end()):
            if mark.group(0) in "([":
                depth += 1
            elif mark.group(0) in ")]":
                depth -= 1
            elif depth == 0 and mark.group(0) in (";{" if binding.group(1) == "for" else ";"):
                end = mark.start()
                break
        names = set(re.findall(r"\b[a-z_][a-z0-9_]*\b", binding.group(2))) - {"mut"}
        yield binding.group(1), binding.group(2), names, binding.end(), end


def derived(body: str) -> set[str]:
    """The names that `body` binds from an addition or a range, as `base` in
    `for (base, _) in [(first_base, false), (first_base + 0x10, true)]`, or changes with `+=`."""
    names = set(re.findall(r"\b([a-z_][a-z0-9_]*)\s*\+=", body))
    for _, _, bound, start, end in bindings(body):
        if ATOM.search(body, start, end) or RANGE_ANYWHERE.search(body, start, end):
            names |= bound
    return names


def argument_step(argument: str, largest: tuple[int, bool], changed: set[str]) -> tuple[int, bool] | None:
    """The step that an argument adds to the base that it gives: the addition after a name, plus the
    largest addition of the function for a name of `changed`. Another expression, such as a struct
    literal, can hold the base plus the largest addition. None for an argument that holds no base,
    because the call is to another function with the same key."""
    if given := NAME_ARGUMENT.match(argument):
        addition = chain(argument, given.end())[0]
        return add(largest, addition) if given.group(1) in changed else addition
    return None if NO_BASE.match(argument) else largest


def calls(body: str):
    """Each call in `body`: the key of the function, and the position, the index, and the text of each
    argument."""
    for match in CALL.finditer(body):
        spans = arguments(body, match.end() - 1)
        for position, (start, end) in enumerate(spans):
            yield f"{match.group(1)}/{len(spans)}", position, start, body[start:end]


def helper_steps(sources: dict[str, str]) -> dict[tuple[str, int], tuple[int, bool]]:
    """The step of each function with a base parameter, by its key and the position of the
    parameter, as the module text gives it."""
    carriers = {"u16"} | {name for text in sources.values() for name in U16_STRUCT.findall(text)}
    positions: dict[str, set[int]] = {}
    own: dict[str, tuple[int, bool]] = {}
    passes: dict[str, set[tuple[str, int, tuple[int, bool]]]] = {}
    for text in sources.values():
        for name, parameters, start, end in functions(text, carriers):
            if not parameters:
                continue
            body = text[start:end]
            positions.setdefault(name, set()).update(parameters.values())
            largest = join(*body_steps(body))
            own[name] = join(own.get(name, NO_STEP), largest)
            changed = derived(body)
            for callee, position, _, argument in calls(body):
                if (extra := argument_step(argument, largest, changed)) is not None:
                    passes.setdefault(name, set()).add((callee, position, extra))
    steps = dict(own)
    for _ in range(len(steps) + 1):
        moved = False
        for name, passed in passes.items():
            called = [
                add(steps[callee], extra) for callee, position, extra in passed if position in positions.get(callee, ())
            ]
            best = join(own[name], *called)
            if best != steps[name]:
                steps[name], moved = best, True
        if not moved:
            break
    return {(name, position): steps[name] for name, places in positions.items() for position in places}


def direct_steps(body: str, start: int, steps: dict) -> dict[int, tuple[int, bool]]:
    """The step of each 4-hex number that is a direct argument of a function with a base parameter,
    as in `set_current_chapter_call(&store, 0x1240)`, by its index."""
    direct: dict[int, tuple[int, bool]] = {}
    for callee, position, offset, argument in calls(body):
        parameter_step = steps.get((callee, position))
        literal = LITERAL_ARGUMENT.match(argument)
        if parameter_step is not None and literal and not argument[chain(argument, literal.end())[1] :].strip():
            index = start + offset + literal.start(1)
            direct[index] = join(direct.get(index, NO_STEP), parameter_step)
    # The macro gives the base of a row as the last argument of the builder of the command.
    for rows in SEQUENCE_ROWS.finditer(body):
        for row in SEQUENCE_ROW.finditer(body, rows.end(), block_end(body, rows.end() - 1, "(", ")")):
            builder = [steps[key] for count in (2, 3) if (key := (f"{row.group(1)}_call/{count}", count - 1)) in steps]
            if not builder:
                raise SystemExit(f"the row `{row.group(0)}` of sequence_rows! has no builder `{row.group(1)}_call`")
            index = start + row.start(2)
            direct[index] = join(direct.get(index, NO_STEP), *builder)
    return direct


def test_steps(body: str, start: int, steps: dict) -> tuple[tuple[int, bool], dict[int, tuple[int, bool]]]:
    """The step of each other number of the test, and `direct_steps`. The step is the largest
    constant that the test adds, and the step of each function that gets a name of the test, as in
    `helper_steps`. A name that the test adds to other data, such as `count + index`, is not a step
    of its numbers."""
    passed = []
    largest = (join(*body_steps(body))[0], False)
    changed = derived(body)
    for callee, position, _, argument in calls(body):
        parameter_step = steps.get((callee, position))
        if parameter_step is None or LITERAL_ARGUMENT.match(argument):
            continue
        if (extra := argument_step(argument, largest, changed)) is not None:
            passed.append(add(parameter_step, extra))
    return join(largest, *passed), direct_steps(body, start, steps)


def claims(value: str, number: bool, offset: tuple[int, bool]) -> range:
    start = int(value, 16)
    if len(value) == 3:
        return range(start * 16, start * 16 + (0x80 if number else 16))
    if not number:
        return range(start, start + 1)
    last = start + offset[0]
    return range(start, (last | 0xF if offset[1] else last) + 1)


def split_items(text: str, start: int, end: int) -> list[tuple[int, int]]:
    """The spans of the top-level items of `text[start:end]` between its commas."""
    spans, depth, item = [], 0, start
    for mark in re.finditer(r"[()\[\]{},]", text[start:end]):
        index = start + mark.start()
        if mark.group(0) in "([{":
            depth += 1
        elif mark.group(0) in ")]}":
            depth -= 1
        elif depth == 0:
            spans.append((item, index))
            item = index + 1
    if text[item:end].strip():
        spans.append((item, end))
    return spans


def join_kinds(kinds):
    """One kind for the items of a list: a lead if one item is a lead, and item by item for tuples."""
    kinds = [kind for kind in kinds if kind]
    if not kinds:
        return None
    if all(isinstance(kind, tuple) and kind[0] == "tuple" for kind in kinds):
        width = max(len(kind[1]) for kind in kinds)
        return ("tuple", [join_kinds([kind[1][i] for kind in kinds if i < len(kind[1])]) for i in range(width)])
    if all(isinstance(kind, tuple) and kind[0] == "list" for kind in kinds):
        return ("list", join_kinds([kind[1] for kind in kinds]))
    return next((kind for kind in kinds if kind in LEADS), kinds[0])


def kind_of(text: str, start: int, end: int, names: dict):
    """What the expression `text[start:end]` holds: "lead" for a lead number or a lead name,
    ("list", kind) for a list or an iterator of items of that kind, ("tuple", [kind, ...]), or None.
    A call other than `zip`, `chain`, `enumerate`, and those of `ITERATION` gives None."""
    while start < end and text[start] in " \n\t&":
        start += 1
    while end > start and text[end - 1] in " \n\t":
        end -= 1
    value = text[start:end]
    for adapter in ITERATION:
        if value.endswith(adapter):
            return kind_of(text, start, end - len(adapter), names)
    if number := NUMBER.fullmatch(value):
        return f"lead{len(number.group(1))}"
    if re.fullmatch(r"(?:[a-z_][a-z0-9_]*\.)*([a-z_][a-z0-9_]*)", value):
        return names.get(value.rsplit(".", 1)[-1])
    if value.endswith(".enumerate()"):
        inner = kind_of(text, start, end - len(".enumerate()"), names)
        return ("list", ("tuple", [None, inner[1] if inner and inner[0] == "list" else None]))
    if value.endswith(")"):
        opening = start + value.rfind("(")
        while block_end(text, opening, "(", ")") != end - 1:
            opening = text.rfind("(", start, opening)
        adapter = re.search(r"\.\s*(zip|chain)\s*$", text[start:opening])
        if adapter:
            left = kind_of(text, start, start + adapter.start(), names)
            right = kind_of(text, opening + 1, end - 1, names)
            items = [kind[1] if kind and kind[0] == "list" else None for kind in (left, right)]
            if adapter.group(1) == "zip":
                return ("list", ("tuple", items)) if any(items) else None
            return ("list", join_kinds(items)) if any(items) else None
        if opening == start:
            items = split_items(text, start + 1, end - 1)
            if len(items) == 1 and not text[items[0][1] : end - 1].strip():
                return kind_of(text, items[0][0], items[0][1], names)
            kinds = [kind_of(text, a, b, names) for a, b in items]
            return ("tuple", kinds) if any(kinds) else None
        return None
    if value.startswith("[") and value.endswith("]") and block_end(text, start, "[", "]") == end - 1:
        repeat = re.search(r";", value)
        items = split_items(text, start + 1, end - 1)
        if repeat and len(items) == 1:
            return ("list", kind_of(text, start + 1, start + repeat.start(), names))
        kind = join_kinds([kind_of(text, a, b, names) for a, b in items])
        return ("list", kind) if kind else None
    return None


def split_pattern(pattern: str):
    """A pattern as a name, as a list of its items, or as None for another pattern."""
    pattern = pattern.strip().removeprefix("&").strip().removeprefix("mut ").strip()
    if re.fullmatch(r"[a-z_][a-z0-9_]*", pattern):
        return pattern
    if not (pattern.startswith("(") and pattern.endswith(")")):
        return None
    return [split_pattern(pattern[a:b]) for a, b in split_items(pattern, 1, len(pattern) - 1)]


def assign(pattern, kind, names: dict) -> bool:
    """Gives each name of `pattern` its part of `kind`, and whether a name got a new kind."""
    if isinstance(pattern, str):
        if kind and pattern != "_" and names.get(pattern) != kind:
            names[pattern] = kind
            return True
        return False
    if isinstance(pattern, list) and isinstance(kind, tuple) and kind[0] == "tuple":
        changed = False
        for part, part_kind in zip(pattern, kind[1]):
            changed |= assign(part, part_kind, names)
        return changed
    return False


def lead_names(plain: str) -> dict:
    """The names of a file and what each holds of a lead (see `kind_of`): a `let`, `for`, `const`,
    or `static` binding, and a field whose value is a lead number, as `lead` in `Runs { lead: 0xd93 }`."""
    names = {found.group(1): "field" for found in LEAD_FIELD.finditer(plain)}
    names |= {found.group(1): "constant" for found in CONSTANT.finditer(plain) if NUMBER.search(found.group(2))}
    found = [
        (keyword == "for", split_pattern(pattern), start, end) for keyword, pattern, _, start, end in bindings(plain)
    ]
    for _ in range(len(found) + 1):
        changed = False
        for iterated, pattern, start, end in found:
            kind = kind_of(plain, start, end, names)
            if iterated:
                kind = kind[1] if isinstance(kind, tuple) and kind[0] == "list" else None
            changed |= assign(pattern, kind, names)
        if not changed:
            break
    return names


def function_spans(plain: str):
    """The start of the parameter list and the start of the body of each function of `plain`."""
    for match in FUNCTION.finditer(plain):
        if (start := body_start(plain, match.end() - 1)) is not None:
            yield match.end() - 1, start


def refused(name: str, plain: str, steps: dict) -> list[str]:
    """Each use of a lead in a file of test code that the check does not read, one line each, by the
    rules of the module text. `steps` gives the step of each function with a base parameter."""
    if not TEST_CODE.search(name) or name == LEAD_FILE:
        return []
    found: dict[int, str] = {}

    def refuse(index: int, form: str) -> None:
        line_end = plain.find("\n", index) % (len(plain) + 1)
        found.setdefault(index, f"{name}:{plain.count(chr(10), 0, index) + 1}: {form}: `{plain[index:line_end][:40].strip()}`")

    for match in NUMBER.finditer(plain):
        if not (PERMITTED_BEFORE.search(plain, max(0, match.start() - 40), match.start()) and PERMITTED_AFTER.match(plain, match.end())):
            refuse(match.start(), "a lead number in a form that the guard does not read")
    for call in CALL.finditer(plain):
        digits = LEAD_FUNCTIONS.get(call.group(1))
        spans = arguments(plain, call.end() - 1) if digits else []
        if spans and (number := NUMBER.fullmatch(plain[spans[0][0] : spans[0][1]].strip())) and len(number.group(1)) != digits:
            refuse(spans[0][0], f"a lead of another digit count than the {digits} of `{call.group(1)}`")
    for callee, position, offset, argument in calls(plain):
        step = steps.get((callee, position))
        lead = NUMBER.fullmatch(argument.strip())
        if step and lead and len(lead.group(1)) == 3 and (step[0] >= 8 or step[1]):
            index = offset + argument.index(lead.group(0))
            refuse(index, "a Fixture lead as the argument of a function that adds 8 or more to it")
    kinds = lead_names(plain)
    leads = {name for name, kind in kinds.items() if kind in LEADS}
    tests = [(plain.index("{", match.end()), block_end(plain, plain.index("{", match.end()))) for match in TEST.finditer(plain)]
    parameters = [
        (body, block_end(plain, body), {found.group(1) for found in U16_NAME.finditer(plain, opening, body)})
        for opening, body in function_spans(plain)
    ]

    def parameter(name: str, index: int) -> bool:
        """Whether `name` at `index` is a u16 parameter of its function that no `let` rebinds before it."""
        return any(
            start < index < end and name in found and not re.search(rf"\blet\s+(?:mut\s+)?{name}\b", plain[start:index])
            for start, end, found in parameters
        )

    fields = {field for struct in STRUCT.finditer(plain) for field in U16_NAME.findall(plain, struct.end(), block_end(plain, struct.end() - 1))}
    for use in re.finditer(rf"\.\s*({'|'.join(map(re.escape, sorted(fields)))})\b(?!\s*\()", plain) if fields else []:
        if OPERAND_AFTER.match(plain, use.end()) or METHOD.match(plain, use.end()):
            refuse(use.start(1), "a u16 field as an operand or a receiver")
    names = sorted(leads | {name for _, _, found in parameters for name in found})
    if names:
        for use in re.finditer(rf"(?<![\w])(?:{'|'.join(map(re.escape, names))})\b(?!\s*(?:\(|::|!|:(?!:)))", plain):
            lead = use.group(0) in leads
            if not lead and not parameter(use.group(0), use.start()):
                continue
            step = CONSTANT_STEP.match(plain, use.end())
            if step and int(step.group(1), 0) <= LARGEST_STEP and (
                not use.group(0).startswith("lead") and parameter(use.group(0), use.start())
                or kinds.get(use.group(0)) == "lead4"
                and any(
                    start < use.start() < end and re.search(rf"\b(?:let|for)\b[^=;]*\b{use.group(0)}\b", plain[start : use.start()])
                    for start, end in tests
                )
            ):
                continue
            before = plain[max(0, use.start() - 8) : use.start()]
            after = OPERAND_AFTER.match(plain, use.end())
            if after and after.group(0).strip() == "|" and CLOSURE_PARAMETER.search(before):
                after = None
            if not lead:
                before = before.removesuffix("=").rstrip(".") if re.search(r"\.\.=?$", before) else before
            if after or OPERAND_BEFORE.search(before) or (lead and METHOD.match(plain, use.end())):
                refuse(use.start(), "a lead name or a u16 name as an operand or a receiver")
    for match in NAME_RANGE.finditer(plain):
        if match.group(1) in leads or parameter(match.group(1), match.start()):
            refuse(match.start(), "a range that starts at a lead name or a u16 name")
    for match in PARSE.finditer(plain):
        after = PARSE_TAIL.match(plain, block_end(plain, match.end() - 1, "(", ")") + 1).end()
        if OPERAND_AFTER.match(plain, after):
            refuse(match.start(), "a number that code parses from a string as an operand")
    return [found[index] for index in sorted(found)]


def check(source_dir: Path) -> tuple[list[str], set[int], list[str]]:
    """The collisions, one line each, each suffix that a test claims, and each computed lead that
    the guard refuses."""
    owners: dict[int, dict[tuple[str, str], str]] = {}
    fixture = source_dir.parent / "tests/fixture.sql"
    if fixture.exists():
        for match in FIXTURE_ID.finditer(fixture.read_text(encoding="utf-8")):
            owner = owners.setdefault(int(match.group(1), 16), {})
            owner.setdefault(("tests/fixture.sql", "the fixture database"), f"`{match.group(0)}`")
    sources = {
        path.relative_to(source_dir).as_posix(): code(path.read_text(encoding="utf-8"))
        for path in sorted(source_dir.rglob("*.rs"))
    }
    bare_sources = {name: bare(text) for name, text in sources.items()}
    steps = helper_steps(bare_sources)
    refusals = [line for name, text in bare_sources.items() for line in refused(name, text, steps)]
    for name, text in sources.items():
        tests, plain = [], bare_sources[name]
        for match in TEST.finditer(plain):
            start = plain.index("{", match.end())
            end = block_end(plain, start)
            tests.append((start, end, match.group(1) or match.group(2), *test_steps(plain[start:end], start, steps)))
        # A number outside a test gets the step of the function that it is a direct argument of.
        outside = direct_steps(plain, 0, steps)
        for pattern, number in ((NUMBER, True), (STRING, False)):
            for match in pattern.finditer(text):
                test, offset = next(
                    ((t, direct.get(match.start(), named)) for s, e, t, named, direct in tests if s <= match.start() <= e),
                    (OUTSIDE, outside.get(match.start(), NO_STEP)),
                )
                if number:
                    offset = add(offset, chain(plain, match.end())[0])
                    if RANGE.match(plain, match.end()):
                        offset = join(offset, (0, True))
                line = text.count("\n", 0, match.start()) + 1
                for suffix in claims(match.group(1), number, offset):
                    owners.setdefault(suffix, {}).setdefault((name, test), f"`{match.group(0)}` ({name}:{line})")
    collisions: dict[tuple, list[int]] = {}
    for suffix, claimed in owners.items():
        keys = sorted(claimed)
        for first in range(len(keys)):
            for second in range(first + 1, len(keys)):
                one, other = keys[first], keys[second]
                if OUTSIDE in (one[1], other[1]) and one[0] == other[0]:
                    continue
                pair = (one, other, claimed[one], claimed[other])
                collisions.setdefault(pair, []).append(suffix)
    lines = [
        f"{one[0]}::{one[1]} and {other[0]}::{other[1]} claim the suffixes "
        f"{min(suffixes):04x} to {max(suffixes):04x}: {first} and {second}"
        for (one, other, first, second), suffixes in sorted(collisions.items())
    ]
    return lines, set(owners), refusals


def free_leads(claimed: set[int], count: int) -> list[str]:
    """Fixture leads whose 8 prefixes no test claims."""
    return [
        f"0x{lead:03x}"
        for lead in range(0x100, 0x1000, 8)
        if not claimed.intersection(range(lead * 16, lead * 16 + 0x80))
    ][:count]


def main() -> None:
    source_dir = Path(sys.argv[1]) if sys.argv[1:] else SOURCE_DIR
    collisions, claimed, refusals = check(source_dir)
    if refusals:
        raise SystemExit(
            "A store test computes a test ID in a form that the guard cannot read:\n"
            + "\n".join(refusals)
            + "\nName each lead in a list, or use lead_prefix, lead_suffix, or block_suffix of shared_tests/test_leads.rs."
        )
    if collisions:
        raise SystemExit(
            "Two store tests make the same test IDs, so the second of the two in one run fails:\n"
            + "\n".join(collisions)
            + "\nMove one of the two to free values. Free Fixture leads: "
            + ", ".join(free_leads(claimed, 8))
        )
    print(f"verified the test ID suffixes of the store tests: {len(claimed)} claimed, no collision")


if __name__ == "__main__":
    main()
