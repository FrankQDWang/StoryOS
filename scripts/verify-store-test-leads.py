#!/usr/bin/env python3
"""Finds two store tests that make the same test IDs (issue 2234).

The store tests of crates/storyos-adapter-postgres share one database. A test makes its IDs,
idempotency keys, and nonces from a 4-hex suffix, such as `8a09` in
`018f0000-0000-7001-8000-000000008a09`. When two tests make the same suffix, the second of the
two in one run fails, and it passes alone.

The check reads the code of each test function, with no comments, and takes each hex value as
the suffixes that it claims:

- a 3-hex string, such as `"3f1"` or `"resp_3f1"`, is a prefix: the 16 suffixes `3f10` to `3f1f`;
- a 4-hex string, such as `"c900"`, is one suffix;
- a 3-hex number, such as `0x3f0`, is a Fixture lead: the 8 prefixes `3f0` to `3f7`;
- a 4-hex number, such as `0x3114`, is a base: the suffixes from it to it plus the largest step
  of its test.

A step is a constant up to 0x40 that the test adds to a name (`suffix + 10`), or the largest step
that a function adds to its `u16` parameter, for each function that the test calls, also through
the functions that it calls (`set_current_chapter_call` issues `base + 9`). A name that a test or
function adds to a value (`0x7061 + index`, `base + offset`), and a range (`0x3150..`), step
through the 16-block of the value.

A value outside each test function, as in a helper of the test file, belongs to the code outside a
test of that file. An ID of tests/fixture.sql, such as `018f0000-0000-7001-8000-000000000101`, is
a suffix of the fixture database. The check fails when two tests claim one suffix.
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE_DIR = ROOT / "crates/storyos-adapter-postgres/src"
TEST = re.compile(
    r"#\[tokio::test[^\]]*\]\s*(?:#\[[^\]]*\]\s*)*(?:pub(?:\([^)]*\))?\s+)?async\s+fn\s+(\w+)"
)
FUNCTION = re.compile(r"\bfn\s+(\w+)\s*(?:<[^>{]*>)?\s*\(")
BODY = re.compile(r"[{;]")
SELF = re.compile(r"\s*&?\s*(?:'\w+\s+)?(?:mut\s+)?self\b")
U16_PARAMETER = re.compile(r"\s*(?:mut\s+)?([a-z_][a-z0-9_]*)\s*:\s*u16\s*")
# An argument that gives a name, as in `base` or `base + 9`, and a 4-hex number, as in `0x1240`.
PASSED = re.compile(r"\s*&?\s*([a-z_][a-z0-9_]*)\s*(?:\+\s*(0x[0-9a-f]+|[0-9]+|[a-z_]\w*))?\s*")
LITERAL_ARGUMENT = re.compile(r"\s*(0x[0-9a-f]{4}(?:_u16)?)\s*(?:\+\s*(0x[0-9a-f]+|[0-9]+))?\s*")
NUMBER = re.compile(r"\b0x([0-9a-f]{3}|[0-9a-f]{4})(?:_u16|_u32)?\b")
STRING = re.compile(r'"(?:resp_)?([0-9a-f]{3}|[0-9a-f]{4})(?:_[a-z_]+)?"')
# `suffix + 10`, `base + offset`: the name and the step.
STEP = re.compile(r"\b([a-z_][a-z0-9_]*)\s*\+\s*(0x[0-9a-f]+\b|[0-9]+\b|[a-z_][a-z0-9_]*\b(?!\s*\())")
# `0x7061 + index` and `0x3150..` step through the 16-block of the number.
NAMED_STEP = re.compile(r"\s*(?:\+\s*[a-z_]|\.\.)")
CALL = re.compile(r"\b([a-z_][a-z0-9_]*)\s*(?:::<[^>]*>)?\s*\(")
CHAR = re.compile(r"'(?:\\.|[^'\\])'")
OUTSIDE = "the code outside a test"
FIXTURE_ID = re.compile(r"018f0000-0000-7001-8000-00000000([0-9a-f]{4})\b")
# A larger constant is not a step of a suffix.
LARGEST_STEP = 0x40


def skip_literal(text: str, index: int) -> int:
    """The index after the string, raw string, char, or line comment at `index`, or `index`."""
    if text.startswith("//", index):
        end = text.find("\n", index)
        return len(text) if end < 0 else end
    raw = re.match(r'r(#*)"', text[index:])
    if raw and not (index > 0 and (text[index - 1].isalnum() or text[index - 1] == "_")):
        return text.index('"' + raw.group(1), index + len(raw.group(0))) + 1 + len(raw.group(1))
    if text[index] == '"':
        cursor = index + 1
        while text[cursor] != '"':
            cursor += 2 if text[cursor] == "\\" else 1
        return cursor + 1
    char = CHAR.match(text, index)
    return char.end() if char else index


def code(text: str) -> str:
    """The text with each comment as spaces, so that each scan reads only code at its own index."""
    out, index = [], 0
    while index < len(text):
        if text.startswith("/*", index):
            depth, end = 0, index
            while end < len(text):
                if text.startswith("/*", end):
                    depth, end = depth + 1, end + 2
                elif text.startswith("*/", end):
                    depth, end = depth - 1, end + 2
                    if depth == 0:
                        break
                else:
                    end += 1
            out.append(re.sub(r"[^\n]", " ", text[index:end]))
            index = end
            continue
        after = skip_literal(text, index)
        if after == index:
            out.append(text[index])
            after += 1
        elif text.startswith("//", index):
            out.append(" " * (after - index))
        else:
            out.append(text[index:after])
        index = after
    return "".join(out)


def bare(text: str) -> str:
    """The code with the content of each string and char as spaces, at the same indexes, so that a
    scan of functions, calls, and steps does not read SQL or other text in a string."""
    out, index = [], 0
    while index < len(text):
        after = skip_literal(text, index)
        if after == index:
            out.append(text[index])
            after += 1
        else:
            quote = "'" if text[index] == "'" else '"'
            out.append(quote + re.sub(r"[^\n]", " ", text[index + 1 : after - 1]) + quote)
        index = after
    return "".join(out)


def block_end(text: str, start: int, opening: str = "{", closing: str = "}") -> int:
    depth, index = 0, start
    while index < len(text):
        after = skip_literal(text, index)
        if after != index:
            index = after
            continue
        if text[index] == opening:
            depth += 1
        elif text[index] == closing:
            depth -= 1
            if depth == 0:
                return index
        index += 1
    raise SystemExit(f"the block at {start} has no end")


def arguments(text: str, opening: int) -> list[tuple[int, int]]:
    """The spans of the top-level arguments of the call or the function whose `(` is at `opening`."""
    spans, depth, start, index = [], 0, opening + 1, opening + 1
    close = block_end(text, opening, "(", ")")
    while index < close:
        after = skip_literal(text, index)
        if after != index:
            index = after
            continue
        if text[index] in "([{":
            depth += 1
        elif text[index] in ")]}":
            depth -= 1
        elif text[index] == "," and depth == 0:
            spans.append((start, index))
            start = index + 1
        index += 1
    if text[start:close].strip():
        spans.append((start, close))
    return spans


def functions(text: str):
    """Each function with a body: its key, the position of each `u16` base parameter, and its body.

    The key is the name and the count of the parameters, because two modules can have one function
    name. A `self` parameter has no position, so the positions are those of a method call. A parameter
    whose name starts with `lead` is a Fixture lead, and the lead claims its prefixes.
    """
    for match in FUNCTION.finditer(text):
        close = block_end(text, match.end() - 1, "(", ")")
        body = BODY.search(text, close)
        if not body or body.group(0) != "{":
            continue
        parameters = [text[start:end] for start, end in arguments(text, match.end() - 1)]
        if parameters and SELF.match(parameters[0]):
            parameters = parameters[1:]
        positions = {}
        for position, parameter in enumerate(parameters):
            found = U16_PARAMETER.fullmatch(parameter)
            if found and not found.group(1).startswith("lead"):
                positions[found.group(1)] = position
        yield f"{match.group(1)}/{len(parameters)}", positions, body.start(), block_end(text, body.start())


# A step: the largest constant that code adds to a base, and whether code adds a name to it. A name
# steps to the end of the 16-block of the base and its constant, because the tests space their bases
# by 0x10.
NO_STEP = (0, False)


def step(value: str | None) -> tuple[int, bool]:
    """The step of the right side of `name + value`: none, a constant up to 0x40, or a name."""
    if not value:
        return NO_STEP
    if value[0].isdigit():
        number = int(value, 0)
        return (number, False) if number <= LARGEST_STEP else NO_STEP
    return (0, True)


def join(*steps: tuple[int, bool]) -> tuple[int, bool]:
    return max((constant for constant, _ in steps), default=0), any(named for _, named in steps)


def add(one: tuple[int, bool], other: tuple[int, bool]) -> tuple[int, bool]:
    return min(one[0] + other[0], LARGEST_STEP), one[1] or other[1]


def calls(body: str):
    """Each call in `body`: the key of the function, and the position, the index, and the text of each
    argument."""
    for match in CALL.finditer(body):
        spans = arguments(body, match.end() - 1)
        for position, (start, end) in enumerate(spans):
            yield f"{match.group(1)}/{len(spans)}", position, start, body[start:end]


def helper_steps(sources: dict[str, str]) -> dict[tuple[str, int], tuple[int, bool]]:
    """The step that each function adds to the `u16` parameter at each position, also through the
    functions that it gives the parameter to."""
    steps: dict[tuple[str, int], tuple[int, bool]] = {}
    passes: dict[tuple[str, int], set[tuple[str, int, tuple[int, bool]]]] = {}
    for text in sources.values():
        for name, positions, start, end in functions(text):
            body = text[start:end]
            for match in STEP.finditer(body):
                if match.group(1) in positions:
                    key = (name, positions[match.group(1)])
                    steps[key] = join(steps.get(key, NO_STEP), step(match.group(2)))
            for callee, position, _, argument in calls(body):
                used = PASSED.fullmatch(argument)
                if used and used.group(1) in positions:
                    passes.setdefault((name, positions[used.group(1)]), set()).add(
                        (callee, position, step(used.group(2)))
                    )
    for _ in range(len(passes) + 1):
        changed = False
        for key, passed in passes.items():
            best = join(
                steps.get(key, NO_STEP),
                *(add(steps.get((callee, position), NO_STEP), extra) for callee, position, extra in passed),
            )
            if best != steps.get(key, NO_STEP):
                steps[key], changed = best, True
        if not changed:
            break
    return steps


def test_steps(body: str, start: int, steps: dict) -> tuple[tuple[int, bool], dict[int, tuple[int, bool]]]:
    """The step of each 4-hex number that is a direct argument of a call, by its index, and the step
    of each other number of the test: the constants that the test adds, and the steps of the
    parameters that get a name of the test. A name that the test adds to other data, such as
    `index + 1`, is not a step of its numbers."""
    direct: dict[int, tuple[int, bool]] = {}
    named = [step(match.group(2)) for match in STEP.finditer(body) if match.group(2)[0].isdigit()]
    for callee, position, offset, argument in calls(body):
        parameter_step = steps.get((callee, position), NO_STEP)
        literal = LITERAL_ARGUMENT.fullmatch(argument)
        if literal:
            index = start + offset + literal.start(1)
            direct[index] = join(direct.get(index, NO_STEP), add(parameter_step, step(literal.group(2))))
        elif PASSED.fullmatch(argument):
            named.append(parameter_step)
    return join(*named), direct


def claims(value: str, number: bool, offset: tuple[int, bool]) -> range:
    start = int(value, 16)
    if len(value) == 3:
        return range(start * 16, start * 16 + (0x80 if number else 16))
    if not number:
        return range(start, start + 1)
    last = start + offset[0]
    return range(start, (last | 0xF if offset[1] else last) + 1)


def check(source_dir: Path) -> tuple[list[str], set[int]]:
    """The collisions, one line each, and each suffix that a test claims."""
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
    for name, text in sources.items():
        tests, plain = [], bare_sources[name]
        for match in TEST.finditer(plain):
            start = plain.index("{", match.end())
            end = block_end(plain, start)
            tests.append((start, end, match.group(1), *test_steps(plain[start:end], start, steps)))
        for pattern, number in ((NUMBER, True), (STRING, False)):
            for match in pattern.finditer(text):
                test, offset = next(
                    ((t, direct.get(match.start(), named)) for s, e, t, named, direct in tests if s <= match.start() <= e),
                    (OUTSIDE, NO_STEP),
                )
                if number and NAMED_STEP.match(text, match.end()):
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
    return lines, set(owners)


def free_leads(claimed: set[int], count: int) -> list[str]:
    """Fixture leads whose 8 prefixes no test claims."""
    return [
        f"0x{lead:03x}"
        for lead in range(0x100, 0x1000, 8)
        if not claimed.intersection(range(lead * 16, lead * 16 + 0x80))
    ][:count]


def main() -> None:
    source_dir = Path(sys.argv[1]) if sys.argv[1:] else SOURCE_DIR
    collisions, claimed = check(source_dir)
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
