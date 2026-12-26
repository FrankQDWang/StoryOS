#!/usr/bin/env python3
"""Tests of scripts/check-lanes.py (issues 1711, 1712, 2666), scripts/check-phases.py, scripts/check-evidence.sh, and
scripts/browser-vitest.sh (issues 1734, 1741).

CHECK_LANES_SCRIPT gives another runner to test, for example the runner of an earlier commit.
"""

import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import types
import unittest
import unittest.mock
import uuid

ROOT = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).strip())
RUNNER = os.environ.get("CHECK_LANES_SCRIPT", str(ROOT / "scripts/check-lanes.py"))
# scripts/dev-postgres.sh names each container of a `with` run storyos-check-<checkout id>-<pid>.
CHECKOUT_ID = hashlib.sha256(os.path.realpath(ROOT).encode()).hexdigest()[:20]
IMAGE_LINE = re.search(r"^storyos_postgres_image=(\S+)$",
                       (ROOT / "scripts/lib/controlled-postgres.sh").read_text(), re.MULTILINE)
if IMAGE_LINE is None:
    raise SystemExit("scripts/lib/controlled-postgres.sh does not set storyos_postgres_image")
IMAGE = IMAGE_LINE.group(1)


def runner(*lanes, **options):
    arguments = [sys.executable, RUNNER]
    for lane in lanes:
        arguments += ["--lane", lane]
    return subprocess.Popen(arguments, cwd=ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True, **options)


def wait_for(path):
    """A shell loop that waits for the file. The time limit of a lane is its only limit, because the start of a
    process can take more than one minute on a busy machine."""
    return f"while [ ! -e {path} ]; do sleep 0.1; done"


def docker_names(command, field="{{.Name}}"):
    return subprocess.run(["docker", *command, "--format", field], capture_output=True, text=True,
                          check=True).stdout.split()


def containers():
    return docker_names(["ps", "-a"], "{{.Names}}")


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def send(kill, pid, number):
    """Send the signal. Return False when the process or its group already ended (issue 1736).

    macOS answers EPERM for a group whose processes all ended and are not reaped.
    """
    try:
        kill(pid, number)
        return True
    except (ProcessLookupError, PermissionError):
        return False


def pids_of(command_line):
    """Return the IDs of the processes whose command line is exactly this text."""
    return [int(line.split(None, 1)[0]) for line in subprocess.run(
        ["ps", "-A", "-o", "pid=,command="], capture_output=True, text=True, check=True).stdout.splitlines()
        if line.split(None, 1)[1:] == [command_line]]


class StopTests(unittest.TestCase):
    def setUp(self):
        self.directory = Path(tempfile.mkdtemp(prefix="storyos-check-lanes-"))
        self.marker = uuid.uuid4().hex[:12]
        # A unique duration identifies the sleep of a test, for example "sleep 287.004211".
        self.sleep = f"sleep 287.{uuid.uuid4().int % 1000000:06d}"
        self.watched = []

    def tearDown(self):
        for pid in self.watched + pids_of(self.sleep):
            if alive(pid):
                send(os.kill, pid, signal.SIGKILL)

    def wait_for_sleep(self, process):
        """Wait until the sleep of a lane of the runner `process` runs. Only the end of the runner ends the wait."""
        while not pids_of(self.sleep) and process.poll() is None:
            time.sleep(0.1)
        self.watched += pids_of(self.sleep)
        self.assertTrue(self.watched, f"{self.sleep} did not start")

    def assert_gone(self, pid, output):
        deadline = time.monotonic() + 5
        while alive(pid) and time.monotonic() < deadline:
            time.sleep(0.1)
        self.assertFalse(alive(pid), f"the process {pid} of the run still runs\n{output}")

    def interrupt(self, process):
        os.killpg(process.pid, signal.SIGINT)
        output, _ = process.communicate(timeout=120)
        self.assertEqual(process.returncode, 130, output)
        self.assertIn("check-lanes: interrupted. The lanes are stopped.", output)
        return output

    def test_the_stop_removes_only_the_docker_resources_of_its_own_run(self):
        own, unlabelled, other_run = (f"storyos-check-{CHECKOUT_ID}-{kind}-{self.marker}"
                                      for kind in ("own", "unlabelled", "other-run"))
        label = "--label \"storyos.check-run=$STORYOS_CHECK_RUN\""
        try:
            subprocess.run(["docker", "create", "--name", unlabelled, IMAGE], capture_output=True, check=True)
            subprocess.run(["docker", "create", "--name", other_run, "--label", "storyos.check-run=another-run",
                            IMAGE], capture_output=True, check=True)
            created = self.directory / "created"
            # The container uses the network and the volume, as a container of the recovery drill.
            process = runner(
                f"lanes-test-container=docker network create {label} {own} >/dev/null; "
                f"docker volume create {label} {own} >/dev/null; "
                f"docker create --name {own} {label} --network {own} --volume {own}:/data {IMAGE} >/dev/null; "
                f"touch {created}; {self.sleep}",
                f"lanes-test-container-fails={wait_for(created)}; exit 1")
            output, _ = process.communicate(timeout=120)
            self.assertEqual(process.returncode, 1, output)
            remaining = containers()
            self.assertNotIn(own, remaining, output)
            self.assertNotIn(own, docker_names(["network", "ls"]), output)
            self.assertNotIn(own, docker_names(["volume", "ls"]), output)
            self.assertIn(unlabelled, remaining, output)
            self.assertIn(other_run, remaining, output)
            self.assertEqual(pids_of(self.sleep), [], output)
        finally:
            subprocess.run(["docker", "rm", "-fv", own, unlabelled, other_run], capture_output=True)
            subprocess.run(["docker", "network", "rm", own], capture_output=True)
            subprocess.run(["docker", "volume", "rm", "-f", own], capture_output=True)

    def test_an_interruption_stops_a_lane_of_only_sleep(self):
        process = runner(f"lanes-test-sleep={self.sleep}", start_new_session=True)
        self.wait_for_sleep(process)
        output = self.interrupt(process)
        for pid in self.watched:
            self.assert_gone(pid, output)

    def test_a_failed_lane_stops_a_lane_of_only_sleep(self):
        # The second lane fails only after this test saw the sleep, so the order does not depend on the machine.
        seen = self.directory / "seen"
        process = runner(f"lanes-test-sleep={self.sleep}", f"lanes-test-sleep-fails={wait_for(seen)}; exit 1")
        self.wait_for_sleep(process)
        seen.touch()
        output, _ = process.communicate(timeout=120)
        self.assertEqual(process.returncode, 1, output)
        for pid in self.watched:
            self.assert_gone(pid, output)

    def test_the_stop_reaches_a_child_in_a_new_session_of_a_running_lane(self):
        # The child has no environment, as Google Chrome, whose environment ps does not show.
        child_pid = self.directory / "child-pid"
        spawn = ("import subprocess, sys, time; child = subprocess.Popen([sys.executable, '-c', "
                 "'import time; time.sleep(300)'], start_new_session=True, env={}); "
                 f"open('{child_pid}', 'w').write(str(child.pid)); time.sleep(300)")
        process = runner(f"lanes-test-new-session={sys.executable} -c \"{spawn}\"",
                         f"lanes-test-new-session-fails={wait_for(child_pid)}; exit 1")
        output, _ = process.communicate(timeout=120)
        pid = int(child_pid.read_text())
        self.watched.append(pid)
        self.assertEqual(process.returncode, 1, output)
        self.assert_gone(pid, output)

    def test_an_interruption_during_the_stop_does_not_end_the_stop(self):
        lane_pid = self.directory / "lane-pid"
        # The trap keeps the lane for 2 s after SIGTERM, so the runner scans the processes during that time.
        process = runner(f"lanes-test-slow=trap 'sleep 2; exit 143' TERM; echo $$ > {lane_pid}; {self.sleep} & wait",
                         start_new_session=True)
        self.wait_for_sleep(process)
        while not lane_pid.exists() and process.poll() is None:
            time.sleep(0.1)
        self.watched.append(int(lane_pid.read_text()))
        # Ctrl-C in a terminal sends SIGINT to each process of the foreground process group.
        end = time.monotonic() + 3
        while time.monotonic() < end and process.poll() is None and send(os.killpg, process.pid, signal.SIGINT):
            time.sleep(0.01)
        output, _ = process.communicate(timeout=120)
        self.assertEqual(process.returncode, 130, output)
        self.assertIn("check-lanes: interrupted. The lanes are stopped.", output)
        self.assertNotIn("Traceback", output)
        for pid in self.watched:
            self.assert_gone(pid, output)


