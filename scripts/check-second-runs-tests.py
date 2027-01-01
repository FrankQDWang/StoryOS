#!/usr/bin/env python3
"""Tests of the second runs, the lanes of a changed area, and the Check Evidence Line (issue 2666): scripts/check-lanes.py,
scripts/check-phases.py, and scripts/check-evidence.sh."""

import contextlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import types
import unittest
from unittest import mock

import check_area
from lane_test_tools import ROOT, load, run_lanes, runner_module, wait_for

FAKE_BROWSER_VITEST = """\
import json, pathlib, sys
root = pathlib.Path(__file__).resolve().parent.parent
files = [argument for argument in sys.argv[1:] if argument.endswith('.test.ts')]
with open(root / 'runs', 'a') as record:
    record.write(' '.join(files) + '\\n')
failures = json.loads((root / 'failures.json').read_text())
suites = []
for file in files:
    failed = failures.get(file, 0) > 0
    failures[file] = failures.get(file, 0) - 1
    suites.append({'name': str(root / 'apps/web' / file), 'status': 'failed' if failed else 'passed',
                   'assertionResults': [{'status': 'failed' if failed else 'passed', 'fullName': f'suite {file} title'}]})
(root / 'failures.json').write_text(json.dumps(failures))
print((root / 'log').read_text())
report = next(argument for argument in sys.argv if argument.startswith('--outputFile=')).split('=')[1]
if not (root / 'no-report').exists():
    pathlib.Path(report).write_text(json.dumps({'testResults': suites}))
sys.exit(1 if (root / 'log').read_text() or any(suite['status'] == 'failed' for suite in suites) else 0)
"""


