#!/usr/bin/env python3
"""Tests of scripts/mutation-rows.py (issue 2197), with no browser and no Vitest.

The JSON reports under scripts/fixtures/mutation-rows/ are recorded Vitest runs of
apps/web/test/browser-source/assistant-disclosure-refusal.integration.test.ts, with the paths of the host replaced.
make check and make check-full run these tests after the make check-fast steps."""

import contextlib
import importlib.util
import io
import json
from pathlib import Path
import re
import tempfile
import unittest
from unittest import mock

SCRIPTS = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("mutation_rows", SCRIPTS / "mutation-rows.py")
rows_module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(rows_module)

FIXTURES = SCRIPTS / "fixtures/mutation-rows"
TEST_FILE = "apps/web/test/browser-source/assistant-disclosure-refusal.integration.test.ts"
RECORDED_FILE = Path("/work/copy") / TEST_FILE
TEST = "shows one plain sentence and no decision for a refused request: disclosure_outside_grant"
COMMIT, TREE = "a" * 40, "b" * 40


def row(**fields):
    return {"name": "no sentence", "file": "apps/web/src/assistant-request-record.ts", "find": "A;", "replace": "B;",
            "project": "browser-source", "test_file": TEST_FILE, "test": TEST, **fields}


def report(name):
    return json.loads((FIXTURES / f"{name}.json").read_text())


class ListReaderTests(unittest.TestCase):
    def test_reads_a_list_of_rows(self):
        rows = [row(), row(name="no step", replace=""), row(name="no change", expect="pass", reason="No change.")]
        self.assertEqual(rows_module.read_rows(json.dumps(rows)), rows)

    def test_refuses_a_list_or_a_row_that_is_not_complete(self):
        cases = {"not JSON": ("[", "not JSON"),
                 "no rows": ("[]", "not a list of rows"),
                 "an object": ("{}", "not a list of rows"),
                 "a row that is not an object": ("[1]", "row 1 is not an object"),
                 "no test": ([row(test="")], 'row 1 "no sentence" has no text in \\[\'test\'\\]'),
                 "no text to replace": ([row(find="")], "has no text in \\['find'\\]"),
                 "the same text": ([row(replace="A;")], "the new text is the text to replace"),
                 "an unknown field": ([row(extra="x")], "unknown fields \\['extra'\\]"),
                 "expect fail": ([row(expect="fail", reason="x")], 'can only be "pass"'),
                 "expect pass with no reason": ([row(expect="pass")], 'can only be "pass", with a "reason"'),
                 "a reason with no expect": ([row(reason="x")], 'has a "reason" and no "expect"'),
                 "a test outside apps/web": ([row(test_file="crates/a/tests/b.rs")], "not under apps/web/"),
                 "two rows with one name": ([row(), row()], 'row 2 "no sentence": another row has the same name')}
        for name, (value, refusal) in cases.items():
            text = value if isinstance(value, str) else json.dumps(value)
            with self.subTest(name), self.assertRaisesRegex(rows_module.RowError, refusal):
                rows_module.read_rows(text)


class ReplaceTests(unittest.TestCase):
    def test_replaces_a_text_that_is_in_the_file_one_time(self):
        self.assertEqual(rows_module.mutate("x A; y", 1, row()), "x B; y")

    def test_refuses_a_text_that_is_not_in_the_file_exactly_one_time(self):
        for text, count in (("x y", 0), ("A; A;", 2)):
            with self.subTest(count), self.assertRaisesRegex(
                    rows_module.RowError, f'^row 3 "no sentence": the text to replace is in '
                                          f"apps/web/src/assistant-request-record.ts {count} times, not one time$"):
                rows_module.mutate(text, 3, row())


class NamePatternTests(unittest.TestCase):
    def test_matches_only_the_exact_full_name(self):
        name = "waits 1.5 s (a [b] {c}) for a|b at ^1$ + 2* ? / \\"
        pattern = re.compile(rows_module.name_pattern(name))
        self.assertIsNotNone(pattern.search(name))
        for other in (name + " later", "the " + name, name.replace("1.5", "105")):
            with self.subTest(other):
                self.assertIsNone(pattern.search(other))


class ReportReaderTests(unittest.TestCase):
    def test_reads_the_one_test_that_passed_or_failed(self):
        self.assertEqual(rows_module.test_result(report("passed"), RECORDED_FILE, 1, row()),
                         {"status": "passed", "counts": "1 passed | 1 skipped (2)", "message": ""})
        self.assertEqual(rows_module.test_result(report("failed"), RECORDED_FILE, 1, row()),
                         {"status": "failed", "counts": "1 failed | 1 skipped (2)",
                          "message": "AssertionError: expected { …(2) } to deeply equal { …(2) }"})

    def test_refuses_a_run_that_is_not_exactly_the_one_test(self):
        cases = {"two tests": ("two-tests", "2 tests ran"),
                 "no test": ("no-test", f'the test "{TEST}" did not run \\(2 skipped \\(2\\)\\)$'),
                 "a file that does not load": ("load-error", f'the test "{TEST}" did not run \\(no tests \\(0\\)\\)$')}
        for name, (fixture, refusal) in cases.items():
            with self.subTest(name), self.assertRaisesRegex(rows_module.RowError, f'^row 2 "no sentence": {refusal}'):
                rows_module.test_result(report(fixture), RECORDED_FILE, 2, row())

    def test_refuses_a_run_of_another_file(self):
        with self.assertRaisesRegex(rows_module.RowError, f"not only {TEST_FILE}"):
            rows_module.test_result(report("passed"), Path("/work/copy/apps/web/test/other.test.ts"), 1, row())


