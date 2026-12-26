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
MANY = [f"apps/web/test/browser-source/many-{index:02}.test.ts" for index in range(check_area.CENTRAL_LIMIT + 1)]
MENU = "apps/web/test/browser-source/menu.test.ts"
FILES = {
    "crates/core/src/lib.rs": "", "crates/store/src/lib.rs": 'include_str!("../../../docs/read.md");',
    "crates/server/src/lib.rs": 'join("../../skills")', "crates/tool/src/main.rs": "", "crates/server/AGENTS.md": "",
    "apps/web/src/menu.ts": "", "apps/web/src/page.ts": "// docs/comment.md", "apps/web/src/menu.css": "",
    "apps/web/src/all.css": '@import "./base.css";', "apps/web/src/base.css": "", "apps/web/src/main.ts": "",
    "apps/web/index.html": '<script src="./src/main.ts">', "apps/web/test/support/commands.ts": "",
    "apps/web/vitest.config.ts": "// index.html", MENU: "/src/menu.css", **{file: "/src/all.css" for file in MANY},
    "docs/read.md": "", "docs/comment.md": "", "skills/one/SKILL.md": "", "pnpm-lock.yaml": "", "Cargo.lock": "",
    "scripts/guard.py": "", "scripts/guard-tests.py": '"scripts/guard.py"', "scripts/drill.sh": "",
    "scripts/run.sh": "sh drill.sh", "scripts/alone.sh": "",
}
GRAPH = {"tests": {MENU: ["apps/web/src/menu.ts"], **{file: ["apps/web/src/page.ts"] for file in MANY}},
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
        crates, web, tools, whole = {"core", "store", "server", "tool"}, set(), set(), []
        cases = {
            # A Web test file runs alone, with no Rust test. A Rust file runs no Web test.
            (MENU,): (web, {MENU}, tools, whole),
            ("crates/store/src/lib.rs",): ({"store", "server"}, web, tools, whole),
            ("crates/core/src/lib.rs",): (crates, web, tools, whole),
            ("crates/tool/src/main.rs",): ({"tool"}, web, tools, whole),
            ("Cargo.lock",): (crates, web, tools, whole),
            # A crate reads a file or a directory outside its own directory.
            ("docs/read.md",): ({"store", "server"}, web, tools, whole),
            ("skills/one/SKILL.md",): ({"server"}, web, tools, whole),
            # A comment does not read a document.
            ("docs/comment.md", "crates/server/AGENTS.md"): (set(), web, tools, whole),
            ("apps/web/src/menu.ts",): (set(), {MENU}, tools, whole),
            ("apps/web/src/menu.css",): (set(), {MENU}, tools, whole),
            ("scripts/guard.py",): (set(), web, {"scripts/guard-tests.py"}, whole),
            ("scripts/guard-tests.py",): (set(), web, {"scripts/guard-tests.py"}, whole),
            # A deleted file has no test, and the files that used it are also in the change.
            ("apps/web/src/deleted.ts", "scripts/deleted-tests.py"): (set(), web, tools, whole),
            # Code names the file, but no test does: the whole check runs.
            ("scripts/drill.sh",): (set(), web, tools, ["scripts/drill.sh"]),
            ("apps/web/src/main.ts",): (set(), web, tools, ["apps/web/src/main.ts"]),
            ("pnpm-lock.yaml",): (set(), web, tools, ["pnpm-lock.yaml"]),
            # Nothing names the file, so no check reads it.
            ("scripts/alone.sh",): (set(), web, tools, whole),
        }
        for paths, expected in cases.items():
            with self.subTest(paths):
                area = self.select(*paths)
                self.assertEqual((area.crates, area.web, area.tools, area.unplaced, area.central), (*expected, []))

    def test_a_central_file_selects_tests_only_when_the_change_selects_none(self):
        for path, reached in (("apps/web/src/page.ts", {*MANY}), ("apps/web/src/base.css", {*MANY}),
                              ("apps/web/test/support/commands.ts", {MENU, *MANY})):
            with self.subTest(path):
                alone, beside = self.select(path), self.select(path, MANY[0])
                self.assertEqual((alone.central, alone.web), ([path], reached))
                self.assertEqual((beside.central, beside.web), ([path], {MANY[0]}))

    def test_the_caller_adds_web_test_files(self):
        self.assertEqual(self.select("apps/web/src/page.ts", more=["test/browser-source/menu.test.ts"]).web, {MENU})
        with self.assertRaisesRegex(ValueError, "test/absent.test.ts is not a Web test file"):
            self.select(more=["test/absent.test.ts"])


class RepositoryTests(unittest.TestCase):
    def test_vitest_gives_the_files_that_a_test_file_imports(self):
        graph = json.loads(check_area.output(ROOT, "node", "scripts/web-test-graph.mjs"))
        # The test imports the harness, and the harness imports the page.
        self.assertIn("apps/web/src/stage1-view.tsx",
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
