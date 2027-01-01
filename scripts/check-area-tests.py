#!/usr/bin/env python3
"""Tests of the changed area of `make check` (scripts/check_area.py, scripts/web-test-graph.mjs, and the Makefile)."""

import json
from pathlib import Path
import re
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
PAGE, OUTPUT = check_area.PAGE_ROOT, check_area.output
HARNESS, COMMANDS = "apps/web/test/support/harness.ts", "apps/web/test/support/commands.ts"
FILES = {
    "crates/core/src/lib.rs": "", "crates/store/src/lib.rs": 'include_str!("../../../docs/read.md");',
    "crates/server/src/lib.rs": '"fixtures"', "crates/tool/src/main.rs": '"docs/anchor.md#1-purpose"', "crates/server/AGENTS.md": "",
    "apps/web/src/menu.ts": "", PAGE: "// docs/comment.md", "apps/web/src/menu.css": "",
    "apps/web/src/both.ts": "", HARNESS: '"docs/harness.md"', COMMANDS: "", "apps/web/index.html": "", "apps/web/vite.config.ts": "",
    "apps/web/vitest.config.ts": "", MENU: '"docs/web.md"', FLOW: "", HTTP: "", JOURNEY: "", FAST: "",
    "docs/read.md": "", "docs/comment.md": "", "docs/web.md": "", "docs/script.md": "", "docs/tested.md": "",
    "docs/anchor.md": "", "docs/harness.md": "",
    "skill-packages/one/SKILL.md": "", "fixtures/sample.json": "", "pnpm-lock.yaml": "", "Cargo.lock": "",
    "Makefile": "", "deploy/upgrade.sh": "", ".github/workflows/verify.yml": "",
    "scripts/guard.py": '"docs/tested.md"', "scripts/guard-tests.py": '"scripts/guard.py" "Makefile" "docs/tested.md"',
    # A self-test names the script only in a comment.
    "scripts/other-tests.py": "# scripts/dev-postgres.sh apps/web/vite.config.ts", "scripts/dev-postgres.sh": "",
    "scripts/verify-project-scope.sh": 'cat "docs/script.md"',
}
GRAPH = {"tests": {MENU: ["apps/web/src/menu.ts", "apps/web/src/both.ts", "generated/client.mjs"],
                   FLOW: [PAGE, HARNESS, "apps/web/src/menu.ts"], HTTP: ["apps/web/src/menu.ts"],
                   JOURNEY: ["apps/web/src/menu.ts"], FAST: ["apps/web/src/menu.ts", "apps/web/src/both.ts"]},
         "config": ["apps/web/vitest.config.ts", COMMANDS]}


def package(name, uses=(), tests_use=()):
    return {"name": name, "dependencies": [
        *({"name": use, "path": use, "kind": None} for use in uses),
        *({"name": use, "path": use, "kind": "dev"} for use in tests_use), {"name": "serde", "kind": None}]}


PACKAGES = [package("core"), package("store", ["core"]), package("server", ["store"]),
            package("tool", tests_use=["core"])]


class SelectTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = Path(tempfile.mkdtemp(prefix="storyos-area-")).resolve()
        for file, text in FILES.items():
            (cls.root / file).parent.mkdir(parents=True, exist_ok=True)
            (cls.root / file).write_text(text)
        subprocess.run(["git", "init", "-q"], cwd=cls.root, check=True)
        subprocess.run(["git", "add", "."], cwd=cls.root, check=True)

    def select(self, *paths, more=(), removed=None):
        area = check_area.Area()
        area.removed_texts = removed or {}
        metadata = {"packages": [{**item, "manifest_path": str(self.root / "crates" / item["name"] / "Cargo.toml")}
                                 for item in PACKAGES]}
        answers = {"cargo": json.dumps(metadata), "node": json.dumps(GRAPH)}
        with mock.patch.object(check_area, "output", lambda root, tool, *rest, **options:
                               answers[tool] if tool in answers else OUTPUT(root, tool, *rest, **options)):
            return check_area.select(self.root, area, list(paths), more)

    def test_each_changed_file_selects_its_tests(self):
        crates, none = {"core", "store", "server", "tool"}, set()
        # The crates, the focused Web tests, the changed Web tests, the tool tests, and the flagged Web files.
        cases = {
            # A Web test file runs alone, with no Rust test. A Rust file runs no Web test.
            (MENU,): (none, none, {MENU}, none, []),
            (FLOW, HTTP, JOURNEY): (none, none, {FLOW, HTTP, JOURNEY}, none, []),
            ("crates/store/src/lib.rs",): ({"store", "server"}, none, none, none, []),
            ("crates/core/src/lib.rs",): (crates, none, none, none, []),
            ("crates/tool/src/main.rs",): ({"tool"}, none, none, none, []),
            # A document runs the tests of the files that read it. A comment does not read it.
            ("docs/read.md",): ({"store", "server"}, none, none, none, []),
            ("docs/tested.md",): (none, none, none, {"scripts/guard-tests.py"}, []),
            ("docs/anchor.md",): ({"tool"}, none, none, none, []),
            # Only flow tests reach the reader of this document, and the reader did not change, so it has no flag.
            ("docs/harness.md",): (none, none, none, none, []),
            ("docs/web.md",): (none, none, {MENU}, none, []),
            ("docs/comment.md", "crates/server/AGENTS.md"): (none, none, none, none, []),
            # The source of a generated file is in a crate, and a test file imports the client.
            ("generated/openapi.yaml", "generated/client.mjs", "crates/tool/src/main.rs"): (
                {"tool"}, {MENU}, none, none, []),
            # Five test files reach this module, and only one of them is focused.
            ("apps/web/src/menu.ts",): (none, {MENU}, none, none, []),
            ("apps/web/src/menu.ts", MENU): (none, none, {MENU}, none, []),
            # Only flow tests reach the page root and the harness, and no test imports the style sheet.
            (PAGE,): (none, none, none, none, [PAGE]),
            (HARNESS,): (none, none, none, none, [HARNESS]),
            ("apps/web/src/menu.css",): (none, none, none, none, ["apps/web/src/menu.css"]),
            # The flag is for each file.
            (PAGE, "apps/web/src/menu.ts"): (none, {MENU}, none, none, [PAGE]),
            (HARNESS, FLOW): (none, none, {FLOW}, none, []),
            # The configuration of Vitest imports the commands, and no graph of a test file has them.
            (COMMANDS,): (none, {MENU}, none, none, [COMMANDS]),
            ("scripts/guard-tests.py",): (none, none, none, {"scripts/guard-tests.py"}, []),
            # A deleted file has no test, and the files that used it are also in the change.
            ("apps/web/test/support/deleted.ts", "apps/web/src/deleted.ts", "scripts/deleted-tests.py"): (
                none, none, none, none, []),
        }
        for paths, expected in cases.items():
            with self.subTest(paths):
                area = self.select(*paths)
                self.assertEqual((area.crates, area.focused, area.changed, area.tools, area.untested), expected)
                self.assertEqual(area.unplaced, [])

    def test_a_file_that_no_relation_places_runs_each_test(self):
        # The text of another file names some of these files, and that does not place them.
        for path in ("scripts/dev-postgres.sh", "scripts/verify-project-scope.sh", "scripts/guard.py", "Makefile",
                     "apps/web/vite.config.ts", "apps/web/vitest.config.ts", "apps/web/index.html",
                     "fixtures/sample.json", "skill-packages/one/SKILL.md", "Cargo.lock", "pnpm-lock.yaml",
                     "deploy/upgrade.sh", ".github/workflows/verify.yml", "scripts/deleted.sh",
                     # Other files name a test file of the packaged Server in their text.
                     *(f"apps/web/test/{name}/deleted.test.ts"
                       for name in ("node-postgresql", "node-process-cut", "browser-exact-dist")),
                     # Only a script reads this document.
                     "docs/script.md"):
            with self.subTest(path):
                area = self.select(path, "crates/core/src/lib.rs", PAGE)
                # Each test runs, so the page has no flag.
                self.assertEqual((area.unplaced, area.untested), ([path], []))
        # The change does not have the source of the generated file.
        generated = "generated/openapi.yaml"
        self.assertEqual(self.select(generated, "crates/server/AGENTS.md", MENU).unplaced, [generated])

    def test_the_journeys_of_a_removed_text_run_and_are_counted_one_time(self):
        drill = "apps/web/test/browser-exact-dist/drill.test.ts"
        # The graph has no file of the drill.
        removed = {"text": [JOURNEY, drill]}
        for paths, more, journeys in (([PAGE], [], {JOURNEY}), ([JOURNEY], [], set()), ([PAGE], [JOURNEY], set())):
            with self.subTest(paths=paths, more=more):
                area = self.select(*paths, more=more, removed=removed)
                self.assertEqual((area.journeys, area.web), (journeys, {JOURNEY}))
        self.assertEqual(self.select(PAGE).web, set())

    def test_the_caller_names_web_test_files(self):
        area = self.select(PAGE, more=["test/browser-source/flow.test.ts", HTTP])
        self.assertEqual((area.named, area.web), ({FLOW, HTTP}, {FLOW, HTTP}))
        # A named flow test reaches the changed file, so the file has no flag.
        self.assertEqual(area.untested, [])
        with self.assertRaisesRegex(ValueError, "test/absent.test.ts is not a Web test file"):
            self.select(more=["test/absent.test.ts"])


