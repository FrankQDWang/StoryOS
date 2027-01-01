#!/usr/bin/env python3
"""Tests of scripts/mutation-rows.py (issue 2197), with no browser and no Vitest.

The JSON reports under scripts/fixtures/mutation-rows/ are recorded Vitest runs, with the paths of the host replaced:
same-name.json of a node-contract file with two tests named "gives one" and one test named "gives two", the others of
apps/web/test/browser-source/assistant-disclosure-refusal.integration.test.ts.
make check-full runs these tests, and make check runs them for a change of the script."""

import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile
import time
import unittest
from unittest import mock

# A shell starts a command with `&` with SIGINT ignored. This handler gives the tests the default action.
signal.signal(signal.SIGINT, signal.default_int_handler)
SCRIPTS = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("mutation_rows", SCRIPTS / "mutation-rows.py")
rows_module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(rows_module)

FIXTURES = SCRIPTS / "fixtures/mutation-rows"
TEST_FILE = "apps/web/test/browser-source/assistant-disclosure-refusal.integration.test.ts"
RECORDED_COPY = "/work/copy"
RECORDED_FILE = Path(RECORDED_COPY) / TEST_FILE
SAME_NAME_FILE = "apps/web/test/node-contract/same-name.test.ts"
# The project and the test file of each recorded run.
RECORDED_RUNS = {"same-name": ("node-contract", SAME_NAME_FILE)}
TEST = "shows one plain sentence and no decision for a refused request: disclosure_outside_grant"
COMMIT, TREE = "a" * 40, "b" * 40
STATUS = ("--no-optional-locks", "status", "--porcelain")


def clean_git(*arguments):
    return "" if arguments == STATUS else COMMIT


def row(**fields):
    return {"name": "no sentence", "file": "apps/web/src/assistant-request-record.ts", "find": "A;", "replace": "B;",
            "project": "browser-source", "test_file": TEST_FILE, "test": TEST, **fields}


def report(name):
    return json.loads((FIXTURES / f"{name}.json").read_text())


class ListReaderTests(unittest.TestCase):
    def test_reads_a_list_of_rows(self):
        rows = [row(), row(name="no step", replace=""), row(name="no change", expect="pass", reason="No change."),
                row(name="no change", test="another test"), row(file="generated/typescript/a/client.mjs"),
                row(file="apps/web/vite.config.ts"), row(file="generated/route-catalog/a.json"),
                row(file="apps/web/testx/a.ts"), row(file="./apps/web/src/a.ts", test_file=f"./{TEST_FILE}")]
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
                 "a test outside apps/web": ([row(test_file="crates/a/tests/b.rs")], "test file is not"),
                 "a test file as the file": ([row(file=TEST_FILE)], "not a relative path of a product file"),
                 "a test fixture as the file": ([row(file="generated/golden-wire/a/get-protocol-profile.json")],
                                                "not a relative path of a product file")}
        for name, (value, refusal) in cases.items():
            text = value if isinstance(value, str) else json.dumps(value)
            with self.subTest(name), self.assertRaisesRegex(rows_module.RowError, refusal):
                rows_module.read_rows(text)


PATH_ERRORS = {"an absolute file": (dict(file="/work/checkout/apps/web/src/a.ts"), "the file is not a relative path"),
               "a file with a '..' part": (dict(file="apps/web/src/../test/a.ts"), "the file is not a relative path"),
               "an absolute test file": (dict(test_file=f"/work/checkout/{TEST_FILE}"), "the test file is not a relative"),
               "a test file with a '..' part": (dict(test_file="apps/web/../x.test.ts"), "the test file is not a relative")}


class ReplaceTests(unittest.TestCase):
    def test_replaces_a_text_that_is_in_the_file_one_time(self):
        self.assertEqual(rows_module.mutate("x A; y", 1, row()), "x B; y")

    def test_refuses_a_text_that_does_not_start_at_exactly_one_position(self):
        for text, find, count in (("x y", "A;", 0), ("A; A;", "A;", 2), ("a === b", "==", 2)):
            with self.subTest(text), self.assertRaisesRegex(
                    rows_module.RowError, f'^row 3 "no sentence": the text to replace starts at {count} positions in '
                                          "apps/web/src/assistant-request-record.ts, not at one position$"):
                rows_module.mutate(text, 3, row(find=find))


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
        same_name = row(test_file=SAME_NAME_FILE, test="gives one")
        cases = {"two tests with the same name": ("same-name", same_name, Path(RECORDED_COPY) / SAME_NAME_FILE,
                                                  "2 tests ran \\(\\['gives one', 'gives one'\\]\\)"),
                 "no test": ("no-test", row(), RECORDED_FILE, f'the test "{TEST}" did not run \\(2 skipped \\(2\\)\\)$'),
                 "a file that does not load": ("load-error", row(), RECORDED_FILE,
                                               f'the test "{TEST}" did not run \\(no tests \\(0\\)\\)$')}
        for name, (fixture, test_row, test_file, refusal) in cases.items():
            with self.subTest(name), self.assertRaisesRegex(rows_module.RowError, f'^row 2 "no sentence": {refusal}'):
                rows_module.test_result(report(fixture), test_file, 2, test_row)

    def test_refuses_a_run_of_another_file(self):
        with self.assertRaisesRegex(rows_module.RowError, f"not only {TEST_FILE}"):
            rows_module.test_result(report("passed"), Path("/work/copy/apps/web/test/other.test.ts"), 1, row())


