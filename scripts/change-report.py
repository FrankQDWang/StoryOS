#!/usr/bin/env python3
"""Print the forms of a change that a review finds by reading: `scripts/change-report.py [BASE]` (issue 2829).

It reads the diff from the merge base of BASE (default: origin/main) to HEAD, and it fails nothing. `make check` prints it
before the Check Evidence Line. Each item is one line: `<file>:<line>: <text>`. A removed test has the file and the line
of the merge base, and each other item has those of HEAD. The groups:
- Removed tests: the tests of the merge base with a title that no test of HEAD has, also in another file. A row of an
  `each` table is a test, and its title is the title of the table with the first text of the row. A table that a function
  computes has the rows of its constants.
- Fixed waits: the added lines of a test that wait for a fixed time.
- Runtime component candidates: the added lines of product code that CODING_STANDARDS.md, "Complexity", can need a row
  for, and each new migration file. A comment line is not product code.
- Long files: the files above LONG_FILE_LINES that the change makes longer.
"""

from collections import namedtuple
import re
import subprocess
import sys

LONG_FILE_LINES = 800
WEB_SOURCE, WEB_TESTS, CRATES = "apps/web/src/", "apps/web/test/", "crates/"
MIGRATION = re.compile(r"crates/[^/]+/migrations/[^/]+")
STRING = r"""(?P<quote>["'`])(?P<title>(?:\\.|(?!(?P=quote)).)*)(?P=quote)"""
Pattern = namedtuple("Pattern", "group form expression")
TITLE, TABLE, ROW, RUST_TEST, WEB_WAIT, RUST_WAIT, WEB_RUNTIME, RUST_RUNTIME = (
    "title", "table", "row", "rust test", "web wait", "rust wait", "web runtime", "rust runtime")
PATTERNS = [Pattern(group, form, re.compile(expression, re.DOTALL)) for group, form, expression in (
    (TITLE, "it or test", r"(?<![\w.$])(?:it|test)(?:\.(?!each\b)\w+)*\(\s*" + STRING),
    (TABLE, "each", r"(?<![\w.$])(?:it|test|describe)(?:\.\w+)*\.each\b"),
    # The start of a row of a table, or of the constant that gives the rows.
    (ROW, "a text or a key", STRING),
    (ROW, "an array", r"\[\s*" + STRING),
    (ROW, "an object", r"\{[^\"'`{}\[\]]*?\b\w+:\s*" + STRING),
    (ROW, "a key with no quotes", r"(?P<title>\w+):"),
    (RUST_TEST, "a test attribute", r"#\[(?:\w+::)*test\b[^\n]*\]\s*(?:(?:#\[|//)[^\n]*\s+)*(?:pub(?:\([^)]*\))?\s+)?"
                                    r"(?:async\s+)?fn\s+(?P<title>\w+)"),
    (WEB_WAIT, "setTimeout with a number", r"\bsetTimeout\(.*,\s*\d[\d_]*\s*\)"),
    (RUST_WAIT, "sleep", r"\bsleep\("),
    (WEB_RUNTIME, "a timer", r"\b(?:setTimeout|setInterval|requestAnimationFrame|requestIdleCallback)(?:Impl)?\("),
    (WEB_RUNTIME, "a store", r"\b(?:localStorage|sessionStorage|indexedDB|BroadcastChannel|navigator\??\.locks)\b"),
    (RUST_RUNTIME, "an interval", r"\btokio::time::interval(?:_at)?\b"),
    (RUST_RUNTIME, "a task", r"\btokio::(?:task::)?spawn\b|\bspawn_blocking\b"),
)]
# The parts of TypeScript that the examination of a table needs: a text or a comment is one part.
PART = re.compile(r"""//[^\n]*|/\*.*?\*/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|=>|[()\[\]{}<>,]""", re.DOTALL)
COMMENT = re.compile(r"\s*(?://|/\*|\*)")
INLINE_TESTS = re.compile(r"^#\[cfg\(test\)\]\s*(?:#\[[^\n]*\]\s*)*mod\s+\w+\s*\{", re.MULTILINE)


def git(*arguments, given=None):
    return subprocess.run(["git", "-c", "core.quotepath=off", *arguments], input=given, capture_output=True,
                          check=True).stdout