class RemovedTextTests(unittest.TestCase):
    BASE = {
        "apps/web/src/menu.tsx": '<button aria-label="目录" title="保存">移动</button>',
        "apps/web/src/other.ts": '"移动"', "apps/web/src/frame.ts": '"稿件" "提示"',
        "crates/server/src/lib.rs": '"助手停止了"', "crates/server/data.bin": "\udcff",
        "apps/web/test/browser-exact-dist/first.test.ts": """import { verifyProductionHost } from "../support/client.ts";
            // The author's comment names 保存.
            it("a", () => verifyProductionHost({ scenario: "one" })); root.querySelector('nav[aria-label="目录"]');""",
        "apps/web/test/browser-exact-dist/second.test.ts": 'import { frame } from "../support/frame"; frame(); run({ scenario: "no_condition" }); find(`移动`); type("作者写的字");',
        "apps/web/test/support/browser-commands.ts": """
            import { one } from "./production-one-command.ts"; import { rest } from "./production-rest-command";
            if (request.scenario === "one") { await one(); } else { await rest(); }""",
        "apps/web/test/support/production-one-command.ts": 'import { send } from "./production-send.ts"; export const one = () => send();',
        "apps/web/test/support/frame.ts": 'export { tip } from "./tip.ts"; export const frame = () => "稿件";',
        "apps/web/test/support/tip.ts": 'export const tip = "提示";',
        "apps/web/test/support/production-send.ts": 'import { tip } from "./tip.ts"; export const send = tip || ( (value: string) => `${value}助手停止了`);',
        "apps/web/test/support/production-rest-command.ts": 'export const rest = () => "保存";'}
    FIRST, SECOND = (f"apps/web/test/browser-exact-dist/{name}.test.ts" for name in ("first", "second"))

    def removed(self, changes):
        root = Path(tempfile.mkdtemp(prefix="storyos-texts-")).resolve()

        def commit(files):
            for file, text in files.items():
                (root / file).parent.mkdir(parents=True, exist_ok=True)
                (root / file).write_text(text, errors="surrogateescape")
            subprocess.run(["sh", "-ec", "git init -q; git add .; git -c user.name=test -c user.email=test@example.invalid "
                            "commit -q -m test"], cwd=root, check=True)
            return check_area.output(root, "git", "rev-parse", "HEAD").strip()

        base = commit(self.BASE)
        commit(changes)
        return check_area.removed_texts(root, base, list(changes))

    def test_a_removed_text_gives_the_journeys_that_name_it(self):
        menu, server = "apps/web/src/menu.tsx", "crates/server/src/lib.rs"
        new = '<button aria-label="目录" title="保存">移动</button>'
        cases = {
            "a text between quotes in a literal of a journey file": ({menu: new.replace("目录", "章节")}, {"目录": [self.FIRST]}),
            # The comment of the first journey names it too. No condition has the scenario of the second journey.
            "a text of the command of a journey": ({menu: new.replace("保存", "存下")}, {"保存": [self.SECOND]}),
            "a text of a file that the command uses": ({server: '"停止了"'}, {"助手停止了": [self.FIRST]}),
            "a text of a file that the journey imports": ({"apps/web/src/frame.ts": '"提示"'}, {"稿件": [self.SECOND]}),
            "a text of a file that such a file imports": (
                {"apps/web/src/frame.ts": '"稿件"'}, {"提示": [self.FIRST, self.SECOND]}),
            "a text that is still in another source file": ({menu: new.replace("移动", "搬")}, {}),
            "a text that a new source file has": ({menu: new.replace("目录", ""), "crates/server/src/new.rs": '"目录"'}, {}),
            "a text that the journey types": ({menu: new + "作者"}, {}),
            "a file that is not text": ({"crates/server/data.bin": ""}, {}),
        }
        for name, (changes, expected) in cases.items():
            with self.subTest(name):
                self.assertEqual(self.removed(changes), expected)

    def test_a_change_with_no_source_file_reads_no_journey(self):
        with mock.patch.object(check_area, "output", side_effect=AssertionError):
            self.assertEqual(check_area.removed_texts(ROOT, "HEAD", ["docs/read.md", "apps/web/test/browser-source/a.ts"]), {})

    def test_a_change_of_no_journey_text_does_not_read_each_source_file(self):
        output = check_area.output
        with mock.patch.object(check_area, "output", lambda root, tool, *rest: self.fail("git ls-files") if tool == "git"
                               else output(root, tool, *rest)):
            self.assertEqual(check_area.removed_texts(ROOT, "HEAD", ["crates/storyos-core/Cargo.toml"]), {})

    def test_the_journeys_of_the_repository_give_their_texts(self):
        texts = json.loads(check_area.output(ROOT, "node", str(check_area.JOURNEY_TEXTS)))
        journeys = {journey for named in texts.values() for journey in named}
        # This journey has no Chinese literal that a source file has: its command gives them.
        self.assertIn("apps/web/test/browser-exact-dist/plan-journey.integration.test.ts", journeys)


class RepositoryTests(unittest.TestCase):
    def test_a_command_that_fails_or_does_not_end_is_an_error_with_a_message(self):
        with self.assertRaisesRegex(ValueError, "sh -c failed with the status 3: no base"):
            check_area.output(ROOT, "sh", "-c", "echo no base >&2; exit 3")
        with mock.patch.object(check_area, "COMMAND_SECONDS", 0.1):
            with self.assertRaisesRegex(ValueError, "sleep 60 did not end in 0.1 s"):
                check_area.output(ROOT, "sleep", "60")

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
        # The fast steps exclude the files that the package lane runs.
        self.assertEqual(tuple(re.findall(r"--exclude (\S+?);?\s", fast)), check_area.PACKAGE_TESTS)


if __name__ == "__main__":
    unittest.main()
