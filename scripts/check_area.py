"""The changed area of `make check` (ADR 0162): the crates, the Web test files, and the tool tests of a change.

The change is the diff from the merge base of the base to HEAD. The tools give the relations: Cargo gives the crates
that depend on a crate, and Vitest gives the files that a test file imports (scripts/web-test-graph.mjs). A file that
no tool relates is found by its name in the files that can read it. A changed file that code names and that no rule
gives to a test is in `unplaced`, and then the whole check runs.
"""

import json
from pathlib import Path
import re
import subprocess

# A changed file that more Web test files reach selects no test file by itself: the page imports almost each module,
# so the median product file is reached by 131 of 189 browser test files (issue 2666). It is in `central`.
CENTRAL_LIMIT = 10
WEB_TESTS = "apps/web/test/"
# make check-fast runs these tests in each check, so they do not count.
FAST_TESTS = "apps/web/test/node-contract/"
# No code names these files, and they change the build or the run of each test.
WHOLE_NAMES = {"package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"}
CARGO_FILES = {"Cargo.toml", "Cargo.lock"}
CODE = ("Makefile", "crates", "apps", "scripts", "deploy", ".github")


class Area:
    def __init__(self):
        self.crates, self.web, self.tools = set(), set(), set()
        self.central, self.unplaced = [], []
        self.base = ""


def output(root, *command):
    return subprocess.run(command, cwd=root, check=True, capture_output=True, text=True).stdout


def grep(root, pattern, *paths):
    """The tracked files under `paths` that have a line with the extended regular expression."""
    found = subprocess.run(["git", "grep", "-l", "-I", "-E", "-e", pattern, "--", *paths], cwd=root,
                           capture_output=True, text=True)
    if found.returncode > 1:
        raise ValueError(f"git grep failed: {found.stderr.strip()}")
    return found.stdout.splitlines()


def named_by(root, path, *paths):
    """The files under `paths` that name the file `path`. A document counts only as a text value, because comments name
    documents that no code reads."""
    if path.endswith((".md", ".mdc")):
        pattern = re.escape(path) + "[\"'`]"
    else:
        pattern = "(^|[^A-Za-z0-9_-])" + re.escape(Path(path).name)
    return [file for file in grep(root, pattern, *paths) if file != path and not file.endswith((".md", ".mdc"))]


def packages(root):
    metadata = json.loads(output(root, "cargo", "metadata", "--no-deps", "--locked", "--format-version", "1"))
    return {package["name"]: {
        "directory": Path(package["manifest_path"]).resolve().parent.relative_to(Path(root).resolve()).as_posix(),
        "uses": {item["name"] for item in package["dependencies"] if item.get("path") and item["kind"] != "dev"},
        "tests_use": {item["name"] for item in package["dependencies"] if item.get("path")},
        "library": any("lib" in target["kind"] for target in package["targets"]),
    } for package in metadata["packages"]}


def crates_of(root, path, crates):
    """The crates that have the file, or that name it or a directory above it by a path of the repository."""
    if path in CARGO_FILES:
        return set(crates)
    own = {name for name, crate in crates.items() if path.startswith(crate["directory"] + "/")}
    if own:
        # A document of a crate is not code.
        return set() if path.endswith(".md") else own
    above = [parent.as_posix() for parent in Path(path).parents if parent != Path(".")]
    names = "|".join(re.escape(name) for name in (path, *above))
    files = grep(root, f"(\"|\\.\\./)({names})\"", "crates")
    return {name for name, crate in crates.items() for file in files if file.startswith(crate["directory"] + "/")}


def with_dependents(changed, crates):
    """The changed crates, each crate that uses one of them, and each crate whose tests use one of these."""
    used = set(changed)
    while more := {name for name, crate in crates.items() if crate["uses"] & used} - used:
        used |= more
    return used | {name for name, crate in crates.items() if crate["tests_use"] & used}


def web_tests_of(root, path, graph):
    """The Web test files that reach the file: by an import, or by a file that has its name, for example a style sheet."""
    if path in graph["config"]:
        return set(graph["tests"])
    modules = set(graph["tests"]).union(*graph["tests"].values())
    found, seen, waiting = set(), set(), [path]
    while waiting:
        file = waiting.pop()
        # A name in the configuration does not tell which test reads the file.
        if file in seen or file in graph["config"]:
            continue
        seen.add(file)
        reached = {test for test, files in graph["tests"].items() if file == test or file in files}
        found |= reached
        if not reached:
            # A style sheet has its rules in a page through another style sheet.
            waiting += [name for name in named_by(root, file, "apps/web") if name in modules or name.endswith(".css")]
    return found


def changed_area(root, base, more_tests=()):
    """`more_tests` has Web test files that the caller adds, as paths relative to the repository or to apps/web."""
    area = Area()
    area.base = output(root, "git", "merge-base", base, "HEAD").strip()
    names = output(root, "git", "diff", "--name-only", "--no-renames", "-z", area.base, "HEAD")
    return select(root, area, [path for path in names.split("\0") if path], more_tests)


def select(root, area, paths, more_tests=()):
    crates, graph = packages(root), json.loads(output(root, "node", "scripts/web-test-graph.mjs"))
    changed_crates, central = set(), {}
    for path in paths:
        own_crates = crates_of(root, path, crates)
        tools = {path} if path.startswith("scripts/") and path.endswith("-tests.py") and (root / path).exists() \
            else {file for file in named_by(root, path, "scripts") if file.endswith("-tests.py")}
        web = set() if path.startswith("crates/") else web_tests_of(root, path, graph)
        changed_crates |= own_crates
        area.tools |= tools
        if path in graph["tests"]:
            area.web.add(path)
        elif len({test for test in web if not test.startswith(FAST_TESTS)}) > CENTRAL_LIMIT:
            central[path] = web
        else:
            area.web |= web
        placed = own_crates or tools or web or not (root / path).exists()
        if Path(path).name in WHOLE_NAMES or (not placed and named_by(root, path, *CODE)):
            area.unplaced.append(path)
    for test in more_tests:
        path = test if test.startswith("apps/web/") else f"apps/web/{test}"
        if path not in graph["tests"]:
            raise ValueError(f"{test} is not a Web test file")
        area.web.add(path)
    area.crates = with_dependents(changed_crates, crates) if changed_crates else set()
    area.libraries = {name for name in area.crates if crates[name]["library"]}
    area.all_crates = area.crates == set(crates)
    area.central = sorted(central)
    # A change of only central files has no test file of its own, so each test file that reaches them runs.
    if not area.web:
        area.web = set().union(*central.values())
    return area