def contents(commit, paths):
    """{path: text} of the files that the commit has."""
    output, files, position = git("cat-file", "--batch", given="".join(f"{commit}:{path}\n" for path in paths).encode()), {}, 0
    for path in paths:
        end = output.index(b"\n", position)
        header, position = output[position:end].decode(errors="replace"), end + 1
        if not header.endswith(" missing"):
            size = int(header.split()[-1])
            files[path], position = output[position:position + size].decode(errors="replace"), position + size + 1
    return files


def matches(group, text):
    return any(pattern.expression.search(text) for pattern in PATTERNS if pattern.group == group)


def row_title(row):
    for pattern in PATTERNS:
        if pattern.group == ROW and (match := pattern.expression.match(row)):
            return match["title"]
    # A row with no text, for example `[2, false]`, has its own code as the title.
    return " ".join(row.split())


def closed(text, start):
    """The position after the bracket that closes the one at `start`, and the position of each element in it."""
    depth, elements, begin = 0, [], start + 1
    for part in PART.finditer(text, start):
        if part[0] in "([{":
            depth += 1
        elif part[0] in ")]}":
            depth -= 1
        if depth == 0 or depth == 1 and part[0] == ",":
            elements.append((begin, part.start()))
            begin = part.end()
        if depth == 0:
            return part.end(), elements
    return None, []


def after_type(text, position):
    """The position after the type arguments of a call, for example `<[string, number]>`."""
    depth = 0
    for part in PART.finditer(text, position):
        depth += {"<": 1, ">": -1}.get(part[0], 0)
        if depth == 0:
            return part.start() if part[0] == "(" else part.end()
    return position


def rows(text, start):
    """(position, title) of each row of the array or the object at `start`."""
    for begin, end in closed(text, start)[1]:
        # A comment before the row is not a part of it.
        while (part := PART.match(text, begin := begin + len(text[begin:end]) - len(text[begin:end].lstrip()))) and \
                part[0].startswith(("//", "/*")):
            begin = part.end()
        if row := text[begin:end].strip():
            yield begin, row_title(row)


def web_tests(text):
    """(position, title) of each test of a Web test file."""
    for pattern in PATTERNS:
        if pattern.group == TITLE:
            yield from ((match.start(), match["title"]) for match in pattern.expression.finditer(text))
        if pattern.group != TABLE:
            continue
        for match in pattern.expression.finditer(text):
            start = after_type(text, match.end()) if text[match.end():match.end() + 1] == "<" else match.end()
            end = closed(text, start)[0] if text[start:start + 1] == "(" else None
            title = end and re.compile(r"\s*\(\s*" + STRING, re.DOTALL).match(text, end)
            if not title:
                continue
            table = re.compile(r"\s*[\[{]").match(text, start + 1)
            starts = [table.end() - 1] if table else []
            if not table:
                for name in dict.fromkeys(re.findall(r"[A-Za-z_]\w*", text[start:end])):
                    constant = re.compile(rf"^(?:export )?const {name}\b.*? = [^\[{{;]*[\[{{]", re.DOTALL | re.MULTILINE)
                    starts += [found.end() - 1] if (found := constant.search(text)) else []
            found = [(position, f"{title['title']} [{row}]") for first in starts for position, row in rows(text, first)]
            yield from found or [(match.start(), title["title"])]


def rust_tests(text):
    for pattern in PATTERNS:
        if pattern.group == RUST_TEST:
            yield from ((match.start("title"), match["title"]) for match in pattern.expression.finditer(text))


def tests_of(path, text):
    return list(rust_tests(text) if path.endswith(".rs") else web_tests(text))


def has_tests(path):
    return path.startswith(CRATES) and path.endswith(".rs") or path.startswith(WEB_TESTS) and path.endswith((".ts", ".tsx"))


def in_test_directory(path):
    return any(part in ("test", "tests") or part.endswith("_tests") for part in path.split("/")[:-1])


def line_of(text, position):
    return text.count("\n", 0, position) + 1


