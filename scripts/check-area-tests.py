#!/usr/bin/env python3
"""Tests of the changed area of `make check` (scripts/check_area.py, scripts/web-test-graph.mjs, and the Makefile)."""

import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest import mock

import check_area

ROOT = Path(__file__).resolve().parent.parent
MENU = "apps/web/test/browser-source/menu.test.ts"
FLOW = "apps/web/test/browser-source/flow.test.ts"
HTTP = "apps/web/test/node-postgresql/http.test.ts"
JOURNEY = "apps/web/test/browser-exact-dist/journey.test.ts"
FAST = "apps/web/test/node-contract/fast.test.ts"
PAGE = check_area.PAGE_ROOT
FILES = {
    "crates/core/src/lib.rs": "", "crates/store/src/lib.rs": 'include_str!("../../../docs/read.md");',
    "crates/server/src/lib.rs": 'join("../../skills")', "crates/tool/src/main.rs": "", "crates/server/AGENTS.md": "",
    "apps/web/src/menu.ts": "", PAGE: "// docs/comment.md", "apps/web/src/menu.css": "",
    "apps/web/src/all.css": '@import "./base.css";', "apps/web/src/base.css": "", "apps/web/src/main.ts": "",
    "apps/web/index.html": '<script src="./src/main.ts">', "apps/web/test/support/commands.ts": "",
    "apps/web/vitest.config.ts": "// index.html", MENU: "/src/menu.css /src/all.css", FLOW: "", HTTP: "",
    JOURNEY: "", FAST: "",
    "docs/read.md": "", "docs/comment.md": "", "skills/one/SKILL.md": "", "pnpm-lock.yaml": "", "Cargo.lock": "",
    "scripts/guard.py": "", "scripts/guard-tests.py": '"scripts/guard.py"', "scripts/drill.sh": "",
    "scripts/run.sh": "sh drill.sh", "Makefile": "sh scripts/run.sh", "scripts/alone.sh": "",
    "scripts/part.sh": "", "scripts/person.sh": "sh part.sh",
}
GRAPH = {"tests": {MENU: ["apps/web/src/menu.ts"], FLOW: [PAGE, "apps/web/src/menu.ts"], HTTP: ["apps/web/src/menu.ts"],
                   JOURNEY: ["apps/web/src/menu.ts"], FAST: ["apps/web/src/menu.ts"]},
         "config": ["apps/web/vitest.config.ts", "apps/web/test/support/commands.ts"]}


def package(name, uses=(), tests_use=(), kind="lib"):
    return {"name": name, "targets": [{"kind": [kind]}], "dependencies": [
        *({"name": use, "path": use, "kind": None} for use in uses),
        *({"name": use, "path": use, "kind": "dev"} for use in tests_use), {"name": "serde", "kind": None}]}


PACKAGES = [package("core"), package("store", ["core"]), package("server", ["store"]),
            package("tool", tests_use=["core"], kind="bin")]


class SelectTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = Path(tempfile.mkdtemp(prefix="storyos-area-")).resolve()
        for file, text in FILES.items():
            (cls.root / file).parent.mkdir(parents=True, exist_ok=True)
            (cls.root / file).write_text(text)
        subprocess.run(["git", "init", "-q"], cwd=cls.root, check=True)
        subprocess.run(["git", "add", "."], cwd=cls.root, check=True)

    def select(self, *paths, more=()):
        metadata = {"packages": [{**item, "manifest_path": str(self.root / "crates" / item["name"] / "Cargo.toml")}
                                 for item in PACKAGES]}
        answers = {"cargo": json.dumps(metadata), "node": json.dumps(GRAPH)}
        with mock.patch.object(check_area, "output", lambda _root, tool, *_arguments: answers[tool]):
            return check_area.select(self.root, check_area.Area(), list(paths), more)

    def test_each_changed_file_selects_its_tests(self):
        crates, none, whole = {"core", "store", "server", "tool"}, set(), []
        # The crates, the focused Web tests, the changed Web tests, the tool tests, and the files with no place.
        cases = {
            # A Web test file runs alone, with no Rust test. A Rust file runs no Web test.
            (MENU,): (none, none, {MENU}, none, whole),
            (FLOW, HTTP, JOURNEY): (none, none, {FLOW, HTTP, JOURNEY}, none, whole),
            ("crates/store/src/lib.rs",): ({"store", "server"}, none, none, none, whole),
            ("crates/core/src/lib.rs",): (crates, none, none, none, whole),
            ("crates/tool/src/main.rs",): ({"tool"}, none, none, none, whole),
            ("Cargo.lock",): (crates, none, none, none, whole),
            # A crate reads a file or a directory outside its own directory.
            ("docs/read.md",): ({"store", "server"}, none, none, none, whole),
            ("skills/one/SKILL.md",): ({"server"}, none, none, none, whole),
            # A comment does not read a document.
            ("docs/comment.md", "crates/server/AGENTS.md"): (none, none, none, none, whole),
            # Five test files reach this module, and only one of them is focused.
            ("apps/web/src/menu.ts",): (none, {MENU}, none, none, whole),
            ("apps/web/src/menu.ts", MENU): (none, none, {MENU}, none, whole),
            ("apps/web/src/menu.css",): (none, {MENU}, none, none, whole),
            # The test names the style sheet that imports this one.
            ("apps/web/src/base.css",): (none, {MENU}, none, none, whole),
            ("apps/web/test/support/commands.ts",): (none, {MENU}, none, none, whole),
            ("scripts/guard.py",): (none, none, none, {"scripts/guard-tests.py"}, whole),
            ("scripts/guard-tests.py",): (none, none, none, {"scripts/guard-tests.py"}, whole),
            # A deleted file has no test, and the files that used it are also in the change.
            ("apps/web/test/support/deleted.ts", "scripts/deleted-tests.py"): (none, none, none, none, whole),
            # Code names the file, but no test does: each test runs.
            ("scripts/drill.sh",): (none, none, none, none, ["scripts/drill.sh"]),
            ("apps/web/vitest.config.ts",): (none, {MENU}, none, none, ["apps/web/vitest.config.ts"]),
            ("pnpm-lock.yaml",): (none, none, none, none, ["pnpm-lock.yaml"]),
            # No check reads the file: nothing names it, or only a script that a person starts names it.
            ("scripts/alone.sh", "scripts/part.sh"): (none, none, none, none, whole),
        }
        for paths, expected in cases.items():
            with self.subTest(paths):
                area = self.select(*paths)
                self.assertEqual((area.crates, area.focused, area.changed, area.tools, area.unplaced), expected)

    def test_a_product_file_that_only_flow_tests_reach_selects_no_test(self):
        area = self.select(PAGE)
        self.assertEqual((area.web, area.web_product, area.unplaced), (set(), True, []))

    def test_the_caller_names_web_test_files(self):
        area = self.select(PAGE, more=["test/browser-source/flow.test.ts", HTTP])
        self.assertEqual((area.named, area.web), ({FLOW, HTTP}, {FLOW, HTTP}))
        with self.assertRaisesRegex(ValueError, "test/absent.test.ts is not a Web test file"):
            self.select(more=["test/absent.test.ts"])


class RepositoryTests(unittest.TestCase):
    def test_vitest_gives_the_files_that_a_test_file_imports(self):
        graph = json.loads(check_area.output(ROOT, "node", "scripts/web-test-graph.mjs"))
        # The test imports the harness, and the harness imports the page.
        self.assertIn(PAGE,
                      graph["tests"]["apps/web/test/browser-source/chapter-arrival.integration.test.ts"])
        self.assertIn("apps/web/test/support/browser-commands.ts", graph["config"])

    def test_make_check_runs_the_fast_steps_and_the_changed_area(self):
        def steps(tier):
            return check_area.output(ROOT, "make", "-n", "-f", "Makefile", tier, "BASE=main", "TESTS=one.test.ts")

        fast = steps("check-fast").split("sh -exc '")[1].rstrip("'\n")
        for tier, last in (("check", "--changed main one.test.ts"), ("check-full", "--whole")):
            self.assertIn(fast, steps(tier))
            self.assertRegex(steps(tier), f"python3 scripts/check-lanes.py {last}'\n$")


if __name__ == "__main__":
    unittest.main()