class SecondRunTests(unittest.TestCase):
    def run_files(self, failures, log="", report=True, other="exit 0"):
        """Run the files a and b in one lane beside a lane that ends with the command `other` after the runner has the
        result of the files. Return the code, the runs, the evidence fields, and the output."""
        module, root = runner_module(), Path(tempfile.mkdtemp(prefix="storyos-second-run-")).resolve()
        (root / "scripts").mkdir()
        (root / "scripts/fake.py").write_text(FAKE_BROWSER_VITEST)
        (root / "scripts/browser-vitest.sh").write_text('exec python3 "$(dirname "$0")/fake.py" "$@"\n')
        (root / "failures.json").write_text(json.dumps({f"test/{name}.test.ts": count
                                                        for name, count in failures.items()}))
        (root / "log").write_text(log)
        if not report:
            (root / "no-report").touch()
        browser = module.vitest_lane(root, "browser", "browser-source", ["test/a.test.ts", "test/b.test.ts"])

        def seen(read):
            def result(log):
                try:
                    return read(log)
                finally:
                    (root / "seen").touch()
            return result

        browser.passed, browser.failed = seen(browser.passed), seen(browser.failed)
        lanes = [browser, module.Lane("other", ["sh", "-c", (
            f"{wait_for(root / 'seen')}; echo other >> {root}/runs; {other}")])]
        code, output, _ = run_lanes(module, lanes, root)
        evidence = root / module.EVIDENCE_FILE
        return (code, (root / "runs").read_text().splitlines(), evidence.read_text() if evidence.exists() else "", output)

    def test_only_the_failed_files_run_again_alone_after_the_other_lanes(self):
        both = "test/a.test.ts test/b.test.ts"
        cases = {
            "no failure": ({}, 0, [both, "other"], ""),
            "one failure": ({"b": 1}, 0, [both, "other", "test/b.test.ts"], " second-run=test/b.test.ts"),
            "each file fails one time": ({"a": 1, "b": 1}, 0, [both, "other", "test/a.test.ts", "test/b.test.ts"],
                                         " second-run=test/a.test.ts second-run=test/b.test.ts"),
            "a file fails two times": ({"b": 2}, 1, [both, "other", "test/b.test.ts"], " second-run=test/b.test.ts"),
            # The second runs go on after a second run that fails and after another lane that fails.
            "a file fails two times before the second run of another": (
                {"a": 2, "b": 1}, 1, [both, "other", "test/a.test.ts", "test/b.test.ts"],
                " second-run=test/a.test.ts second-run=test/b.test.ts"),
            "another lane fails": ({"b": 1, "other": "exit 1"}, 1, [both, "other", "test/b.test.ts"],
                                   " second-run=test/b.test.ts"),
        }
        for name, (failures, *expected) in cases.items():
            with self.subTest(name):
                options = {"other": failures.pop("other")} if "other" in failures else {}
                *actual, output = self.run_files(failures, **options)
                self.assertEqual(actual, expected, output)

    def test_the_last_output_is_a_list_with_each_failed_test(self):
        code, _, _, output = self.run_files({"a": 2, "b": 1}, other="exit 3")
        logs = re.search(r"The log: (\S+)/browser.log", output).group(1)
        self.assertEqual((code, output.split("check-lanes: FAIL. ")[1].splitlines()[1:]), (1, [
            f"- Lane other: failed (exit code 3). The log: {logs}/other.log",
            f"- test/a.test.ts: failed two times (exit code 1). The log: {logs}/browser-again-1.log",
            "    test/a.test.ts: suite test/a.test.ts title"]), output)
        # A lane whose failed file is not known also gives the failed tests of its report.
        code, runs, _, output = self.run_files({"b": 1}, log="      Errors  1 error\n")
        self.assertEqual((code, output.splitlines()[-2:]), (1, [
            output.splitlines()[-2], "    test/b.test.ts: suite test/b.test.ts title"]), output)
        self.assertRegex(output.splitlines()[-2], r"^- Lane browser: failed \(exit code 1\)\. The log: ")
        self.assertIn("other", runs)

    def test_a_failure_ends_only_its_lane_and_the_lanes_that_wait_for_it(self):
        module, root = runner_module(), Path(tempfile.mkdtemp(prefix="storyos-lane-failures-")).resolve()

        def refused(_log):
            raise ValueError("the log has no end line")

        def check(name, needs, answer=lambda: None):
            return module.FinalCheck(name, answer, needs=lambda: needs)

        for name, command, options, reason in (
                ("no failed file is known", ["false"], {}, "exit code 1"),
                ("the check of a passed lane fails", ["true"], {"passed": refused}, "the log has no end line"),
                ("a lane does not start", ["/absent/command"], {}, None)):
            with self.subTest(name):
                ran = []
                lanes = [module.Lane("bad", command, **options), module.Lane("waits", ["true"], after=("bad",)),
                         module.Lane("later", ["true"], after=("waits", "good")),
                         module.Lane("good", ["sh", "-c", "sleep 1"])]
                code, text, _ = run_lanes(module, lanes, root, [
                    check("of-bad", ["good", "bad"], lambda: ran.append("of-bad")),
                    check("of-good", ["good"], lambda: ran.append("of-good")),
                    check("refused", [], lambda: refused(""))])
                items = text.split("check-lanes: FAIL. ")[1].splitlines()[1:]
                if reason:
                    self.assertEqual(items[0], f"- Lane bad: failed ({reason}). The log: {root}/target/check/bad.log")
                else:
                    self.assertIn("- Lane bad: failed (the lane did not start: ", items[0])
                self.assertEqual((code, ran, items[1:]), (1, ["of-good"], [
                    "- Lane waits: did not run. It waits for: bad", "- Lane later: did not run. It waits for: waits",
                    "- Final check of-bad: did not run. It needs: bad",
                    "- Final check refused: failed (the log has no end line)"]), text)
                self.assertIn("Lane good: PASS", text)

    def test_the_count_of_the_store_tests_needs_each_lane_that_it_counts(self):
        module, checks, root = runner_module(), [], Path(tempfile.mkdtemp(prefix="storyos-count-")).resolve()
        plan = module.postgres_lanes(root, checks)[1]
        check, = checks
        # With a failed plan, no shard exists, and the count is in the list of the things that did not run.
        self.assertEqual((plan.name, check.name, check.needs()), ("postgres-plan", "postgres-count", ["postgres-plan"]))
        binary = root / "tests"
        binary.write_text("#!/bin/sh\nfor name in a b c d e; do echo \"$name: test\"; done\n")
        binary.chmod(0o755)
        with contextlib.redirect_stdout(io.StringIO()):
            shards = plan.passed(json.dumps({
                "reason": "compiler-artifact", "target": {"kind": ["lib"]}, "profile": {"test": True},
                "executable": str(binary), "manifest_path": str(root / "Cargo.toml")}))
        names = [f"postgres-{index}" for index in range(1, module.POSTGRES_SHARDS + 1)]
        self.assertEqual(([shard.name for shard in shards], check.needs()), (names, ["postgres-plan", *names]))
        again = shards[0].failed("failures:\n    a\n\ntest result: FAILED. 1 passed; 1 failed;\n")
        self.assertEqual(([lane.name for lane in again.values()], check.needs()),
                         (["postgres-1-again-1"], ["postgres-plan", *names, "postgres-1-again-1"]))

    def test_a_failure_that_is_not_one_of_a_test_file_has_no_second_run(self):
        error = "      Errors  1 error\n"
        cases = {
            "an error outside a test that names no file": ({"log": error}, 1, ""),
            "an error outside a test that names its file": (
                {"log": f'This error originated in "test/a.test.ts" test file.\n{error}'}, 1, " second-run=test/a.test.ts"),
            "a run with no report": ({"report": False, "failures": {"a": 1}}, 1, ""),
        }
        for name, (options, *expected) in cases.items():
            with self.subTest(name):
                code, _, evidence, output = self.run_files(**{"failures": {}, **options})
                self.assertEqual([code, evidence], expected, output)

    def test_a_changed_area_gets_only_the_lanes_that_it_needs(self):
        module, root = runner_module(), Path(tempfile.mkdtemp(prefix="storyos-area-lanes-"))
        browser, http, journey = (f"apps/web/test/{name}/a.test.ts"
                                  for name in ("browser-source", "node-postgresql", "browser-exact-dist"))
        contract = "apps/web/test/node-contract"
        cases = {
            "a Web test": ({"web": {browser}}, ["browser-source-1"]),
            "the store": ({"crates": {"storyos-adapter-postgres", "storyos-server"}}, [
                "build", "postgres-project-scope", "postgres-plan", "documentation-tests"]),
            "a crate above the store": ({"crates": {"storyos-server"}}, ["build", "documentation-tests"]),
            "an HTTP test and a journey": ({"web": {http, journey}}, ["package", "phases", "journeys-1"]),
            # The steps of make check-fast run the first file, and the second file needs the release package.
            "a contract test": ({"web": {f"{contract}/a.test.ts"}}, []),
            "a package test": ({"web": {f"{contract}/production-build.test.ts"}}, ["package", "package-tests"]),
            "no test": ({}, []),
        }
        for name, (selected, expected) in cases.items():
            with self.subTest(name):
                area = types.SimpleNamespace(**{"crates": set(), "web": set(), "tools": set(), **selected})
                lanes = module.check_names(module.area_lanes(root, area, []))
                self.assertEqual([lane.name for lane in lanes], expected)
        area = types.SimpleNamespace(crates=set(), web={"apps/web/test/new-project/a.test.ts"}, tools=set())
        with self.assertRaisesRegex(ValueError, "no lane runs these selected files: test/new-project/a.test.ts"):
            module.area_lanes(root, area, [])

    def test_the_journeys_of_a_removed_text_run_with_the_release_package_and_are_in_the_evidence(self):
        module, journey = runner_module(), "apps/web/test/browser-exact-dist/a.test.ts"
        drill = "apps/web/test/browser-exact-dist/drill.test.ts"
        for removed, lanes, evidence, lines in (
                ({"保存": [journey, drill]}, ["package", "journeys-1"], " area=journeys:1 base=abc", [
                    f"check-lanes: no source file has the text '保存' now. Its journeys: {journey}, {drill} "
                    "(only in make check-full)"]),
                ({}, [], " area=none base=abc", [])):
            with self.subTest(removed=removed):
                root, area = Path(tempfile.mkdtemp(prefix="storyos-removed-text-")), check_area.Area()
                area.base, area.removed_texts, area.journeys = "abc", removed, {journey} if removed else set()
                with mock.patch.object(check_area, "changed_area", lambda *_: area), \
                        contextlib.redirect_stdout(io.StringIO()) as output:
                    made = module.changed_lanes(root, "base", [], [])
                self.assertEqual(([lane.name for lane in made], (root / module.EVIDENCE_FILE).read_text(),
                                  output.getvalue().splitlines()), (lanes, evidence, lines))

    def test_each_lane_of_store_tests_gives_its_failed_test_one_second_run(self):
        module = runner_module()
        log = "failures:\n    one\n\ntest result: FAILED. 1 passed; 1 failed;\nerror: test failed, to rerun pass `-p x`\n"
        for lane in module.postgres_lanes(ROOT, [])[:1]:
            with self.subTest(lane.name):
                again = lane.failed(log)["one"]
                self.assertEqual((again.name, again.command), (f"{lane.name}-again-1", [*lane.command, "--exact", "one"]))
                self.assertEqual(again.failed(log), {})
                with self.assertRaisesRegex(ValueError, "the test did not run"):
                    again.passed("test result: ok. 0 passed; 0 failed;")

    def test_the_failed_tests_of_a_rust_log(self):
        failed = ("test a::b ... FAILED\n\nfailures:\n\n---- a::b stdout ----\n    left\n\nfailures:\n    a::b\n\n"
                  "test result: FAILED. 1 passed; 1 failed;\n")
        to_rerun = "error: test failed, to rerun pass `-p x --lib`\n"
        cases = {"a shard": (failed, ["a::b"]), "cargo": (failed + to_rerun, ["a::b"]),
                 "a second binary that ended with no result": (failed + to_rerun * 2, []),
                 "a compile error": ("error[E0308]: mismatched types\n", [])}
        for name, (log, expected) in cases.items():
            with self.subTest(name):
                self.assertEqual(runner_module().cargo_failures(log), expected)

    def test_a_selected_phase_file_gets_the_files_that_it_needs(self):
        module = load(ROOT / "scripts/check-phases.py")
        names = {name: f"apps/web/test/{name}.test.ts" for name in "abcd"}
        phases = [{"name": "one", "files": [names["a"], names["b"], names["c"]],
                   "after": {names["a"]: [], names["b"]: [names["a"]], names["c"]: [names["b"]]}},
                  {"name": "two", "files": [names["d"]], "after": {names["d"]: []}}]
        self.assertEqual([(phase["name"], phase["files"]) for phase in module.only(phases, ["test/b.test.ts"])],
                         [("one", [names["a"], names["b"]])])
        with self.assertRaisesRegex(ValueError, "not a file of a shared phase: apps/web/test/e.test.ts"):
            module.only(phases, ["test/e.test.ts"])

    @staticmethod
    def evidence_repository():
        """A new repository with one commit. Return its directory and a command that makes a second commit."""
        root = Path(tempfile.mkdtemp(prefix="storyos-evidence-"))
        commit = "git -c user.name=test -c user.email=test@example.invalid commit -q --allow-empty -m test"
        (root / ".gitignore").write_text("target/\n")
        subprocess.run(["sh", "-ec", f"git init -q; git add .; {commit}"], cwd=root, check=True)
        return root, commit

    @staticmethod
    def evidence(root, command, *options, tier="check"):
        return subprocess.run(["sh", str(ROOT / "scripts/check-evidence.sh"), *options, tier, "sh", "-c", command], cwd=root,
                              capture_output=True, text=True,
                              env={**os.environ, "STORYOS_SLOT_FOLDER": str(root / "target/verify-slots")})

    def test_a_commit_during_the_run_gives_no_evidence_line(self):
        root, commit = self.evidence_repository()
        first = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
        result = self.evidence(root, commit)
        self.assertEqual((result.returncode, result.stdout), (1, ""), result.stderr)
        self.assertIn(f"The commit changed during the run, which started on {first}.", result.stderr)

    def test_the_change_report_comes_before_the_line_also_after_a_failure_and_changes_no_result(self):
        root, _ = self.evidence_repository()
        for base, code, first in (("HEAD", 0, r"Change report from \w+ to HEAD"), ("HEAD", 1, r"Change report from \w+ to HEAD"),
                                  ("absent", 0, "The change report failed")):
            with self.subTest(base=base, code=code):
                result = self.evidence(root, f"echo ran; exit {code}", "--report", base)
                self.assertEqual(result.returncode, code, result.stderr)
                self.assertRegex(result.stdout, rf"(?s)^ran\n{first}.*\nCheck Evidence Line: [^\n]+\n\Z")

    def test_the_evidence_line_has_the_fields_of_the_run_and_not_those_of_an_earlier_run(self):
        root, _ = self.evidence_repository()
        write = "mkdir -p target/check; printf ' area=web:1 second-run=a' > target/check/evidence"
        for command, code, end in ((write, 0, "result=PASS .*s area=web:1 second-run=a"), ("exit 1", 1, "result=FAIL .*s")):
            result = self.evidence(root, command)
            self.assertEqual(result.returncode, code, result.stderr)
            self.assertRegex(result.stdout, f"^Check Evidence Line: tier=check commit=[0-9a-f]{{40}} tree=[0-9a-f]{{40}} {end}\n$")

    def test_the_fast_tier_does_not_use_the_evidence_of_another_tier(self):
        root, _ = self.evidence_repository()
        evidence = root / "target/check/evidence"
        evidence.parent.mkdir(parents=True)
        evidence.write_text(" area=web:1")
        result = self.evidence(root, "true", tier="check-fast")
        self.assertRegex(result.stdout, r"^Check Evidence Line: tier=check-fast .* duration=\d+s\n\Z")
        self.assertEqual(evidence.read_text(), " area=web:1")


if __name__ == "__main__":
    unittest.main()