def added_lines(base):
    """(path, line number, text) of each line that the change adds."""
    path, number, remaining = None, 0, 0
    diff = git("diff", "-U0", "-M", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", base, "HEAD", "--",
               CRATES, WEB_SOURCE, WEB_TESTS).decode(errors="replace")
    for line in diff.split("\n"):
        if remaining and line.startswith("+"):
            yield path, number, line[1:]
            number, remaining = number + 1, remaining - 1
        elif hunk := re.match(r"@@ -\S+ \+(\d+)(?:,(\d+))? @@", line):
            number, remaining = int(hunk[1]), int(hunk[2] or 1)
        elif line.startswith("+++ b/"):
            path = line[6:].rstrip("\t")


def removed_tests(base, changed):
    """`changed` has (path at the base, path at HEAD) of each changed file."""
    before = [(path, text, tests_of(path, text)) for path, text in
              contents(base, [old for old, _ in changed if old and has_tests(old)]).items()]
    wanted = {title for _, _, tests in before for _, title in tests}
    now = contents("HEAD", [new for _, new in changed if new and has_tests(new)])
    wanted -= {title for path, text in now.items() for _, title in tests_of(path, text)}
    if wanted:
        # A test can go to a file that the change does not name only when that file had the same title before.
        names = git("ls-tree", "-r", "--name-only", "-z", "HEAD", "--", CRATES, WEB_TESTS).decode().split("\0")
        others = contents("HEAD", [path for path in names if has_tests(path) and path not in now])
        starts = {title: title.split(" [")[0] for title in wanted}
        for path, text in others.items():
            if any(start in text for start in starts.values()):
                wanted -= {title for _, title in tests_of(path, text)}
    return [(path, line_of(text, position), title) for path, text, tests in before for position, title in tests
            if title in wanted]


def report(base):
    """{group: its items}. An item is (file, line, text)."""
    fields = git("diff", "--name-status", "-M", "-z", base, "HEAD").decode(errors="replace").split("\0")
    changed, new_files = [], []
    while len(fields) > 1:
        status = fields.pop(0)
        old = fields.pop(0)
        new = fields.pop(0) if status[0] in "RC" else old
        changed.append((None if status == "A" else old, None if status == "D" else new))
        new_files += [new] if status == "A" else []
    sources = [(old, new) for old, new in changed if new and new.startswith((CRATES, WEB_SOURCE))]
    head, before = contents("HEAD", [new for _, new in sources]), contents(base, [old for old, _ in sources if old])
    inline = {path: line_of(text, match.start()) for path, text in head.items()
              if path.endswith(".rs") and (match := INLINE_TESTS.search(text))}
    waits, components = [], []
    for path, number, text in added_lines(base):
        if COMMENT.match(text):
            continue
        item = (path, number, text.strip())
        if path.startswith(WEB_TESTS):
            group, items = WEB_WAIT, waits
        elif path.startswith(WEB_SOURCE):
            group, items = WEB_RUNTIME, components
        elif not path.endswith(".rs"):
            continue
        elif in_test_directory(path) or path.endswith("_tests.rs") or number >= inline.get(path, number + 1):
            group, items = RUST_WAIT, waits
        else:
            group, items = RUST_RUNTIME, components
        if matches(group, text):
            items.append(item)
    components += [(path, 1, "a new migration file") for path in new_files if MIGRATION.fullmatch(path)]
    long_files = []
    for old, new in sources:
        lines, earlier = len(head.get(new, "").splitlines()), len(before.get(old, "").splitlines())
        if not in_test_directory(new) and lines > LONG_FILE_LINES and lines > earlier:
            long_files.append((new, lines, f"{lines} lines, {earlier} at the merge base"))
    return {"Removed tests": removed_tests(base, changed), "Fixed waits": waits,
            "Runtime component candidates": components, "Long files": long_files}


def main():
    if len(sys.argv) > 2:
        print("usage: scripts/change-report.py [BASE]", file=sys.stderr)
        return 2
    try:
        base = git("merge-base", *(sys.argv[1:] or ["origin/main"]), "HEAD").decode().strip()
    except subprocess.CalledProcessError as error:
        print(f"change-report: {error.stderr.decode().strip()}", file=sys.stderr)
        return 1
    print(f"Change report from {base[:12]} to HEAD. It fails nothing.")
    for group, items in report(base).items():
        print(f"{group}:")
        for file, line, text in items:
            print(f"  {file}:{line}: {' '.join(text.split())}")
        if not items:
            print("  none")
    return 0


if __name__ == "__main__":
    sys.exit(main())
