"""The changed area of `make check` (ADR 0070): the crates, the Web test files, and the tool tests of a change.

The change is the diff from the merge base of the base to HEAD. A changed file gets a place only from a relation that a
tool gives:
- a file in the directory of a crate: the crate, and the crates that depend on it by the data of Cargo;
- a file of the module graph of Vitest (scripts/web-test-graph.mjs), or a file of the Web Client: the Web tests;
- a self-test of the check tools: itself;
- a generated file: its source, because `storyos-contracts -- check` in make check-fast and a test of the store fail
  when the two differ. The source is in a crate of the same change, and it selects the tests;
- a document: the tests that read it, by its name in them.
Each other file, for example a script, a fixture, or a lockfile, is in `unplaced`, and then each test runs.
A flow test opens the whole page, or it needs the packaged Server. The import of the page root shows the first kind,
and the directory shows the second kind. A flow test runs only when its file changed or when the caller names it. Each
other Web test file is focused, and it also runs when it reaches a changed file.
A journey of test/browser-exact-dist/ also runs when it names a text that the change removes from the sources of the
product (scripts/web-journey-texts.mjs gives the texts).
"""

import json
from pathlib import Path
import re
import subprocess

PAGE_ROOT = "apps/web/src/stage1-view.tsx"
PRODUCT = "apps/web/src/"
WEB_TESTS = "apps/web/test/"
WEB = "apps/web/"
GENERATED = "generated/"
# The tests of the packaged Server, and the tests of the generated client. make check-fast runs the second group in
# each check, but not PACKAGE_TESTS.
FAST_TESTS = "apps/web/test/node-contract/"
NOT_FOCUSED = ("apps/web/test/node-postgresql/", "apps/web/test/node-process-cut/", "apps/web/test/browser-exact-dist/",
               FAST_TESTS)
# A text that the author sees comes from one of these directories.
TEXT_SOURCES = (PRODUCT, "crates/")
JOURNEY_TEXTS = Path(__file__).resolve().parent / "web-journey-texts.mjs"
# These test files read the release package. The Makefile has the same list, and a self-test compares them.
PACKAGE_TESTS = ("test/node-contract/protocol-http.integration.test.ts", "test/node-contract/production-build.test.ts")
# A change of the configuration changes the run of each test.
WEB_CONFIG = "apps/web/vitest.config.ts"
# The text of these files is data of tests, also in a Markdown file.
DATA = ("fixtures/", "skill-packages/")
# A command of the selection that does not end in this time fails the check. The graph takes approximately 5 s.
COMMAND_SECONDS = 120


class Area:
    def __init__(self):
        self.crates, self.tools = set(), set()
        # The Web test files that the graph, the change, and the caller select.
        self.focused, self.changed, self.named = set(), set(), set()
        # The journeys of each text that the change removes, and those of them that no other rule selects.
        self.removed_texts, self.journeys = {}, set()
        # The changed Web files that no test of the run reaches. It is empty when each test runs.
        self.untested = []
        self.unplaced, self.base = [], ""

    @property
    def web(self):
        return self.focused | self.changed | self.named | self.journeys


def output(root, *command, codes=(0,)):
    try:
        result = subprocess.run(command, cwd=root, capture_output=True, text=True, timeout=COMMAND_SECONDS)
    except subprocess.TimeoutExpired:
        raise ValueError(f"{' '.join(command[:2])} did not end in {COMMAND_SECONDS} s") from None
    if result.returncode not in codes:
        raise ValueError(f"{' '.join(command[:2])} failed with the status {result.returncode}: {result.stderr.strip()}")
    return result.stdout


def is_document(path):
    return path.startswith("docs/") or path.endswith((".md", ".mdc")) and not path.startswith(DATA)


def readers(root, document):
    """The files that have the path of the document as a text value, also with an anchor. A comment names documents that
    no code reads."""
    return output(root, "git", "grep", "-l", "-I", "-E", "-e", re.escape(document) + "[\"'`#]", "--", "Makefile", "crates",
                  "apps", "scripts", "deploy", ".github", ":!*.md", codes=(0, 1)).splitlines()


def packages(root):
    metadata = json.loads(output(root, "cargo", "metadata", "--no-deps", "--locked", "--format-version", "1"))
    return {package["name"]: {
        "directory": Path(package["manifest_path"]).resolve().parent.relative_to(Path(root).resolve()).as_posix(),
        "uses": {item["name"] for item in package["dependencies"] if item.get("path") and item["kind"] != "dev"},
        "tests_use": {item["name"] for item in package["dependencies"] if item.get("path")},
    } for package in metadata["packages"]}


def crates_of(path, crates):
    return {name for name, crate in crates.items() if path.startswith(crate["directory"] + "/")}


