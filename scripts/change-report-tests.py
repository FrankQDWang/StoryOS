#!/usr/bin/env python3
"""Tests of scripts/change-report.py (issue 2829)."""

import contextlib
import io
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

from lane_test_tools import ROOT, load

REPORT = ROOT / "scripts/change-report.py"
module = load(REPORT)
WEB, CORE = "apps/web/test/browser-source", "crates/core/src"


class PatternTests(unittest.TestCase):
    def test_each_pattern_matches_its_form_and_not_a_similar_one(self):
        # {(group, form): (a text with a match, a text with no match)}
        cases = {
            (module.TITLE, "it or test"): ('  it.skip("keeps a letter", async () => {', 'await submit("keeps a letter");'),
            (module.TABLE, "each"): ("it.each([", "rows.each(["),
            (module.ROW, "a text or a key"): ('"a key": [1]', "KEY"),
            (module.ROW, "an array"): ('["a row", 1]', "[FIRST, 1]"),
            (module.ROW, "an object"): ('{ held: 1, name: "a row" }', "{ held: 1 }"),
            (module.ROW, "a key with no quotes"): ("deleted: [1]", "deleted"),
            (module.RUST_TEST, "a test attribute"): (
                '#[tokio::test(start_paused = true)]\n#[ignore = "x"]\n// Why.\nasync fn a_rule() {', "#[cfg(test)]\nfn a_rule() {"),
            (module.WEB_WAIT, "setTimeout with a number"): (
                "await new Promise((resolve) => { setTimeout(resolve, 100); });", "setTimeout(resolve, ms);"),
            (module.RUST_WAIT, "sleep"): ("tokio::time::sleep(Duration::from_millis(50)).await;", "sleeps();"),
            (module.WEB_RUNTIME, "a timer"): ("frame = requestAnimationFrame(step);", "clearTimeout(timer);"),
            (module.WEB_RUNTIME, "a store"): ("globalThis.localStorage?.getItem(KEY)", 'from "./storage.ts"'),
            (module.RUST_RUNTIME, "an interval"): ("tokio::time::interval(period)", "let interval = end - start;"),
            (module.RUST_RUNTIME, "a task"): ("tokio::spawn(async move {", "Command::new(path).spawn()"),
        }
        self.assertEqual(list(cases), [(pattern.group, pattern.form) for pattern in module.PATTERNS])
        for pattern in module.PATTERNS:
            with self.subTest(pattern.form):
                found, similar = cases[pattern.group, pattern.form]
                # A row is examined from its start.
                examine = pattern.expression.match if pattern.group == module.ROW else pattern.expression.search
                self.assertEqual((bool(examine(found)), bool(examine(similar))), (True, False))

    def test_each_timer_and_each_store_is_a_candidate(self):
        for line in ("setTimeout(run, 1)", "setInterval(run, 1)", "requestAnimationFrame(run)", "requestIdleCallback(run)",
                     "localStorage.x", "sessionStorage.x", "indexedDB.open(name)", "new BroadcastChannel(name)",
                     "navigator.locks.request(name)"):
            self.assertTrue(module.matches(module.WEB_RUNTIME, line), line)
        for line in ("tokio::time::interval(x)", "tokio::spawn(x)", "tokio::task::spawn_blocking(x)"):
            self.assertTrue(module.matches(module.RUST_RUNTIME, line), line)

    def test_each_row_of_a_table_has_its_title(self):
        cases = {
            "arrays": ('it.each([["a", 1], /* why, */ ["b", "x"]])("does %s", () => {})', ["a", "b"]),
            "a type with brackets": ('it.each<[string, () => void]>([["a", go]])("does %s", () => {})', ["a"]),
            "texts": ('it.each(["a", "b"] as const)(\n  "does %s", () => {})', ["a", "b"]),
            "objects": ('test.each([\n  // Why, and why not.\n  { name: "a, b", steps: ["x"] },\n])("does $name", go)', ["a, b"]),
            "a row with no text": ('it.each([{ on: true }, [1, 2]])("does %s", go)', ["{ on: true }", "[1, 2]"]),
            "the keys of a constant": (
                'const ROWS: Record<string, [number]> = {\n  "a b": [1],\n  c: [2],\n};\nit.each(Object.entries(ROWS))("does %s", go)',
                ["a b", "c"]),
            "a constant with white space before it": (
                '  const ROWS = [["a"]] as const;\n  it.each(ROWS)("does %s", go)', ["a"]),
            "the constant of the nearest function": (
                '  const rows = [["a"]];\n  it.each(rows)("does %s", go)\n  const rows = [["b"]];', ["a"]),
            # `read` is a function with an array in it, `at` is a name in a text, and `list` is a field.
            "only the constant of the table": (
                'const read = (at: string) => ["x"];\nconst at = ["y"];\nconst list = ["z"];\nconst ROWS = [["a"]];\n'
                'it.each(ROWS.map((row) => read(row.list, "at")))("does %s", go)', ["a"]),
            "a table that a function computes": ('it.each(rows())("does %s", go)', None),
        }
        for name, (text, rows) in cases.items():
            with self.subTest(name):
                self.assertEqual([title for _, title in module.web_tests(text)],
                                 ["does %s"] if rows is None else [f"{'does $name' if '$name' in text else 'does %s'} [{row}]"
                                                                   for row in rows])


