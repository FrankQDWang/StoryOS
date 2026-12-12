#!/usr/bin/env python3
"""Finds two store tests that make the same test IDs (issue 2234).

The store tests of crates/storyos-adapter-postgres share one database. A test makes its IDs,
idempotency keys, and nonces from a 4-hex suffix, such as `8a09` in
`018f0000-0000-7001-8000-000000008a09`. When two tests make the same suffix, the second of the
two in one run fails, and it passes alone.

The check reads each test function and takes each of its hex values as the suffixes it claims:

- a 3-hex string, such as `"3f1"` or `"resp_3f1"`, is a prefix: the 16 suffixes `3f10` to `3f1f`;
- a 4-hex string, such as `"c900"`, is one suffix;
- a 3-hex number, such as `0x3f0`, is a Fixture lead: the 8 prefixes `3f0` to `3f7`;
- a 4-hex number, such as `0x3114`, is a base: the suffixes from it to it plus the largest
  constant that the test adds to a name, such as `0x3114` to `0x311e` for `suffix + 10`.

A value outside each test function, as in a helper of the test file, belongs to the code outside a
test of that file. Comments do not count. An ID of tests/fixture.sql, such as
`018f0000-0000-7001-8000-000000000101`, is a suffix of the fixture database. The check fails when
two tests claim one suffix.
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE_DIR = ROOT / "crates/storyos-adapter-postgres/src"
TEST = re.compile(
    r"#\[tokio::test[^\]]*\]\s*(?:#\[[^\]]*\]\s*)*(?:pub(?:\([^)]*\))?\s+)?async\s+fn\s+(\w+)"
)
NUMBER = re.compile(r"\b0x([0-9a-f]{3}|[0-9a-f]{4})(?:_u16|_u32)?\b")
STRING = re.compile(r'"(?:resp_)?([0-9a-f]{3}|[0-9a-f]{4})(?:_[a-z_]+)?"')
CHAR = re.compile(r"'(?:\\.|[^'\\])'")
# `suffix + 10`: a test makes more suffixes from one base. A larger constant is not a suffix step.
OFFSET = re.compile(r"\b[a-z_][a-z0-9_]*\s*\+\s*(0x[0-9a-f]+|[0-9]+)\b")
LARGEST_OFFSET = 0x40
OUTSIDE = "the code outside a test"
FIXTURE_ID = re.compile(r"018f0000-0000-7001-8000-00000000([0-9a-f]{4})\b")


def skip_literal(text: str, index: int) -> int:
    """The index after the string, raw string, char, or comment at `index`, or `index`."""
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


def body_end(text: str, start: int) -> int:
    depth, index = 0, start
    while index < len(text):
        after = skip_literal(text, index)
        if after != index:
            index = after
            continue
        if text[index] == "{":
            depth += 1
        elif text[index] == "}":
            depth -= 1
            if depth == 0:
                return index
        index += 1
    raise SystemExit(f"the test body at {start} has no end")


def claims(value: str, number: bool, offset: int) -> range:
    if number:
        start = int(value, 16)
        return range(start * 16, start * 16 + 0x80) if len(value) == 3 else range(start, start + 1 + offset)
    start = int(value, 16)
    return range(start * 16, start * 16 + 16) if len(value) == 3 else range(start, start + 1)


def check(source_dir: Path) -> tuple[list[str], set[int]]:
    """The collisions, one line each, and each suffix that a test claims."""
    owners: dict[int, dict[tuple[str, str], str]] = {}
    fixture = source_dir.parent / "tests/fixture.sql"
    if fixture.exists():
        for match in FIXTURE_ID.finditer(fixture.read_text(encoding="utf-8")):
            owner = owners.setdefault(int(match.group(1), 16), {})
            owner.setdefault(("tests/fixture.sql", "the fixture database"), f"`{match.group(0)}`")
    for path in sorted(source_dir.rglob("*.rs")):
        text = path.read_text(encoding="utf-8")
        name = path.relative_to(source_dir).as_posix()
        tests = []
        for match in TEST.finditer(text):
            start = text.index("{", match.end())
            end = body_end(text, start)
            steps = [int(step, 0) for step in OFFSET.findall(text, start, end)]
            offset = max((step for step in steps if step <= LARGEST_OFFSET), default=0)
            tests.append((start, end, match.group(1), offset))
        for pattern, number in ((NUMBER, True), (STRING, False)):
            for match in pattern.finditer(text):
                line_start = text.rfind("\n", 0, match.start()) + 1
                if "//" in text[line_start : match.start()].replace("://", ""):
                    continue
                test, offset = next(((t, o) for s, e, t, o in tests if s <= match.start() <= e), (OUTSIDE, 0))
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
