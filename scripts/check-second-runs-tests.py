#!/usr/bin/env python3
"""Tests of the second runs, the lanes of a changed area, and the Check Evidence Line (issue 2666): scripts/check-lanes.py,
scripts/check-phases.py, and scripts/check-evidence.sh."""

import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import types
import unittest

ROOT = Path(__file__).resolve().parent.parent


def script(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), ROOT / f"scripts/{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# Its functions load the runner and run lanes in this process.
LANES_TESTS = script("check-lanes-tests")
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
                   'assertionResults': [{'status': 'failed' if failed else 'passed'}]})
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
        module, root = LANES_TESTS.runner_module(), Path(tempfile.mkdtemp(prefix="storyos-second-run-")).resolve()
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
            f"{LANES_TESTS.wait_for(root / 'seen')}; echo other >> {root}/runs; {other}")])]
        code, output, _ = LANES_TESTS.run_lanes(module, lanes, root)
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
            # The run stopped before the second run started, so the line does not name it.
            "another lane fails": ({"b": 1, "other": "exit 1"}, 1, [both, "other"], ""),
        }
        for name, (failures, *expected) in cases.items():
            with self.subTest(name):
                options = {"other": failures.pop("other")} if "other" in failures else {}
                *actual, output = self.run_files(failures, **options)
                self.assertEqual(actual, expected, output)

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
        module, root = LANES_TESTS.runner_module(), Path(tempfile.mkdtemp(prefix="storyos-area-lanes-"))
        separate = root / "apps/web" / module.SEPARATE_BROWSER_SOURCE_FILES[0]
        separate.parent.mkdir(parents=True)
        separate.touch()
        browser, http, journey = (f"apps/web/test/{name}/a.test.ts"
                                  for name in ("browser-source", "node-postgresql", "browser-exact-dist"))
        contract = "apps/web/test/node-contract"
        cases = {
            "a Web test": ({"web": {browser}}, ["browser-source-1"]),
            "the store": ({"crates": {"storyos-adapter-postgres", "storyos-server"}}, [
                "build", "postgres-project-scope", "postgres-challenge", "postgres-plan", "documentation-tests"]),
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

    def test_each_lane_of_store_tests_gives_its_failed_test_one_second_run(self):
        module = LANES_TESTS.runner_module()
        log = "failures:\n    one\n\ntest result: FAILED. 1 passed; 1 failed;\nerror: test failed, to rerun pass `-p x`\n"
        for lane in module.postgres_lanes(ROOT, [])[:2]:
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
                self.assertEqual(LANES_TESTS.runner_module().cargo_failures(log), expected)

    def test_a_selected_phase_file_gets_the_files_that_it_needs(self):
        module = script("check-phases")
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
    def evidence(root, command):
        return subprocess.run(["sh", str(ROOT / "scripts/check-evidence.sh"), "check", "sh", "-c", command], cwd=root,
                              capture_output=True, text=True)

    def test_a_commit_during_the_run_gives_no_evidence_line(self):
        root, commit = self.evidence_repository()
        first = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
        result = self.evidence(root, commit)
        self.assertEqual((result.returncode, result.stdout), (1, ""), result.stderr)
        self.assertIn(f"The commit changed during the run, which started on {first}.", result.stderr)

    def test_the_evidence_line_has_the_fields_of_the_run_and_not_those_of_an_earlier_run(self):
        root, _ = self.evidence_repository()
        write = "mkdir -p target/check; printf ' area=web:1 second-run=a' > target/check/evidence"
        for command, code, end in ((write, 0, "result=PASS .*s area=web:1 second-run=a"), ("exit 1", 1, "result=FAIL .*s")):
            result = self.evidence(root, command)
            self.assertEqual(result.returncode, code, result.stderr)
            self.assertRegex(result.stdout, f"^Check Evidence Line: tier=check commit=[0-9a-f]{{40}} tree=[0-9a-f]{{40}} {end}\n$")


if __name__ == "__main__":
    unittest.main()