def with_dependents(changed, crates):
    """The changed crates, each crate that uses one of them, and each crate whose tests use one of these."""
    used = set(changed)
    while more := {name for name, crate in crates.items() if crate["uses"] & used} - used:
        used |= more
    return used | {name for name, crate in crates.items() if crate["tests_use"] & used}


def tool_test(path):
    return path.startswith("scripts/") and path.endswith("-tests.py")


def focused_tests(graph):
    if not any(PAGE_ROOT in files for files in graph["tests"].values()):
        raise ValueError(f"no Web test file imports the page root {PAGE_ROOT}")
    return {test for test, files in graph["tests"].items()
            if PAGE_ROOT not in files and not test.startswith(NOT_FOCUSED)}


def changed_area(root, base, more_tests=()):
    """`more_tests` has Web test files that the caller adds, as paths relative to the repository or to apps/web."""
    area = Area()
    area.base = output(root, "git", "merge-base", base, "HEAD").strip()
    names = output(root, "git", "diff", "--name-only", "--no-renames", "-z", area.base, "HEAD")
    paths = [path for path in names.split("\0") if path]
    area.removed_texts = removed_texts(root, area.base, paths)
    return select(root, area, paths, more_tests)


def removed_texts(root, base, paths):
    """{text: its journeys} for each text of a journey that a source file had at the base and no source file has now."""
    def at_base(path):
        # A source directory can have a file that is not text. A new file has no content at the base.
        return subprocess.run(["git", "show", f"{base}:{path}"], cwd=root, capture_output=True,
                              timeout=COMMAND_SECONDS).stdout.decode(errors="replace")

    def has(sources, text):
        return any(text in source for source in sources)

    before = [at_base(path) for path in paths if path.startswith(TEXT_SOURCES)]
    if not any(before):
        return {}
    texts = {text: journeys for text, journeys in json.loads(output(root, "node", str(JOURNEY_TEXTS))).items()
             if has(before, text)}
    if not texts:
        return {}
    now = [(root / path).read_text(errors="replace")
           for path in output(root, "git", "ls-files", "-z", "--", *TEXT_SOURCES).split("\0") if (root / path).is_file()]
    return {text: journeys for text, journeys in texts.items() if not has(now, text)}


def select(root, area, paths, more_tests=()):
    crates, graph = packages(root), json.loads(output(root, "node", "scripts/web-test-graph.mjs"))
    changed_crates, focused, web_files = set(), focused_tests(graph), set()

    def tests_of(path):
        return {test for test, files in graph["tests"].items() if path == test or path in files}

    def place(path):
        """Add the tests of the file to the area. Return False when no relation gives a place."""
        if is_document(path):
            # The tests of the files that read it. No test needs a document that no code reads.
            return any([place(file) for file in readers(root, path)] or [True])
        crate, reached = crates_of(path, crates), tests_of(path)
        # The configuration of Vitest imports the commands of the browser tests, so each test can use this file.
        for_each_test = path in graph["config"] and path != WEB_CONFIG
        # The files that imported a deleted file are also in the change. But other files name the files of NOT_FOCUSED
        # in their text, for example the order of the HTTP tests, so a deleted one has no place.
        exists = (root / path).exists()
        deleted = path.startswith(WEB_TESTS) and not path.startswith(NOT_FOCUSED) and not exists
        web = reached or for_each_test or path.startswith(PRODUCT) or deleted
        changed_crates.update(crate)
        area.focused |= focused if for_each_test else reached & focused
        if path in graph["tests"]:
            area.changed.add(path)
        elif path in paths and path.startswith(WEB) and web and exists:
            web_files.add(path)
        if tool_test(path) and exists:
            area.tools.add(path)
        return bool(crate or web or tool_test(path)) and path != WEB_CONFIG

    # Without a file of a crate, the change does not have the source of a generated file.
    source = any(crates_of(path, crates) and not is_document(path) for path in paths)
    area.unplaced = [path for path in paths if not place(path) and not (path.startswith(GENERATED) and source)]
    for test in more_tests:
        path = test if test.startswith("apps/web/") else f"apps/web/{test}"
        if path not in graph["tests"]:
            raise ValueError(f"{test} is not a Web test file")
        area.named.add(path)
    area.focused -= area.changed
    area.named -= area.changed | area.focused
    # The graph does not have the file of the recovery drill, which runs only after a restore.
    area.journeys = {journey for journeys in area.removed_texts.values() for journey in journeys
                     if journey in graph["tests"]} - area.changed - area.named
    package_tests = {f"apps/web/{test}" for test in PACKAGE_TESTS}
    in_run = area.web | {test for test in graph["tests"] if test.startswith(FAST_TESTS)} - package_tests
    area.untested = [] if area.unplaced else sorted(path for path in web_files if not tests_of(path) & in_run)
    area.crates = with_dependents(changed_crates, crates) if changed_crates else set()
    return area