class ReportTests(unittest.TestCase):
    def report(self, before, after):
        """The output for a change of the files `before` to the files `after`. None removes a file."""
        root = Path(tempfile.mkdtemp(prefix="storyos-report-")).resolve()
        for files, name in ((before, "base"), (after, "change")):
            for file, text in files.items():
                (root / file).parent.mkdir(parents=True, exist_ok=True)
                (root / file).unlink(missing_ok=True)
                if text is not None:
                    (root / file).write_text(text)
            subprocess.run(["sh", "-ec", "git init -q; git add -A; git -c user.name=test -c user.email=test@example.invalid "
                            f"commit -q -m test; git tag {name}"], cwd=root, check=True)
        result = subprocess.run([str(REPORT), "base"], cwd=root, capture_output=True, text=True)
        self.assertEqual((result.returncode, result.stderr), (0, ""))
        return result.stdout.splitlines()[1:]

    def test_the_groups_of_a_change(self):
        self.assertEqual(self.report({
            f"{WEB}/a.test.ts": 'it("moves", go);\nit("goes", go);\nit.each([["one"], ["two"]])("does %s", go);\n',
            f"{WEB}/b.test.ts": 'it("other", go);\n',
            f"{CORE}/rule_tests.rs": "#[test]\nfn stays() {}\n\n#[test]\nfn leaves() {}\n",
            f"{CORE}/long.rs": "//\n" * 801, f"{CORE}/short.rs": "//\n" * 799, f"{CORE}/shorter.rs": "//\n" * 900,
            "crates/core/tests/long.rs": "//\n" * 900,
        }, {
            f"{WEB}/a.test.ts": 'it.each([["one"]])("does %s", go);\n  setTimeout(resolve, 100);\n  // setTimeout(resolve, 100)\n',
            f"{WEB}/b.test.ts": 'it("other", go);\nit("moves", go);\n',
            f"{CORE}/rule_tests.rs": "#[test]\nfn stays() {}\nsleep(SECOND).await;\ntokio::spawn(run);\n",
            f"{CORE}/long.rs": "//\n" * 802, f"{CORE}/short.rs": "//\n" * 800, f"{CORE}/shorter.rs": "//\n" * 899,
            "crates/core/tests/long.rs": "//\n" * 901,
            f"{CORE}/run.rs": "tokio::spawn(run);\nsleep(SECOND).await;\n#[cfg(test)]\nmod tests {\n  tokio::spawn(run);\n"
                              "  sleep(SECOND).await;\n}\n",
            "apps/web/src/a.ts": "// The name of localStorage.\nconst timer = setTimeout(run, 5);\n",
            "crates/store/migrations/0002_next.sql": "SELECT 1;\n", f"{WEB}/new.test.ts": 'it("is new", go);\n',
        }), [
            "Removed tests:", f"  {WEB}/a.test.ts:2: goes", f"  {WEB}/a.test.ts:3: does %s [two]",
            f"  {CORE}/rule_tests.rs:5: leaves",
            "Fixed waits:", f"  {WEB}/a.test.ts:2: setTimeout(resolve, 100);", f"  {CORE}/rule_tests.rs:3: sleep(SECOND).await;",
            f"  {CORE}/run.rs:6: sleep(SECOND).await;",
            "Runtime component candidates:", "  apps/web/src/a.ts:2: const timer = setTimeout(run, 5);",
            f"  {CORE}/run.rs:1: tokio::spawn(run);", "  crates/store/migrations/0002_next.sql:1: a new migration file",
            "Long files:", f"  {CORE}/long.rs:802: 802 lines, 801 at the merge base"])

    def test_one_of_two_tests_with_the_same_title_in_a_file_is_removed(self):
        before = 'it.each([["a", 1], ["a", 2]])("does %s", go);\nit("goes", go);\nit("goes", go);\n'
        after = 'it.each([["a", 1]])("does %s", go);\nit("goes", go);\n'
        self.assertEqual(self.report({f"{WEB}/a.test.ts": before}, {f"{WEB}/a.test.ts": after})[:3], [
            "Removed tests:", f"  {WEB}/a.test.ts:1: does %s [a]", f"  {WEB}/a.test.ts:3: goes"])

    def test_the_code_after_an_inline_test_module_is_product_code(self):
        module_text = "#[cfg(test)]\nmod tests {\n  fn a() {\n  }\n}\n"
        self.assertEqual(self.report({f"{CORE}/run.rs": module_text}, {
            f"{CORE}/run.rs": module_text + "tokio::spawn(run);\nsleep(SECOND).await;\n"})[2:6], [
            "Fixed waits:", "  none", "Runtime component candidates:", f"  {CORE}/run.rs:6: tokio::spawn(run);"])

    def test_a_git_command_that_does_not_end_fails_the_report(self):
        with mock.patch.object(module, "GIT_SECONDS", 0.001), contextlib.redirect_stderr(io.StringIO()) as error, \
                mock.patch.object(sys, "argv", ["change-report.py", "HEAD"]):
            self.assertEqual(module.main(), 1)
        self.assertIn("timed out", error.getvalue())

    def test_a_moved_file_and_a_test_that_another_file_has_give_no_item(self):
        text = 'it("moves", go);\nsetTimeout(resolve, 100);\n'
        self.assertEqual(self.report({f"{WEB}/a.test.ts": text, f"{WEB}/same.test.ts": 'it("goes", go);\n',
                                      f"{WEB}/b.test.ts": 'it("goes", go);\n'},
                                     {f"{WEB}/a.test.ts": None, f"{WEB}/new.test.ts": text, f"{WEB}/b.test.ts": None}), [
            "Removed tests:", "  none", "Fixed waits:", "  none", "Runtime component candidates:", "  none",
            "Long files:", "  none"])


if __name__ == "__main__":
    unittest.main()