class OutputTests(unittest.TestCase):
    def test_gives_the_table_the_list_file_and_the_evidence_line(self):
        rows = [row(), row(name="a | b", expect="pass", reason="No change.")]
        failed = {"status": "failed", "counts": "1 failed | 1 skipped (2)", "message": "Error: " + "a|b " * 50}
        passed = {"status": "passed", "counts": "1 passed | 1 skipped (2)", "message": ""}
        text, result = rows_module.markdown(rows, [(passed, failed), (passed, passed)], "[\n]\n", COMMIT, TREE,
                                            "2026-12-10T00:00:00Z")
        message = "Error: " + "a\\|b " * 38 + "…"
        self.assertEqual((text, result), (
            "| Row | File | Test | On the head | Under the mutation | Expected |\n|---|---|---|---|---|---|\n"
            f"| no sentence | `apps/web/src/assistant-request-record.ts` | {TEST} | passed: 1 passed \\| 1 skipped (2) "
            f"| failed: 1 failed \\| 1 skipped (2): {message} | fail |\n"
            f"| a \\| b | `apps/web/src/assistant-request-record.ts` | {TEST} | passed: 1 passed \\| 1 skipped (2) "
            "| passed: 1 passed \\| 1 skipped (2) | pass |\n\n"
            "<details>\n<summary>The list file</summary>\n\n```json\n[\n]\n```\n\n</details>\n\n"
            f"Mutation Evidence Line: commit={COMMIT} tree={TREE} rows=2 failed=1 passed=1 result=PASS "
            "time=2026-12-10T00:00:00Z\n", True))

    def test_gives_fail_when_a_row_does_not_have_its_expected_result(self):
        passed = {"status": "passed", "counts": "1 passed (1)", "message": ""}
        text, result = rows_module.markdown([row()], [(passed, passed)], "```\n", COMMIT, TREE, "t")
        self.assertFalse(result)
        self.assertIn("\n````json\n```\n````\n", text)
        self.assertTrue(text.endswith("rows=1 failed=0 passed=1 result=FAIL time=t\n"))


class RunTests(unittest.TestCase):
    """The command with a recorded report in place of each Vitest run: an error names the row, and no table."""

    def run_command(self, rows, fixture):
        with tempfile.TemporaryDirectory() as directory:
            work, list_file = Path(directory) / "mutation-rows", Path(directory) / "rows.json"
            list_file.write_text(json.dumps(rows))

            def make_copy(_commit, copy):
                (copy / "apps/web/src").mkdir(parents=True)
                (copy / rows[0]["file"]).write_text("A; A;" if fixture is None else "x A; y")

            def run_test(_copy, _work, _step, index, test_row):
                return rows_module.test_result(report(fixture), RECORDED_FILE, index, test_row)

            out, err = io.StringIO(), io.StringIO()
            with mock.patch.object(rows_module, "WORK", work), \
                    mock.patch.object(rows_module, "git", lambda *arguments: "" if arguments[0] == "status" else COMMIT), \
                    mock.patch.object(rows_module, "make_copy", make_copy), \
                    mock.patch.object(rows_module, "run_test", run_test), \
                    contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                status = rows_module.main([str(list_file)])
            return status, out.getvalue(), err.getvalue(), list(work.iterdir())

    def test_an_error_names_the_row_and_gives_no_table(self):
        cases = {"a text that is in the file two times": (None, "the text to replace is in"),
                 "a test name that matches two tests": ("two-tests", "2 tests ran"),
                 "a test name that matches no test": ("no-test", "the test .* did not run")}
        for name, (fixture, refusal) in cases.items():
            with self.subTest(name):
                status, out, err, left = self.run_command([row()], fixture)
                self.assertEqual((status, out, left), (1, "", []))
                self.assertRegex(err, f'^mutation-rows: row 1 "no sentence": {refusal}')

    def test_refuses_a_working_tree_with_changes(self):
        err = io.StringIO()
        with tempfile.TemporaryDirectory() as directory:
            list_file = Path(directory) / "rows.json"
            list_file.write_text(json.dumps([row()]))
            with mock.patch.object(rows_module, "git", lambda *arguments: " M a.py\n"), \
                    contextlib.redirect_stderr(err):
                self.assertEqual(rows_module.main([str(list_file)]), 1)
        self.assertEqual(err.getvalue(), "mutation-rows: the working tree has changes: commit them, "
                                         "then run the command again\n")


if __name__ == "__main__":
    unittest.main()