class BrowserStartTests(unittest.TestCase):
    def test_two_starts_of_chrome_have_the_gap(self):
        # The gap of scripts/check-lanes.py BROWSER_START_GAP_SECONDS.
        gap = float(re.search(r"^BROWSER_START_GAP_SECONDS = (\d+)$", Path(RUNNER).read_text(), re.MULTILINE).group(1))
        # Its own record, so that the test does not change the gap of the browser lanes of a run.
        record = Path(tempfile.mkdtemp(prefix="storyos-browser-start-")) / "browser-start"
        starts = []
        for _ in range(2):
            subprocess.run([sys.executable, RUNNER, "--browser-start"], cwd=ROOT, check=True, timeout=60,
                           env={**os.environ, "STORYOS_BROWSER_START_FILE": str(record)})
            starts.append(float(record.read_text()))
        self.assertGreaterEqual(starts[1] - starts[0], gap)


def runner_module():
    """Load the runner as a module, for the tests of its functions."""
    spec = importlib.util.spec_from_file_location("check_lanes", RUNNER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def run_lanes(module, lanes, root=ROOT, final_checks=()):
    """Run the lanes in this process. Return the exit code, the output, and the time of the run."""
    handlers = {number: signal.getsignal(number) for number in module.STOP_SIGNALS}
    output, began = io.StringIO(), time.monotonic()
    try:
        with contextlib.redirect_stdout(output):
            code = module.run(root, lanes, list(final_checks))
    finally:
        for number, handler in handlers.items():
            signal.signal(number, handler)
    return code, output.getvalue(), time.monotonic() - began


class FunctionTests(unittest.TestCase):
    def test_a_screenshot_directory_is_not_a_test_file(self):
        web = Path(tempfile.mkdtemp(prefix="storyos-test-files-"))
        (web / "test/journeys/__screenshots__/a.integration.test.ts").mkdir(parents=True)
        (web / "test/journeys/a.integration.test.ts").write_text("")
        self.assertEqual(runner_module().test_files(web, "test/journeys"), ["test/journeys/a.integration.test.ts"])

    def test_each_browser_source_file_is_in_one_lane_also_a_new_file(self):
        module = runner_module()
        module.BROWSER_SOURCE_SHARDS = 3
        separate = "journal-working-set.integration.test.ts"
        with tempfile.TemporaryDirectory(prefix="lanes-test-") as directory:
            files = Path(directory) / "apps/web/test/browser-source"
            files.mkdir(parents=True)

            def lanes(selected=None):
                return {lane.name: [Path(argument).name for argument in lane.command if argument.endswith(".test.ts")]
                        for lane in module.browser_source_lanes(Path(directory), selected)}

            for name in ("a", "b"):
                (files / f"{name}.test.ts").touch()
            with self.assertRaisesRegex(ValueError, "a separate file does not exist"):
                lanes()
            (files / separate).touch()
            # Fewer files than shards: no lane has no file.
            self.assertEqual(lanes(), {"browser-journal-working-set": [separate], "browser-source-1": ["a.test.ts"],
                                       "browser-source-2": ["b.test.ts"]})
            for name in ("c", "d"):
                (files / f"{name}.test.ts").touch()
            self.assertEqual(lanes(), {"browser-journal-working-set": [separate],
                                       "browser-source-1": ["a.test.ts", "d.test.ts"],
                                       "browser-source-2": ["b.test.ts"], "browser-source-3": ["c.test.ts"]})
            (files / "bb.test.ts").touch()
            self.assertEqual(lanes(), {"browser-journal-working-set": [separate],
                                       "browser-source-1": ["a.test.ts", "c.test.ts"],
                                       "browser-source-2": ["b.test.ts", "d.test.ts"],
                                       "browser-source-3": ["bb.test.ts"]})
            # The files of a changed area go into one shard for each browser that can run.
            selected = [f"test/browser-source/{name}.test.ts" for name in ("d", "a", "b")]
            self.assertEqual(lanes(selected), {"browser-source-1": ["a.test.ts", "d.test.ts"],
                                               "browser-source-2": ["b.test.ts"]})

    def test_the_project_scope_lanes_wait_for_the_build_lane(self):
        # The PostgreSQL shards come from the build lane. When the release package is up to date, a project-scope
        # lane that waits only for the package lane takes a lane before them.
        lanes = runner_module().project_scope_lanes(ROOT)
        self.assertTrue(lanes)
        for lane in lanes:
            self.assertEqual(sorted(lane.after), ["build", "package"], lane.name)

    def test_at_most_two_browser_lanes_run_at_the_same_time(self):
        module = runner_module()
        lanes = [module.Lane(f"lanes-test-browser-{index}", ["sleep", "2"], browser=True)
                 for index in range(3)]
        lanes.append(module.Lane("lanes-test-no-browser", ["sleep", "2"]))
        handlers = {number: signal.getsignal(number) for number in module.STOP_SIGNALS}
        try:
            self.assertEqual(module.run(ROOT, lanes, []), 0)
        finally:
            for number, handler in handlers.items():
                signal.signal(number, handler)
        browsers = lanes[:3]
        for lane in browsers:
            running = [other for other in browsers
                       if other.started <= lane.started < other.started + other.duration]
            self.assertLessEqual(len(running), 2, lane.name)
        # The lane without a browser starts while the third browser lane waits.
        self.assertLess(lanes[3].started, lanes[2].started)

    def test_the_stop_blocks_its_signals_while_it_changes_their_handlers(self):
        module, blocked, change = runner_module(), [], signal.signal
        module.remove_run_resources = lambda _token: True

        def mask():
            return signal.pthread_sigmask(signal.SIG_BLOCK, []) & set(module.STOP_SIGNALS)

        def observed(number, handler):
            blocked.append(mask())
            return change(number, handler)

        handlers = {number: signal.getsignal(number) for number in module.STOP_SIGNALS}
        try:
            with unittest.mock.patch.object(signal, "signal", observed):
                self.assertTrue(module.stop([], "token"))
        finally:
            for number, handler in handlers.items():
                signal.signal(number, handler)
        self.assertEqual(blocked, [set(module.STOP_SIGNALS)] * len(module.STOP_SIGNALS))
        # The commands that the stop starts get the mask of the runner, so no signal stays blocked.
        self.assertEqual(mask(), set())

    def test_a_lane_that_does_not_end_in_the_time_limit_fails_the_run(self):
        # The lane and its child in a new session do not obey SIGTERM, as the Vitest run of issue 1728. Each writes
        # its ID after it ignores SIGTERM. Without a time limit, the lane passes after 20 s.
        module, directory = runner_module(), Path(tempfile.mkdtemp(prefix="storyos-lane-limit-"))
        module.LANE_TIME_LIMIT_SECONDS, module.STOP_SECONDS = 15, 2
        ready = ("import os, signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); "
                 "open({!r}, 'w').write(str(os.getpid())); ")
        child = [sys.executable, "-c", ready.format(str(directory / "child")) + "time.sleep(20)"]
        lane = module.Lane("lanes-test-no-end", [sys.executable, "-c", (
            ready.format(str(directory / "lane"))
            + f"import subprocess; subprocess.Popen({child!r}, start_new_session=True); time.sleep(20)")])
        try:
            code, text, elapsed = run_lanes(module, [lane])
            watched = [int((directory / name).read_text()) for name in ("lane", "child")
                       if (directory / name).exists()]
            # The system reaps a killed child of another parent a short time after its end.
            deadline = time.monotonic() + 5
            while any(alive(pid) for pid in watched) and time.monotonic() < deadline:
                time.sleep(0.1)
            remaining = [pid for pid in watched if alive(pid)]
        finally:
            for name in ("lane", "child"):
                if (directory / name).exists() and alive(int((directory / name).read_text())):
                    send(os.kill, int((directory / name).read_text()), signal.SIGKILL)
        self.assertEqual(code, 1, text)
        self.assertRegex(text, r"Lane lanes-test-no-end: FAIL after \d+ s \(the lane ran longer than the time limit "
                               r"of 15 s\)")
        # The limit, then SIGTERM and SIGKILL of the lane, then SIGTERM and SIGKILL of the child, then Docker.
        self.assertLess(elapsed, 15 + 2 * (module.STOP_SECONDS + module.KILL_SECONDS) + 15, text)
        self.assertEqual(len(watched), 2, f"the lane or its child did not start before the stop\n{text}")
        self.assertEqual(remaining, [], text)

    def test_a_stop_whose_scan_of_the_processes_fails_still_ends_the_lanes(self):
        # A ps command that does not end, and a ps line that does not parse.
        for error in (subprocess.TimeoutExpired(["ps"], 60), ValueError("not enough values to unpack")):
            with self.subTest(error=type(error).__name__):
                module, removals = runner_module(), []

                def process_table(error=error):
                    raise error

                module.process_table, module.remove_run_resources = process_table, removals.append
                # The lane does not obey SIGTERM, so only the SIGKILL ends it. It writes a line after it ignores it.
                lane = module.Lane("lanes-test-scan-fails", [])
                lane.process = subprocess.Popen([sys.executable, "-c", (
                    "import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); print('ready', flush=True); "
                    "time.sleep(287)")], start_new_session=True, stdout=subprocess.PIPE, text=True)
                self.assertEqual(lane.process.stdout.readline(), "ready\n")
                handlers = {number: signal.getsignal(number) for number in module.STOP_SIGNALS}
                try:
                    with contextlib.redirect_stdout(io.StringIO()):
                        self.assertFalse(module.stop([lane], "token"))
                    self.assertEqual(lane.process.wait(timeout=30), -signal.SIGKILL)
                    self.assertEqual(removals, ["token"])
                finally:
                    for number, handler in handlers.items():
                        signal.signal(number, handler)
                    if lane.process.poll() is None:
                        send(os.killpg, lane.process.pid, signal.SIGKILL)
                        lane.process.wait()
                    lane.process.stdout.close()

    def test_a_command_of_the_runner_that_does_not_end_fails_in_its_time_limit(self):
        module = runner_module()
        module.TOOL_SECONDS = 1
        began = time.monotonic()
        with self.assertRaises(subprocess.TimeoutExpired):
            module.tool_output(["sleep", "30"])
        self.assertLess(time.monotonic() - began, 10)

        def tool_output(command):
            raise subprocess.TimeoutExpired(command, module.TOOL_SECONDS)

        # A Docker command that does not end makes the removal not verified, and the stop continues to its result.
        module.tool_output = tool_output
        self.assertFalse(module.remove_run_resources("token"))

    def test_a_report_of_a_run_that_did_not_connect_to_its_browser_fails_the_lane(self):
        # The shape of the second report of the lane journeys-2 in a run of `make check-full` on 2026-11-20 (issue
        # 1728): Vitest did not connect to its browser session, and its report lists each file as passed with no test.
        module, root = runner_module(), Path(tempfile.mkdtemp(prefix="storyos-lane-report-"))
        web, reports = root / "apps/web", root / "target/check"
        reports.mkdir(parents=True)
        first = "test/browser-exact-dist/s2-workspace.integration.test.ts"
        files = [f"test/browser-exact-dist/journey-{index}.integration.test.ts" for index in range(15)]

        def report(suites):
            return json.dumps({"numTotalTests": sum(tests for _, tests in suites), "success": True,
                               "testResults": [{"name": str(web / file), "status": "passed",
                                                "assertionResults": [{"status": "passed"}] * tests}
                                               for file, tests in suites]})

        cases = (("journeys-test", lambda: module.journey_lane(root, "journeys-test", [first, *files]),
                  {"journeys-test-1.json": [(first, 1)], "journeys-test-2.json": [(file, 0) for file in files]}),
                 ("vitest-test", lambda: module.vitest_lane(root, "vitest-test", "browser-exact-dist", files),
                  {"vitest-test.json": [(file, 0) for file in files]}))
        for name, lane, outputs in cases:
            made = lane()
            for output, suites in outputs.items():
                (reports / output).write_text(report(suites))
            with self.assertRaisesRegex(ValueError, "has no passing test", msg=name):
                made.passed("")
            # The same report with one passing test in each file passes, so the check refuses only the missing tests.
            for output, suites in outputs.items():
                (reports / output).write_text(report([(file, 1) for file, _ in suites]))
            self.assertEqual(made.passed(""), [], name)

    def test_a_failed_container_removal_does_not_stop_the_removal_of_networks_and_volumes(self):
        module, removed = runner_module(), []

        def tool_output(command):
            if command[:2] == ["docker", "rm"]:
                raise subprocess.CalledProcessError(1, command)
            if "ls" in command or "ps" in command:
                return f"{command[1]}-of-the-run\n"
            removed.append(command[1])
            return ""

        module.tool_output = tool_output
        self.assertFalse(module.remove_run_resources("token"))
        self.assertEqual(removed, ["network", "volume"])


# A browser-vitest.sh that runs no browser. It writes a report in which a file of failures.json fails as many times as
# the file has there, and it records each run.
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
    def run_files(self, failures, log="", report=True):
        """Run the files a and b in one lane beside a lane that takes 1 s. Return the code, the runs, the evidence
        fields, and the output."""
        module, root = runner_module(), Path(tempfile.mkdtemp(prefix="storyos-second-run-")).resolve()
        (root / "scripts").mkdir()
        (root / "scripts/fake.py").write_text(FAKE_BROWSER_VITEST)
        (root / "scripts/browser-vitest.sh").write_text('exec python3 "$(dirname "$0")/fake.py" "$@"\n')
        (root / "failures.json").write_text(json.dumps({f"test/{name}.test.ts": count
                                                        for name, count in failures.items()}))
        (root / "log").write_text(log)
        if not report:
            (root / "no-report").touch()
        lanes = [module.vitest_lane(root, "browser", "browser-source", ["test/a.test.ts", "test/b.test.ts"]),
                 module.Lane("other", ["sh", "-c", f"sleep 1; echo other >> {root}/runs"])]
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
        }
        for name, (failures, *expected) in cases.items():
            with self.subTest(name):
                *actual, output = self.run_files(failures)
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
        module, root = runner_module(), Path(tempfile.mkdtemp(prefix="storyos-area-lanes-"))
        separate = root / "apps/web" / module.SEPARATE_BROWSER_SOURCE_FILES[0]
        separate.parent.mkdir(parents=True)
        separate.touch()
        browser, http, journey = (f"apps/web/test/{name}/a.test.ts"
                                  for name in ("browser-source", "node-postgresql", "browser-exact-dist"))
        cases = {
            "a Web test": ({"web": {browser}}, ["browser-source-1"]),
            "the store": ({"crates": {"storyos-adapter-postgres", "storyos-server"}}, [
                "build", "postgres-project-scope", "postgres-challenge", "postgres-plan", "documentation-tests"]),
            "a crate above the store": ({"crates": {"storyos-server"}}, ["build", "documentation-tests"]),
            "an HTTP test and a journey": ({"web": {http, journey}}, ["package", "phases", "journeys-1"]),
            "no test": ({}, []),
        }
        for name, (selected, expected) in cases.items():
            with self.subTest(name):
                area = types.SimpleNamespace(**{"crates": set(), "web": set(), "tools": set(), **selected})
                lanes = module.check_names(module.area_lanes(root, area, []))
                self.assertEqual([lane.name for lane in lanes], expected)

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
        spec = importlib.util.spec_from_file_location("check_phases", ROOT / "scripts/check-phases.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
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


# The output of Vitest 4.1.11 for a run that connected to no browser session (issue 1728).
NO_BROWSER = ('Error: Failed to connect to the browser session "b63626c2" [browser-exact-dist (chromium)] within the '
              "timeout.\n\n Test Files   (1)\n      Tests  no tests\n     Errors  1 error\n")
PASSED = " Test Files  1 passed (1)\n      Tests  1 passed (1)\n"
FAILED_TEST = " Test Files  1 failed (1)\n      Tests  1 failed (1)\n"
# A test ran, and its own text has the words and a full line of the summary of a run with no test.
CONNECT_LINE_WITH_TESTS = ('Error: Failed to connect to the browser session "b63626c2" [browser-exact-dist (chromium)] '
                           "within the timeout.\nstdout | a.integration.test.ts > the Tests panel shows no tests\n"
                           "      Tests  no tests\n"
                           " Test Files  1 failed (1)\n      Tests  1 failed | 2 passed (3)\n")


FAKE_CHECK_LANES = """\
import importlib.util, os, pathlib, sys, time
if sys.argv[1:] != ['--browser-start']:
    root = pathlib.Path(__file__).resolve().parent.parent
    spec = importlib.util.spec_from_file_location('check_lanes', RUNNER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.NO_EXIT_SECONDS, module.STOP_SECONDS = 1, 1
    connected, scan, end, scans = module.connected_to_no_browser, module.process_table, module.end_processes, []

    def examined(output):
        result = connected(output)
        with open(root / 'examinations', 'a') as file:
            file.write(f'{result}\\n')
        if not result and (root / 'done').exists() and (root / 'again').exists() and not (root / 'again-trigger').exists():
            (root / 'again-trigger').touch()
            while not (root / 'again-done').exists():
                time.sleep(0.05)
        return result

    def ended(*arguments):
        with open(root / 'stops', 'a') as file:
            file.write(f'requested {time.time()}\\n')
        return end(*arguments)

    def scanned():
        table = scan()
        scans.append(table)
        action = root / 'action'
        if action.exists() and int(action.read_text()) == len(scans):
            (root / 'trigger').touch()
            while not (root / 'done').exists():
                time.sleep(0.05)
        return table

    module.connected_to_no_browser, module.process_table, module.end_processes = examined, scanned, ended
    code = module.main()
    if code == 2:
        with open(root / 'stops', 'a') as file:
            file.write('stopped\\n')
    sys.exit(code)
"""

FAKE_PNPM = """\
import json, os, signal, subprocess, sys, time
from pathlib import Path
root = Path(__file__).resolve().parent.parent
record = root / 'record'
runs = [line for line in record.read_text().splitlines() if line.startswith('run')]
answer = json.loads((root / 'answers.json').read_text())[len(runs)]
with open(record, 'a') as file:
    file.write('run ' + ' '.join(sys.argv[1:]) + '\\n')
code = answer[1]
no_end = isinstance(code, str) and code.startswith('no end')


def stored(text):
    outputs = (root / 'target/check').glob('browser-vitest.*/output')
    while not any(text in output.read_text(errors='replace') for output in outputs):
        time.sleep(0.05)
        outputs = (root / 'target/check').glob('browser-vitest.*/output')


if no_end:
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    child = [sys.executable, '-c', 'import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); '
             'time.sleep(60)', str(root)]
    if code == 'no end, child moved':
        middle = subprocess.Popen([sys.executable, '-c', 'import subprocess, sys, time; print(subprocess.Popen('
                                   'sys.argv[1:], start_new_session=True, stdout=subprocess.DEVNULL).pid, '
                                   'flush=True); time.sleep(60)', *child], stdout=subprocess.PIPE, text=True)
        pid = int(middle.stdout.readline())
    else:
        pid = subprocess.Popen(child, start_new_session=True, stdout=subprocess.DEVNULL).pid
    with open(root / 'children', 'a') as file:
        file.write(f'{pid}\\n')
    if len(answer) >= 4:
        (root / 'action').write_text(str(answer[2]))
    if len(answer) == 5:
        (root / 'again').touch()
sys.stdout.write(answer[0])
sys.stdout.flush()
if no_end:
    stored(answer[0])
    if len(answer) >= 4:
        while not (root / 'trigger').exists():
            time.sleep(0.05)
        if answer[3] == 'move the child':
            middle.kill()
            middle.wait()
        else:
            sys.stdout.write(answer[3])
            sys.stdout.flush()
            stored(answer[3])
        (root / 'done').touch()
    if len(answer) == 5:
        while not (root / 'again-trigger').exists():
            time.sleep(0.05)
        sys.stdout.write(answer[4])
        sys.stdout.flush()
        stored(answer[4])
        (root / 'again-done').write_text(str(time.time()))
    (root / 'written').touch()
    if code == 'no end, output closed':
        os.close(1)
        os.close(2)
    while code == 'no end, diagnostics':
        print('a diagnostic line of Vitest after its summary', flush=True)
        time.sleep(0.2)
if code is None or no_end:
    time.sleep(60)
if code == 'no exit code':
    os.kill(os.getppid(), signal.SIGKILL)
    sys.exit(1)
sys.exit(code)
"""


def fake_browser_vitest_root(answers, failed_gaps=(), failed_tee=False):
    """A root with scripts/browser-vitest.sh, a fake start gap, and a fake `pnpm` that plays one answer for each run.

    `pnpm exec` takes node_modules/.bin before the PATH, so the fake is `pnpm`. Each wait and run goes to <root>/record.
    The answer code "no exit code" kills the shell around the fake, so the script does not get the exit code.
    With the answer code "no end", the fake and its child in a new session ignore SIGTERM and do not exit, as the
    Vitest run of issue 1741 and its Google Chrome. The ID of the child goes to <root>/children, before the output.
    "no end, output closed" also closes the output of the fake, and "no end, diagnostics" writes a line each 0.2 s
    after its text. With "no end, child moved", a parent is between the
    child and the fake. The answer [text, code, scan, action] does the action at that scan of the processes of the
    watch of the run: it writes the text `action`, or with "move the child", it ends the parent of the child. The answer
    [text, code, scan, action, again] also writes the text `again` when the next examination after the action is false.
    The waits with a number in failed_gaps fail. With failed_tee, a fake `tee` writes its input to its file and fails.
    Each other command of scripts/check-lanes.py goes to the runner, with a wait of 1 s for a run that does not exit.
    Each examination of an output goes to <root>/examinations. Each request for a stop goes to <root>/stops before its
    signals, and each stop that ended the processes of the run goes there after them.
    """
    root = Path(tempfile.mkdtemp(prefix="storyos-browser-vitest-"))
    for directory in ("scripts", "bin", "target/check"):
        (root / directory).mkdir(parents=True)
    shutil.copy(ROOT / "scripts/browser-vitest.sh", root / "scripts")
    (root / "answers.json").write_text(json.dumps(answers))
    (root / "scripts/check-lanes.py").write_text(
        FAKE_CHECK_LANES.replace("RUNNER", repr(RUNNER)) +
        "from pathlib import Path\n"
        "path = Path(__file__).resolve().parent.parent / 'record'\n"
        "number = (path.read_text().splitlines() if path.exists() else []).count('gap') + 1\n"
        f"failed = number in {sorted(failed_gaps)!r}\n"
        "with open(path, 'a') as record:\n"
        "    record.write('gap failed\\n' if failed else 'gap\\n')\n"
        "sys.exit(1 if failed else 0)\n")
    if failed_tee:
        tee = root / "bin/tee"
        tee.write_text(f"#!{sys.executable}\nimport sys\nopen(sys.argv[1], 'w').write(sys.stdin.read())\nsys.exit(1)\n")
        tee.chmod(0o755)
    pnpm = root / "bin/pnpm"
    pnpm.write_text(f"#!{sys.executable}\n" + FAKE_PNPM)
    pnpm.chmod(0o755)
    command = ["sh", str(root / "scripts/browser-vitest.sh"), "--project", "browser-exact-dist", "a.integration.test.ts"]
    env = {"PATH": f"{root / 'bin'}{os.pathsep}{os.environ['PATH']}"}
    return root, command, env


def processes_of(root):
    """Return the IDs of the processes whose command line names the root, as each process of a fake run does."""
    lines = subprocess.run(["ps", "-A", "-ww", "-o", "pid=,command="], capture_output=True, text=True,
                           check=True).stdout.splitlines()
    return [int(parts[0]) for parts in (line.split(None, 1) for line in lines)
            if len(parts) == 2 and str(root) in parts[1]]


def kill_fake_processes(roots):
    """Kill each process of the fake runs that still runs, after a failed assertion."""
    for root in roots:
        for pid in processes_of(root):
            send(os.kill, pid, signal.SIGKILL)


def wait_for_two_examinations(root, process):
    """Wait until the watch of the run examined its output two times after the fake wrote its last text.

    The watch stops a run only after an examination with that result, so each stop for the text started before the
    second examination. The wait also ends when the script ends.
    """
    def count():
        return len((root / "examinations").read_text().splitlines()) if (root / "examinations").exists() else 0

    deadline, after = time.monotonic() + 60, None
    while time.monotonic() < deadline and process.poll() is None:
        if after is None and (root / "written").exists():
            after = count() + 2
        if after is not None and count() >= after:
            return
        time.sleep(0.05)
    if process.poll() is None:
        raise AssertionError("the watch of the run did not examine the last output of the fake two times")


class BrowserVitestTests(unittest.TestCase):
    def browser_vitest(self, answers, before=None, **options):
        """Run scripts/browser-vitest.sh with fake `pnpm exec vitest` answers. Return the code, output, and record."""
        root, command, env = fake_browser_vitest_root(answers, **options)
        if before:
            before(root)
        result = subprocess.run(command, capture_output=True, text=True, timeout=60, env={**os.environ, **env})
        run = f"run --dir {root}/apps/web exec vitest run --project browser-exact-dist a.integration.test.ts"
        lines = (root / "record").read_text().splitlines() if (root / "record").exists() else []
        record = ["run" if line == run else line for line in lines]
        # The temporary output of the script is under target/check, and the script removes it.
        self.assertEqual(list((root / "target/check").iterdir()), [])
        return result.returncode, result.stdout, record

    def test_only_a_run_that_connected_to_no_browser_runs_one_more_time(self):
        line = runner_module().SECOND_RUN_LINE
        one, two = ["gap", "run"], ["gap", "run", "gap", "run"]
        cases = {
            "no browser, then a pass": ([[NO_BROWSER, 1], [PASSED, 0]], (0, two, 1)),
            # The event line is a full line also after an output with no final newline.
            "no browser with no final newline, then a pass": ([[NO_BROWSER.rstrip("\n"), 1], [PASSED, 0]], (0, two, 1)),
            "no browser two times": ([[NO_BROWSER, 1], [NO_BROWSER, 1], [PASSED, 0]], (1, two, 1)),
            "a failed test": ([[FAILED_TEST, 1], [PASSED, 0]], (1, one, 0)),
            "a pass": ([[PASSED, 0], [PASSED, 0]], (0, one, 0)),
            "the connect line with tests that ran": ([[CONNECT_LINE_WITH_TESTS, 1], [PASSED, 0]], (1, one, 0)),
        }
        for name, (answers, expected) in cases.items():
            with self.subTest(name):
                code, output, record = self.browser_vitest(answers)
                # repr, so that a failure does not write the event line as a full line in the lane log.
                self.assertEqual((code, record, output.splitlines().count(line)), expected, repr(output))
                # The caller gets the output of each run, and a newline before the event line when necessary.
                first, *rest = [text for text, _ in answers[:len(expected[1]) // 2]]
                joined = first + ("\n" if rest and not first.endswith("\n") else "") + "".join(rest)
                self.assertEqual(repr(output.replace(f"{line}\n", "")), repr(joined))

    def test_a_run_that_connected_to_no_browser_and_does_not_exit_is_stopped(self):
        line = runner_module().SECOND_RUN_LINE
        two = ["gap", "run", "gap", "run"]
        # The expected code, record, count of the event line, count of the children, and count of the stops.
        cases = {
            "then a pass": ([[NO_BROWSER, "no end"], [PASSED, 0]], (0, two, 1, 1, 1)),
            # The shell around the fake keeps the output open, so the run stays a run in progress.
            "with its output closed, then a pass": ([[NO_BROWSER, "no end, output closed"], [PASSED, 0]],
                                                    (0, two, 1, 1, 1)),
            # The wait does not start again for each line after the summary.
            "with diagnostic output after its summary, then a pass": (
                [[NO_BROWSER, "no end, diagnostics"], [PASSED, 0]], (0, two, 1, 1, 1)),
            "with a child that gets another parent while the stop waits, then a pass": (
                [[NO_BROWSER, "no end, child moved", 1, "move the child"], [PASSED, 0]], (0, two, 1, 1, 1)),
            "two times": ([[NO_BROWSER, "no end"], [NO_BROWSER, "no end"], [PASSED, 0]], (1, two, 1, 2, 2)),
        }
        for name, (answers, expected) in cases.items():
            with self.subTest(name):
                roots = []
                try:
                    code, output, record = self.browser_vitest(answers, before=roots.append)
                    # The system reaps a killed child of another parent a short time after its end.
                    deadline = time.monotonic() + 5
                    while processes_of(roots[0]) and time.monotonic() < deadline:
                        time.sleep(0.1)
                    children, stops = ((roots[0] / name).read_text().splitlines() for name in ("children", "stops"))
                    self.assertEqual((code, record, output.splitlines().count(line), len(children),
                                      stops.count("stopped")),
                                     expected, repr(output))
                    self.assertEqual(processes_of(roots[0]), [], repr(output))
                finally:
                    kill_fake_processes(roots)

    def test_a_new_summary_after_a_prevented_stop_waits_the_full_time(self):
        # A failed summary prevents the stop at its last scan. Then a new connect failure comes at once.
        again = NO_BROWSER.replace("b63626c2", "c74737d3")
        roots = []
        try:
            code, output, record = self.browser_vitest([[NO_BROWSER, "no end", 2, FAILED_TEST, again], [PASSED, 0]],
                                                       before=roots.append)
            requests = [float(line.split()[1]) for line in (roots[0] / "stops").read_text().splitlines()
                        if line.startswith("requested")]
            self.assertEqual((code, record, len(requests)), (0, ["gap", "run", "gap", "run"], 1), repr(output))
            self.assertGreaterEqual(requests[0] - float((roots[0] / "again-done").read_text()), 1, repr(output))
        finally:
            kill_fake_processes(roots)

    def test_a_failed_test_that_does_not_exit_is_not_stopped(self):
        cases = {
            "a failed test": [FAILED_TEST, "no end"],
            "the connect line, then a failed test while the stop waits": [NO_BROWSER, "no end", 1, FAILED_TEST],
            "the connect line, then a failed test during the last scan of the stop": [NO_BROWSER, "no end", 2,
                                                                                      FAILED_TEST],
        }
        for name, answer in cases.items():
            with self.subTest(name):
                root, command, env = fake_browser_vitest_root([answer, [PASSED, 0]])
                process = subprocess.Popen(command, stdout=subprocess.PIPE, text=True, env={**os.environ, **env},
                                           start_new_session=True)
                try:
                    wait_for_two_examinations(root, process)
                    self.assertIsNone(process.poll())
                finally:
                    send(os.killpg, process.pid, signal.SIGKILL)
                    kill_fake_processes([root])
                    process.wait()
                output = process.stdout.read()
                process.stdout.close()
                record = [line.split()[0] for line in (root / "record").read_text().splitlines()]
                self.assertEqual((record, output.splitlines().count(runner_module().SECOND_RUN_LINE),
                                  (root / "stops").exists()), (["gap", "run"], 0, False), repr(output))

    def test_a_run_whose_start_or_output_fails_fails_with_no_second_run(self):
        line = runner_module().SECOND_RUN_LINE
        cases = {
            # The event line comes only for a second run that starts.
            "the second wait for the start gap fails": (
                {"answers": [[NO_BROWSER, 1], [PASSED, 0]], "failed_gaps": {2}}, ["gap", "run", "gap failed"]),
            # The output file can have both lines of a run with no browser, and still no second run starts.
            "the output is not kept": ({"answers": [[NO_BROWSER, 1], [PASSED, 0]], "failed_tee": True}, ["gap", "run"]),
            "the exit code is not known": ({"answers": [[NO_BROWSER, "no exit code"], [PASSED, 0]]}, ["gap", "run"]),
            "no temporary directory": (
                {"answers": [[PASSED, 0]], "before": lambda root: (root / "target/check").chmod(0o555)}, []),
        }
        for name, (options, record) in cases.items():
            with self.subTest(name):
                code, output, actual = self.browser_vitest(**options)
                self.assertEqual((code, actual, output.splitlines().count(line)), (1, record, 0), repr(output))

    def test_a_stopped_run_removes_its_temporary_output(self):
        root, command, env = fake_browser_vitest_root([["started\n", None]])
        process = subprocess.Popen(command, stdout=subprocess.PIPE, text=True, env={**os.environ, **env},
                                   start_new_session=True)
        try:
            self.assertEqual(process.stdout.readline(), "started\n")
            self.assertEqual(len(list((root / "target/check").iterdir())), 1)
            # The lane runner sends SIGTERM to the process group of a lane.
            os.killpg(process.pid, signal.SIGTERM)
            self.assertEqual(process.wait(timeout=30), 143)
        finally:
            if process.poll() is None:
                send(os.killpg, process.pid, signal.SIGKILL)
        self.assertEqual(list((root / "target/check").iterdir()), [])

    def test_the_runner_counts_the_second_runs_of_the_script_in_the_lanes_of_its_run(self):
        module = runner_module()
        def failed_final_check():
            raise ValueError("a final check failed")

        for code, answers, final_checks in ((0, [[NO_BROWSER, 1], [PASSED, 0]], ()),
                                            (1, [[NO_BROWSER, 1], [NO_BROWSER, 1]], ()),
                                            (1, [[NO_BROWSER, 1], [PASSED, 0]], (failed_final_check,))):
            with self.subTest(code=code, final_checks=len(final_checks)):
                root, command, env = fake_browser_vitest_root(answers)
                # target/check keeps the logs of the lanes of earlier runs.
                (root / "target/check/lanes-test-old.log").write_text(f"{module.SECOND_RUN_LINE}\n")
                lanes = [module.Lane("lanes-test-second-run", command, env=env),
                         module.Lane("lanes-test-one-run", ["true"])]
                result, text, _ = run_lanes(module, lanes, root, final_checks)
                self.assertEqual((result, text.splitlines()[-1]),
                                 (code, "check-lanes: second runs of a browser Vitest run: 1 (lanes-test-second-run 1)"),
                                 repr(text))

    def test_a_browser_source_lane_runs_through_the_script_with_one_start_gap_for_each_start(self):
        module, claims = runner_module(), []
        module.claim_browser_start = lambda *arguments, **options: claims.append(arguments) or True
        file = "test/browser-source/a.integration.test.ts"
        two = ["gap", "run", "gap", "run"]
        for answers, record, counts in (([[PASSED, 0]], ["gap", "run"], []),
                                        ([[NO_BROWSER, 1], [PASSED, 0]], two,
                                         ["check-lanes: second runs of a browser Vitest run: 1 (browser-source 1)"])):
            with self.subTest(runs=len(record) // 2):
                root, _, env = fake_browser_vitest_root(answers)
                report = root / "target/check/browser-source.json"
                # The fake writes no report, so the start of the lane does not remove this one.
                lane = module.vitest_lane(root, "browser-source", "browser-source", [file])
                report.write_text(json.dumps({"testResults": [{"name": str(root / "apps/web" / file),
                                                               "assertionResults": [{"status": "passed"}]}]}))
                lane.env, lane.reports = env, list
                code, text, _ = run_lanes(module, [lane], root)
                run = (f"run --dir {root}/apps/web exec vitest run --project browser-source {file} "
                       "--passWithNoTests=false --allowOnly=false --reporter=default --reporter=json "
                       "--reporter=./test/support/running-reporter.ts "
                       f"--outputFile={report}")
                lines = (root / "record").read_text().splitlines() if (root / "record").exists() else []
                actual = ["run" if line == run else line for line in lines]
                self.assertEqual((code, actual, claims, [line for line in text.splitlines()
                                                         if line.startswith("check-lanes: second runs")]),
                                 (0, record, [], counts), repr(text))


if __name__ == "__main__":
    unittest.main()