class OutputTests(unittest.TestCase):
    def test_gives_the_table_the_list_file_and_the_evidence_line(self):
        long_test = "keeps the full name of a test " * 7
        rows = [row(), row(name="a | b", test=long_test, expect="pass", reason="No change.")]
        failed = {"status": "failed", "counts": "1 failed | 1 skipped (2)", "message": "Error: " + "a|b " * 50}
        passed = {"status": "passed", "counts": "1 passed | 1 skipped (2)", "message": ""}
        text, result = rows_module.markdown(rows, [(passed, failed), (passed, passed)], "[\n]\n", COMMIT, TREE,
                                            "2026-12-10T00:00:00Z")
        message = "Error: " + "a\\|b " * 38 + "…"
        self.assertEqual((text, result), (
            "| Row | File | Test | On the head | Under the mutation | Expected |\n|---|---|---|---|---|---|\n"
            f"| 1. no sentence | `apps/web/src/assistant-request-record.ts` | {TEST} | passed: 1 passed \\| 1 skipped (2) "
            f"| failed: 1 failed \\| 1 skipped (2): {message} | fail |\n"
            f"| 2. a \\| b | `apps/web/src/assistant-request-record.ts` | {long_test.strip()} | "
            "passed: 1 passed \\| 1 skipped (2) "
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
    """The command with a recorded JSON report in place of each Vitest run.

    The fake Vitest run keeps the results whose full names the `-t` pattern of the command matches, as Vitest does,
    and writes the report to the `--outputFile` of the command."""

    def run_command(self, test_row, fixture, product_text="x A; y"):
        with tempfile.TemporaryDirectory() as directory:
            work, list_file = Path(directory) / "mutation-rows", Path(directory) / "rows.json"
            list_file.write_text(json.dumps([test_row]))

            def make_copy(_commit, copy):
                (copy / "apps/web/src").mkdir(parents=True)
                (copy / test_row["file"]).write_text(product_text)

            def run_vitest(command, cwd, log, _temporary):
                project, test_file = RECORDED_RUNS.get(fixture, ("browser-source", TEST_FILE))
                self.assertEqual(command[2:5], ["--project", project, str(Path(test_file).relative_to("apps/web"))])
                pattern = re.compile(command[command.index("-t") + 1])
                recorded = json.dumps(report(fixture)).replace(RECORDED_COPY, str(cwd.parent.parent))
                data = json.loads(recorded)
                for suite in data["testResults"]:
                    suite["assertionResults"] = [test if pattern.search(test["fullName"]) else {**test, "status": "skipped"}
                                                 for test in suite["assertionResults"]]
                statuses = [test["status"] for suite in data["testResults"] for test in suite["assertionResults"]]
                data.update(numPassedTests=statuses.count("passed"), numFailedTests=statuses.count("failed"),
                            numPendingTests=statuses.count("skipped"), success="failed" not in statuses)
                Path(command[-1].removeprefix("--outputFile=")).write_text(json.dumps(data))
                log.write_text("Vitest output\n")
                return 0 if data["success"] else 1

            out, err = io.StringIO(), io.StringIO()
            with mock.patch.object(rows_module, "WORK", work), \
                    mock.patch.object(rows_module, "git", clean_git), \
                    mock.patch.object(rows_module, "make_copy", make_copy), \
                    mock.patch.object(rows_module, "run_vitest", run_vitest), \
                    contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                status = rows_module.main([str(list_file)])
            return status, out.getvalue(), err.getvalue(), list(work.iterdir())

    def test_an_error_names_the_row_and_gives_no_table(self):
        cases = {"a text that is in the file two times": (row(), "passed", "A; A;", "the text to replace starts at 2"),
                 "a test name that matches two tests": (row(project="node-contract", test_file=SAME_NAME_FILE,
                                                            test="gives one"), "same-name", "x A; y", "2 tests ran"),
                 "a test name that matches no test": (row(test=TEST[:30]), "passed", "x A; y", "the test .* did not run")}
        for name, (test_row, fixture, product_text, refusal) in cases.items():
            with self.subTest(name):
                status, out, err, left = self.run_command(test_row, fixture, product_text)
                self.assertEqual((status, out, left), (1, "", []))
                self.assertRegex(err, f'(?m)^mutation-rows: row 1 "no sentence": {refusal}')

    def test_gives_the_table_for_the_head_and_the_mutation(self):
        status, out, err, left = self.run_command(row(expect="pass", reason="No change."), "passed")
        self.assertEqual((status, left), (0, []))
        self.assertIn("| passed: 1 passed \\| 1 skipped (2) | passed: 1 passed \\| 1 skipped (2) | pass |\n", out)
        self.assertEqual(err, 'mutation-rows: row 1 "no sentence": the test alone on the head\n'
                              'mutation-rows: row 1 "no sentence": the test alone under the mutation\n')

    def test_a_run_that_does_not_end_is_an_error_that_names_the_row(self):
        with mock.patch.object(rows_module, "run_vitest", lambda *_arguments: None), \
                tempfile.TemporaryDirectory() as directory, contextlib.redirect_stderr(io.StringIO()):
            work = Path(directory)
            (work / "copy/apps/web").mkdir(parents=True)
            (work / "1-on the head.log").write_text("")
            with self.assertRaisesRegex(rows_module.RowError, '^row 1 "no sentence": Vitest did not end in 300 s'):
                rows_module.run_test(work / "copy", work, "on the head", 1, row())

    def test_a_path_out_of_the_copy_is_an_error_that_names_the_row_before_the_copy(self):
        for name, (fields, refusal) in PATH_ERRORS.items():
            with self.subTest(name), tempfile.TemporaryDirectory() as directory:
                list_file = Path(directory) / "rows.json"
                list_file.write_text(json.dumps([row(), row(name="out", **fields)]))
                err = io.StringIO()
                with mock.patch.object(rows_module, "git", mock.Mock(side_effect=AssertionError("git"))), \
                        mock.patch.object(rows_module, "make_copy", mock.Mock(side_effect=AssertionError("copy"))), \
                        contextlib.redirect_stderr(err):
                    self.assertEqual(rows_module.main([str(list_file)]), 1)
                self.assertRegex(err.getvalue(), f'^mutation-rows: row 2 "out": {refusal}')

    def test_refuses_a_list_file_that_is_not_there_in_one_line(self):
        err = io.StringIO()
        with tempfile.TemporaryDirectory() as directory, contextlib.redirect_stderr(err):
            self.assertEqual(rows_module.main([f"{directory}/rows.json"]), 1)
        self.assertEqual(err.getvalue(), f"mutation-rows: the list file {directory}/rows.json cannot be read: "
                                         "No such file or directory\n")

    def test_refuses_a_working_tree_with_changes_and_gives_its_lines(self):
        err = io.StringIO()
        with tempfile.TemporaryDirectory() as directory:
            list_file = Path(directory) / "rows.json"
            list_file.write_text(json.dumps([row()]))
            git = mock.Mock(return_value=" M a.py\n?? rows.json\n")
            with mock.patch.object(rows_module, "git", git), contextlib.redirect_stderr(err):
                self.assertEqual(rows_module.main([str(list_file)]), 1)
        # The status takes no optional lock of the index, so that a Git command of the author does not fail.
        git.assert_called_once_with(*STATUS)
        self.assertEqual(err.getvalue(), "mutation-rows: the working tree has changes: commit them, "
                                         "then run the command again:\n M a.py\n?? rows.json\n\n")


class ProcessTests(unittest.TestCase):
    """Real child processes and signals, with short times."""

    def test_gives_a_run_its_own_temporary_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            log = Path(directory) / "log"
            self.assertEqual(rows_module.run_vitest(["sh", "-c", 'echo "$TMPDIR"'], directory, log,
                                                    Path(directory) / "tmp"), 0)
            self.assertEqual(log.read_text(), f"{directory}/tmp\n")

    def test_stops_a_run_that_does_not_end(self):
        with tempfile.TemporaryDirectory() as directory, \
                mock.patch.object(rows_module, "RUN_TIME_LIMIT_SECONDS", 0.5):
            self.assertIsNone(rows_module.run_vitest(["sleep", "30"], directory, Path(directory) / "log", directory))

    def test_stops_each_process_of_the_group_of_a_run(self):
        with tempfile.TemporaryDirectory() as directory:
            # The shell starts a worker that ignores SIGTERM, gives its process ID, and waits for it.
            process = rows_module.start(["sh", "-c", "trap '' TERM; sleep 30 & echo $!; wait"], directory,
                                        subprocess.PIPE, directory)
            worker = int(process.stdout.readline())
            process.stdout.close()
            with mock.patch.object(rows_module, "STOP_TIME_LIMIT_SECONDS", 0.5):
                rows_module.stop(process)
            # The system ends a killed process soon after the signal: wait for that state, at most 5 s.
            for _ in range(50):
                state = subprocess.run(["ps", "-o", "stat=", "-p", str(worker)], capture_output=True, text=True)
                if state.stdout.strip()[:1] in ("", "Z"):
                    break
                time.sleep(0.1)
            self.assertIn(state.stdout.strip()[:1], ("", "Z"))
            self.assertEqual(process.returncode, -signal.SIGKILL)

    def test_a_sigterm_during_the_start_of_a_run_stops_the_run(self):
        # The signal comes after the child process starts and before `start` gives it back.
        processes = []

        def start(*arguments):
            processes.append(rows_module.__dict__["start_real"](*arguments))
            os.kill(os.getpid(), signal.SIGTERM)
            return processes[0]

        handler = signal.signal(signal.SIGTERM, rows_module.stopped)
        try:
            with tempfile.TemporaryDirectory() as directory, \
                    mock.patch.dict(rows_module.__dict__, start_real=rows_module.start), \
                    mock.patch.object(rows_module, "start", start), self.assertRaises(rows_module.Stopped):
                rows_module.run_vitest(["sleep", "30"], directory, Path(directory) / "log", directory)
            self.assertEqual(processes[0].poll(), -signal.SIGTERM)
        finally:
            signal.signal(signal.SIGTERM, handler)
            if processes and processes[0].poll() is None:
                os.killpg(processes[0].pid, signal.SIGKILL)
                processes[0].wait()

    def test_a_signal_at_the_entry_of_the_removal_arrives_after_it(self):
        # The signal comes just after the first change of the signals in `remove`, of each kind.
        for number, error in ((signal.SIGTERM, rows_module.Stopped), (signal.SIGINT, KeyboardInterrupt)):
            with self.subTest(signal.Signals(number).name), tempfile.TemporaryDirectory() as directory:
                work = Path(directory) / "work"
                (work / "copy").mkdir(parents=True)
                sent = []

                class Signals:
                    def __getattr__(self, name):
                        value = getattr(signal, name)
                        if name not in ("signal", "pthread_sigmask"):
                            return value

                        def change(*arguments):
                            changed = value(*arguments)
                            if not sent:
                                sent.append(number)
                                os.kill(os.getpid(), number)
                            return changed
                        return change

                handlers = {other: signal.getsignal(other) for other in (signal.SIGINT, signal.SIGTERM)}
                signal.signal(signal.SIGTERM, rows_module.stopped)
                try:
                    with mock.patch.object(rows_module, "signal", Signals()), self.assertRaises(error):
                        rows_module.remove(work)
                finally:
                    for other, handler in handlers.items():
                        signal.signal(other, handler)
                self.assertEqual((sent, work.exists()), ([number], False))
                self.assertFalse({signal.SIGINT, signal.SIGTERM} & signal.pthread_sigmask(signal.SIG_BLOCK, []))

    def test_a_sigterm_during_a_run_stops_the_run_and_removes_the_copy(self):
        with tempfile.TemporaryDirectory() as directory:
            work, list_file = Path(directory) / "mutation-rows", Path(directory) / "rows.json"
            list_file.write_text(json.dumps([row()]))
            runs = []

            def make_copy(_commit, copy):
                (copy / "apps/web/src").mkdir(parents=True)
                (copy / row()["file"]).write_text("x A; y")

            def run_vitest(command, cwd, log, temporary):
                runs.append(command)
                command = ["sh", "-c", f"kill -TERM {os.getpid()}; exec sleep 30"]
                return rows_module.__dict__["run_vitest_real"](command, cwd, log, temporary)

            err = io.StringIO()
            handler = signal.getsignal(signal.SIGTERM)
            try:
                with mock.patch.object(rows_module, "WORK", work), \
                        mock.patch.object(rows_module, "git", clean_git), \
                        mock.patch.object(rows_module, "make_copy", make_copy), \
                        mock.patch.dict(rows_module.__dict__, run_vitest_real=rows_module.run_vitest), \
                        mock.patch.object(rows_module, "run_vitest", run_vitest), \
                        contextlib.redirect_stderr(err):
                    self.assertEqual(rows_module.main([str(list_file)]), 143)
                self.assertIs(signal.getsignal(signal.SIGTERM), handler)
            finally:
                signal.signal(signal.SIGTERM, handler)
            self.assertEqual((len(runs), list(work.iterdir())), (1, []))
            self.assertTrue(err.getvalue().endswith("mutation-rows: stopped by SIGTERM; the copy is removed\n"))


if __name__ == "__main__":
    unittest.main()
