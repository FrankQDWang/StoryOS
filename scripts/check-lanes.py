#!/usr/bin/env python3
"""Run the lanes of a check tier at the same time (ADR 0070). Each lane writes target/check/<lane>.log.

`--whole` runs each test: `make check-full`. `--changed BASE [TEST_FILE...]` runs the tests of the changed area, which
scripts/check_area.py gives, and the named Web test files: `make check`. When that module cannot place a changed file,
all lanes run. `--lane NAME[:AFTER,...]=COMMAND` adds a lane; it runs with `sh -ec` in the repository root. A lane with
AFTER names starts when those lanes ended.
A failure ends only the lane that failed and the lanes that wait for it. When the other lanes ended, each test file that
failed runs one more time, alone. A lane that does not end in LANE_TIME_LIMIT_SECONDS is stopped. The last output is one
list of the failures and of what did not run, and the runner exits with 1 when the list has an item. The runner writes
the area and the files of a second run to target/check/evidence, and scripts/check-evidence.sh puts them in the Check
Evidence Line.
`--browser-start` waits for the start gap of Google Chrome; scripts/browser-vitest.sh runs it before each browser Vitest
run. `--watch-run SCRIPT RUN OUTPUT` stops a run of that script that connected to no browser session and does not exit,
and `--connected-to-no-browser OUTPUT` examines its output.
"""

import fcntl
import json
import os
from pathlib import Path
import re
import shlex
import signal
import socket
import subprocess
import sys
import time
import uuid

# Selected from measured runs of `make check` on an Apple M4 with 10 cores and 32 GB (issue 1711).
LANE_LIMIT = 6
# No run holds the heavy-run slot for an unlimited time (issue 1728).
LANE_TIME_LIMIT_SECONDS = 900
# A command that the runner itself starts and waits for (ps, docker, the list of a test binary) fails after this
# time, so that the examinations of the lanes and the stop cannot wait for an unlimited time.
TOOL_SECONDS = 60
POSTGRES_SHARDS = 4
# At most this count of browser lanes runs at the same time (issue 1712). In two runs of `make check-full` on
# 2026-11-20, a journey wait did not succeed in time when three or four browser lanes ran at the same time. In 3 of 6
# runs of `make check` on 2026-11-19, four browser processes did not connect within the Vitest timeout.
BROWSER_LANE_LIMIT = 2
# The files took 816 s in one lane on 2026-12-23, so they go into shards (issue 2574).
BROWSER_SOURCE_SHARDS = 3
# Google Chrome can fail to start when two instances start at the same time, so the starts of a run have
# this gap: in a test on 2026-11-19, 1 of 20 starts at the same time failed, and 0 of 40 with a gap.
BROWSER_START_GAP_SECONDS = 8
# This file has the time of the last start. A journey lane and a drill lane start Chrome after their database
# is ready, so the gap is for each start of Chrome, and not only for each start of a lane (issue 1712).
BROWSER_START_FILE = "target/check/browser-start"
# A test gives another file in this variable, so that it does not change the gap of a run.
BROWSER_START_VARIABLE = "STORYOS_BROWSER_START_FILE"
SECOND_RUN_LINE = "browser-vitest: the run connected to no browser session and ran no test, so it runs one more time"
# A Vitest run that connected to no browser session and does not exit in this time is stopped (issue 1741).
NO_EXIT_SECONDS = 30
CONNECT_FAILURE = "Error: Failed to connect to the browser session "
COLORS = re.compile("\x1b\\[[0-9;]*m")
# The count of the exact-dist journey shards. Each shard has its own database and its own packaged Servers.
JOURNEY_SHARDS = 3
# The time of the longest journey files in a run of `make check-full` on 2026-11-20 (issue 1712). The other files
# take approximately this time each. The runner puts each file into the shard with the shortest sum of times.
LONG_JOURNEY_SECONDS = {
    "test/browser-exact-dist/s2-long-session.integration.test.ts": 99,
    "test/browser-exact-dist/production-host.integration.test.ts": 66,
    "test/browser-exact-dist/stage7-journey.integration.test.ts": 36,
    "test/browser-exact-dist/production-run-evidence.integration.test.ts": 27,
    "test/browser-exact-dist/history-requests.integration.test.ts": 31,
}
OTHER_JOURNEY_SECONDS = 3
# scripts/verify-recovery-hold.sh runs this file after its restore
# (STORYOS_PHYSICAL_DRILL in apps/web/vitest.config.ts).
PHYSICAL_DRILL_FILE = "test/browser-exact-dist/s2-physical-drill.integration.test.ts"
RECOVERY_DRILLS = ("mixed", "fixture-only")
RECOVERY_DRILL_END = "Isolated restore continued writing after Recovery Visibility Proof"
# The last line of scripts/check-phases.py when each file has a result.
PHASES_END = "check-phases: each file has a result"
PERSONAL_INSTANCE_RESTORE_END = "The restore drill of the personal instance read the same Chapter text"
# The project-scope lanes also wait for the build lane, which gives the PostgreSQL shards. Thus the shards get the
# lanes first also when the release package is up to date and its lane ends after 4 s. Without this wait, in a run
# on 2026-11-20 the drills and a journey shard started first, the first shard started after 150 s, and a journey
# poll did not succeed in time beside four browser lanes.
PROJECT_SCOPE_AFTER = ("build", "package")
# Each browser lane gets its own port for its Vite server (STORYOS_BROWSER_API_PORT in apps/web/vitest.config.ts).
BROWSER_PORTS = range(41000, 41100)
# A stopped lane removes its database container in this time.
STOP_SECONDS = 30
# Each lane gets its own token in this variable. scripts/lib/controlled-postgres.sh puts the token on each container as
# a label, so that the stop of a lane removes only the containers of that lane.
RUN_VARIABLE = "STORYOS_CHECK_RUN"
RUN_LABEL = "storyos.check-run"
# After SIGKILL, the runner waits this time for the processes to end.
KILL_SECONDS = 5
USAGE = "usage: scripts/check-lanes.py --whole | --changed BASE [TEST_FILE...] | --lane NAME[:AFTER,...]=COMMAND..."
# scripts/check-evidence.sh reads this file.
EVIDENCE_FILE = "target/check/evidence"
STORE_CRATE = "storyos-adapter-postgres"
STOP_SIGNALS = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)
LANE_ARGUMENT = re.compile(r"([a-z0-9-]+)(?::([a-z0-9,-]+))?=(.+)", re.DOTALL)


class Lane:
    """A command with its own log. `passed` reads the log of a passed lane and returns more lanes.

    `failed` reads the log of a failed lane and returns {test file: the lane that runs only this file}. An empty result
    means that the lane did not fail in a test file, so the run fails. `reports` lists the Vitest reports of the lane on
    the disk. Those of an earlier run are removed at the start of the lane, because they are no result of this run.
    """

    def __init__(self, name, command, after=(), env=None, passed=None, browser=False, failed=None,
                 reports=list):
        self.name, self.command, self.after, self.env, self.passed = name, command, tuple(after), env, passed
        self.failed, self.reports = failed, reports
        # A browser lane gets its own port. scripts/browser-vitest.sh takes the start gap for each start of Chrome.
        self.browser = browser
        self.process = self.log = self.token = None
        self.started = self.duration = None


class FinalCheck:
    """A check after the lanes. It runs only when each lane that `needs` names gave its result."""

    def __init__(self, name, check, needs=list):
        self.name, self.check, self.needs = name, check, needs


def claim_browser_start(root):
    """Wait until the last start of Chrome is BROWSER_START_GAP_SECONDS ago, then record a start."""
    path = Path(os.environ.get(BROWSER_START_VARIABLE) or root / BROWSER_START_FILE)
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "a+") as file:
        while True:
            fcntl.flock(file, fcntl.LOCK_EX)
            file.seek(0)
            text = file.read().strip()
            remaining = (float(text) if text else 0.0) + BROWSER_START_GAP_SECONDS - time.time()
            if remaining <= 0:
                file.seek(0)
                file.truncate()
                file.write(str(time.time()))
                file.flush()
                return
            fcntl.flock(file, fcntl.LOCK_UN)
            time.sleep(remaining)


def free_browser_port(taken):
    """A port of 127.0.0.1 below the ephemeral range, so that no outgoing connection takes it before Vite."""
    for port in BROWSER_PORTS:
        if port in taken:
            continue
        with socket.socket() as candidate:
            try:
                candidate.bind(("127.0.0.1", port))
            except OSError:
                continue
        return port
    raise ValueError(f"no free browser port from {BROWSER_PORTS.start} to {BROWSER_PORTS.stop - 1}")


def report_failures(web, reports, files, log):
    """The files of the Vitest reports that failed. It is empty when the failure is not one of a test file: a file has
    no result, or an error outside a test names no file. With `files` None, the files are those of the reports."""
    suites = {suite["name"]: suite for report in reports if report.exists()
              for suite in json.loads(report.read_text()).get("testResults", [])}
    if files is None:
        files = [Path(name).relative_to(web).as_posix() for name in suites]
    if set(suites) != {str(web / file) for file in files}:
        return []
    text = COLORS.sub("", log)
    failed = {file for file in files if suites[str(web / file)]["status"] != "passed"}
    named = {file for file in files if f'This error originated in "{file}" test file' in text}
    if re.search(r"^\s*Errors\s+\d+ error", text, re.MULTILINE) and not named:
        return []
    return sorted(failed | named)


def check_report(name, web, reports, files):
    suites = [suite for report in reports for suite in json.loads(report.read_text()).get("testResults", [])]
    if (sorted(suite["name"] for suite in suites) != sorted(str(web / file) for file in files)
            or any(not any(test["status"] == "passed" for test in suite["assertionResults"]) for suite in suites)):
        raise ValueError(f"{name}: a listed file did not run one time or has no passing test")
    return []


def second_runs(name, files, lane):
    """{path: lane} for the second run of each failed file. A second run has no second run of its own."""
    lanes = {}
    for index, file in enumerate(files, 1):
        lanes[file] = lane(f"{name}-again-{index}", [file])
        lanes[file].failed = None
    return lanes


def vitest_lane(root, name, project, files, after=()):
    web, report = root / "apps/web", root / "target/check" / f"{name}.json"
    browser = project != "node-contract"
    vitest = ["sh", str(root / "scripts/browser-vitest.sh")] if browser else [
        "pnpm", "--dir", str(web), "exec", "vitest", "run"]
    return Lane(name, [*vitest, "--project", project, *files,
                       "--passWithNoTests=false", "--allowOnly=false", "--reporter=default", "--reporter=json",
                       "--reporter=./test/support/running-reporter.ts",
                       f"--outputFile={report}"], after=after, browser=browser, reports=lambda: [report],
                passed=lambda _log: check_report(name, web, [report], files),
                failed=lambda log: second_runs(name, report_failures(web, [report], files, log),
                                               lambda again, file: vitest_lane(root, again, project, file)))


def phases_lane(root, name="phases", files=()):
    """The Web tests of the packaged Server with PostgreSQL. scripts/check-phases.py also runs the files that a file
    needs before it."""
    web, report = root / "apps/web", root / "target/check" / name

    def reports():
        return sorted(report.parent.glob(f"{name}.*.json"))

    def failed(log):
        # Without this line, a phase did not run each of its files.
        if PHASES_END not in log:
            return {}
        return second_runs(name, report_failures(web, reports(), None, log),
                           lambda again, file: phases_lane(root, again, file))

    return Lane(name, with_postgres(root, "python3", str(root / "scripts/check-phases.py"), *files), after=("package",),
                env={"STORYOS_PHASE_REPORT": str(report)}, failed=failed, reports=reports)


def test_files(web, directory):
    """The test files of a Vitest project, as its include `**/*.test.ts` selects them.

    A failed browser test writes a screenshot directory with the name of its file, for example
    `__screenshots__/s2-editor.integration.test.ts/`, so only files count.
    """
    return sorted(str(path.relative_to(web)) for path in (web / directory).rglob("*.test.ts") if path.is_file())


def browser_source_lanes(root, files=None):
    """The files, in the order of their names, go to the shards in turn. With `files`, only these files run, in as many
    shards as browser lanes run at the same time."""
    count = BROWSER_SOURCE_SHARDS if files is None else BROWSER_LANE_LIMIT
    files = test_files(root / "apps/web", "test/browser-source") if files is None else sorted(files)
    # With no file, Vitest runs each file of the project, so an empty shard gets no lane.
    shards = [shard for index in range(count) if (shard := files[index::count])]
    return [vitest_lane(root, f"browser-source-{index + 1}", "browser-source", shard)
            for index, shard in enumerate(shards)]


def journey_files(root):
    files = test_files(root / "apps/web", "test/browser-exact-dist")
    missing = [file for file in [PHYSICAL_DRILL_FILE, *LONG_JOURNEY_SECONDS] if file not in files]
    if missing:
        raise ValueError(f"journeys: a named file does not exist: {', '.join(missing)}")
    files.remove(PHYSICAL_DRILL_FILE)
    return files


def journey_shards(files):
    """Give each exact-dist journey file to exactly one shard. Each shard has its files in the order of their names."""
    shards, totals = [[] for _ in range(JOURNEY_SHARDS)], [0] * JOURNEY_SHARDS
    for file in sorted(files, key=lambda file: (-LONG_JOURNEY_SECONDS.get(file, OTHER_JOURNEY_SECONDS), file)):
        index = totals.index(min(totals))
        shards[index].append(file)
        totals[index] += LONG_JOURNEY_SECONDS.get(file, OTHER_JOURNEY_SECONDS)
    return [sorted(shard) for shard in shards if shard]


def journey_lane(root, name, files, after=("package",)):
    web, report = root / "apps/web", root / "target/check" / name

    def reports():
        return sorted(report.parent.glob(f"{name}-[0-9].json"))

    # scripts/verify-project-scope.sh writes the Vitest report of each of its runs to <report>-<run>.json.
    return Lane(name, [str(root / "scripts/verify-project-scope.sh"), "journeys", *files], after=after,
                env={"STORYOS_JOURNEY_REPORT": str(report)}, browser=True, reports=reports,
                passed=lambda _log: check_report(name, web, reports(), files),
                failed=lambda log: second_runs(name, report_failures(web, reports(), files, log),
                                               lambda again, file: journey_lane(root, again, file)))


def recovery_drill_lane(root, mode):
    def passed(log):
        if RECOVERY_DRILL_END not in log:
            raise ValueError(f"recovery-{mode}: the log has no line '{RECOVERY_DRILL_END}'")
        return []

    # An empty STORYOS_RECOVERY_COPY_DIR gives each drill its own Docker volumes, also when the environment of
    # the run names an operator directory, so that the two drills do not use the same files.
    return Lane(f"recovery-{mode}", [str(root / "scripts/verify-recovery-hold.sh")], after=PROJECT_SCOPE_AFTER,
                env={"STORYOS_RECOVERY_DRILL": mode, "STORYOS_RECOVERY_COPY_DIR": ""}, passed=passed,
                browser=True)


def personal_instance_restore_passed(log):
    if PERSONAL_INSTANCE_RESTORE_END not in log:
        raise ValueError(f"personal-instance-restore: the log has no line '{PERSONAL_INSTANCE_RESTORE_END}'")
    return []


def project_scope_lanes(root):
    # The lanes that take more time start first: the drills, then the journey shards.
    lanes = [recovery_drill_lane(root, mode) for mode in RECOVERY_DRILLS]
    lanes += [journey_lane(root, f"journeys-{index + 1}", files, after=PROJECT_SCOPE_AFTER)
              for index, files in enumerate(journey_shards(journey_files(root)))]
    # The activation checks run ignored tests of the library test binary of the build lane.
    lanes.append(Lane("activation", [str(root / "scripts/verify-project-scope.sh"), "activation"],
                      after=PROJECT_SCOPE_AFTER))
    lanes.append(Lane("provider-activation", [str(root / "scripts/verify-project-scope.sh"), "provider"],
                      after=PROJECT_SCOPE_AFTER))
    # The restore drill of the personal instance uses deploy/personal-instance/ with the release package.
    lanes.append(Lane("personal-instance-restore", [str(root / "scripts/verify-personal-instance-restore.sh")],
                      after=PROJECT_SCOPE_AFTER, passed=personal_instance_restore_passed))
    return lanes


def with_postgres(root, *command):
    return [str(root / "scripts/dev-postgres.sh"), "with", *command]


def cargo_failures(log):
    """The names of the failed tests of a Rust test log. It is empty when a test binary failed in another way."""
    failed, listed = [], []
    for line in COLORS.sub("", log).splitlines():
        if line == "failures:":
            listed = []
        elif name := re.fullmatch(r"    (\S+)", line):
            listed.append(name.group(1))
        elif line.startswith("test result: FAILED."):
            failed += listed
    binaries = log.count("error: test failed, to rerun pass")
    return sorted(set(failed)) if binaries <= log.count("test result: FAILED.") else []


def one_test_passed(name):
    def passed(log):
        if sum(int(count) for count in re.findall(r"^test result: ok\. (\d+) passed;", log, re.MULTILINE)) == 0:
            raise ValueError(f"{name}: the test did not run")
        return []

    return passed


def build_lane():
    """The Rust tests that need no database, of all crates also for a changed area: all 977 tests take approximately 8 s,
    and with `-p` Cargo compiles the dependencies again, because the crates of the area select other features."""
    return Lane("build", ["sh", "-ec", "cargo test --workspace --all-targets --all-features --no-fail-fast"],
                failed=lambda log: {name: Lane(f"build-again-{index}", ["sh", "-ec", (
                    f"cargo test --workspace --lib --bins --tests --all-features -- --exact {shlex.quote(name)}")],
                    passed=one_test_passed(name)) for index, name in enumerate(cargo_failures(log), 1)})


def documentation_lane():
    """The documentation tests. Their compile can take more than one minute, and no other lane waits for it."""
    return Lane("documentation-tests", ["sh", "-ec", "cargo test --workspace --doc --all-features"], after=("build",))


def postgres_lanes(root, final_checks):
    """The tests that need a database: the test binary of the store, and the ignored library tests. A plan lane builds the list of the ignored tests; then one lane for each shard runs its part."""
    shards, listed = [], []
    final_checks.append(FinalCheck("postgres-count", lambda: compare_postgres_counts(root, shards, len(listed)),
                                   needs=lambda: ["postgres-plan", *shards]))
    # The build lane makes this program, so these lanes do not need the release package.
    storage = {"STORYOS_STORAGE_BIN": str(root / "target/debug/storyos-storage")}

    def again(name, test, directory, binary):
        shards.append(name)
        command = f"cd {shlex.quote(directory)}; {shlex.quote(binary)} --ignored --nocapture --exact {shlex.quote(test)}"
        return Lane(name, with_postgres(root, "sh", "-ec", command), env=storage)

    def plan(log):
        tests = []
        for line in log.splitlines():
            if not line.startswith("{"):
                continue
            message = json.loads(line)
            target = message.get("target", {})
            if (message.get("reason") != "compiler-artifact" or target.get("kind") != ["lib"]
                    or not message["profile"]["test"] or not message.get("executable")):
                continue
            binary, directory = message["executable"], str(Path(message["manifest_path"]).parent)
            output = subprocess.run([binary, "--list", "--ignored"], cwd=directory, check=True,
                                    capture_output=True, text=True, timeout=TOOL_SECONDS).stdout
            tests.extend((directory, binary, name) for name in re.findall(r"^(\S+): test$", output, re.MULTILINE))
        names = [name for _, _, name in tests]
        if not names or len(set(names)) != len(names):
            raise ValueError("postgres: the list of the ignored tests is empty or has a name two times")
        listed.extend(names)
        print(f"postgres: {len(names)} ignored tests in {POSTGRES_SHARDS} shards", flush=True)
        lanes = []
        for index in range(POSTGRES_SHARDS):
            part = tests[index::POSTGRES_SHARDS]
            commands, binaries = [], {test: (test_directory, binary) for test_directory, binary, test in part}
            for directory, binary in dict.fromkeys((directory, binary) for directory, binary, _ in part):
                selected = [name for test_directory, test_binary, name in part
                            if (test_directory, test_binary) == (directory, binary)]
                commands.append(f"cd {shlex.quote(directory)}; {shlex.quote(binary)} --ignored --nocapture "
                                f"--exact {shlex.join(selected)}")
            name = f"postgres-{index + 1}"
            shards.append(name)
            lanes.append(Lane(name, with_postgres(root, "sh", "-ec", "; ".join(commands)), env=storage,
                              failed=lambda log, name=name, binaries=binaries: {
                                  test: again(f"{name}-again-{index}", test, *binaries[test])
                                  for index, test in enumerate(cargo_failures(log), 1)}))
        return lanes

    def store(name, binary, *tests):
        """A lane of a test binary of the store. With `tests`, only these tests run."""
        exact = ("--exact", *tests) if tests else ()
        return Lane(name, with_postgres(
            root, "cargo", "test", "--workspace", "--all-features", "--test", binary, "--", "--ignored", "--nocapture",
            *exact), after=("build",), env=storage, passed=one_test_passed(name), failed=lambda log: {} if tests else {
                test: store(f"{name}-again-{index}", binary, test) for index, test in enumerate(cargo_failures(log), 1)})

    return [store("postgres-project-scope", "project_scope"),
            Lane("postgres-plan", ["cargo", "test", "--workspace", "--all-targets", "--all-features", "--no-run",
                                   "--message-format=json"], after=("build",), passed=plan)]


def compare_postgres_counts(root, shards, listed):
    passed = sum(int(count) for shard in shards for count in re.findall(
        r"^test result: \S+ (\d+) passed;", (root / "target/check" / f"{shard}.log").read_text(), re.MULTILINE))
    if passed != listed:
        raise ValueError(f"postgres: {passed} ignored tests passed, but the test binaries list {listed}")
    print(f"postgres: {passed} of {listed} listed ignored tests passed", flush=True)


def tool_lanes(root, files):
    """A lane for each self-test of the check tools."""
    def lane(name, file, after):
        return Lane(name, [sys.executable, str(root / file)], after=after)

    lanes = []
    for file in sorted(files):
        # This script reads the release package when it starts.
        after = ("package",) if file == "scripts/verify-project-scope-tests.py" else ()
        lanes.append(lane(Path(file).stem, file, after))
        lanes[-1].failed = lambda _log, file=file: {file: lane(f"{Path(file).stem}-again", file, ())}
    return lanes


def package_lane():
    return Lane("package", ["python3", "scripts/package-release.py"])


def package_tests_lane(root, files):
    return vitest_lane(root, "package-tests", "node-contract", files, after=("package",))


def whole_lanes(root, final_checks):
    # A test runs a copy of this file without the module, so only the functions that need it import it.
    from check_area import PACKAGE_TESTS

    tools = [path.relative_to(root).as_posix() for path in (root / "scripts").glob("*-tests.py")]
    return [*tool_lanes(root, tools), package_lane(), build_lane(), *browser_source_lanes(root),
            package_tests_lane(root, PACKAGE_TESTS), phases_lane(root), *postgres_lanes(root, final_checks),
            documentation_lane(), *project_scope_lanes(root)]


def area_lanes(root, area, final_checks):
    from check_area import PACKAGE_TESTS

    web = {Path(file).relative_to("apps/web").as_posix() for file in area.web}

    def of(*directories):
        """The files of these directories. Each file gets out of `web`, so that a file with no lane is an error."""
        files = sorted(file for file in web if file.split("/")[1] in directories)
        web.difference_update(files)
        return files

    lanes = tool_lanes(root, area.tools)
    if area.crates:
        lanes.append(build_lane())
    if source := of("browser-source"):
        lanes += browser_source_lanes(root, source)
    # The steps of make check-fast run the other files of this directory.
    if package_tests := [file for file in of("node-contract") if file in PACKAGE_TESTS]:
        lanes.append(package_tests_lane(root, package_tests))
    if http := of("node-postgresql", "node-process-cut"):
        lanes.append(phases_lane(root, files=http))
    if STORE_CRATE in area.crates:
        lanes += postgres_lanes(root, final_checks)
    if area.crates:
        lanes.append(documentation_lane())
    if journeys := of("browser-exact-dist"):
        lanes += [journey_lane(root, f"journeys-{index + 1}", files)
                  for index, files in enumerate(journey_shards(journeys))]
    if web:
        raise ValueError(f"no lane runs these selected files: {', '.join(sorted(web))}")
    return [package_lane(), *lanes] if any("package" in lane.after for lane in lanes) else lanes


def write_evidence(root, text):
    (root / EVIDENCE_FILE).parent.mkdir(parents=True, exist_ok=True)
    with open(root / EVIDENCE_FILE, "a") as file:
        file.write(text)


def changed_lanes(root, base, more_tests, final_checks):
    """Print the changed area, write it for the Check Evidence Line, and return its lanes."""
    import check_area

    area = check_area.changed_area(root, base, more_tests)
    for title, files in (("crates", area.crates), ("focused Web test files", area.focused),
                         ("changed Web test files", area.changed), ("named Web test files", area.named),
                         ("tool tests", area.tools), ("files that no relation places, so each test runs", area.unplaced),
                         ("changed Web files that no test of the run reaches", area.untested)):
        if files:
            print(f"check-lanes: {len(files)} {title}: {', '.join(sorted(files))}", flush=True)
    for text, journeys in sorted(area.removed_texts.items()):
        print(f"check-lanes: no source file has the text {text!r} now. Its journeys: "
              f"{', '.join(journey + ('' if journey in area.web else ' (only in make check-full)') for journey in journeys)}",
              flush=True)
    parts = [f"{name}:{len(files)}" for name, files in (
        ("crates", area.crates), ("focused", area.focused), ("changed", area.changed), ("named", area.named),
        ("journeys", area.journeys), ("tools", area.tools), ("no-test", area.untested)) if files]
    text = "whole" if area.unplaced else ",".join(parts) or "none"
    write_evidence(root, f" area={text} base={area.base[:12]}")
    return whole_lanes(root, final_checks) if area.unplaced else area_lanes(root, area, final_checks)


def parse(root, arguments, final_checks):
    arguments = list(arguments)
    if arguments == ["--whole"]:
        return check_names(whole_lanes(root, final_checks))
    if arguments[:1] == ["--changed"] and len(arguments) >= 2:
        return check_names(changed_lanes(root, arguments[1], arguments[2:], final_checks))
    lanes = []
    while arguments:
        if len(arguments) < 2 or arguments.pop(0) != "--lane":
            raise ValueError(USAGE)
        value = arguments.pop(0)
        match = LANE_ARGUMENT.fullmatch(value)
        if not match:
            raise ValueError(f"invalid lane: {value}")
        name, after, command = match.groups()
        lanes.append(Lane(name, ["sh", "-ec", command], after=after.split(",") if after else ()))
    return check_names(lanes)


def check_names(lanes):
    names = [lane.name for lane in lanes]
    if len(set(names)) != len(names):
        raise ValueError("two lanes have the same name")
    if any(dependency not in names for lane in lanes for dependency in lane.after):
        raise ValueError("a lane waits for a lane that does not exist")
    return lanes


def start(root, lane, running):
    if lane.browser:
        port = free_browser_port({int(other.env["STORYOS_BROWSER_API_PORT"]) for other in running if other.browser})
        lane.env = {**(lane.env or {}), "STORYOS_BROWSER_API_PORT": str(port)}
    for report in lane.reports():
        report.unlink(missing_ok=True)
    lane.token = uuid.uuid4().hex
    lane.log = open(root / "target/check" / f"{lane.name}.log", "w")
    lane.started = time.monotonic()
    try:
        lane.process = subprocess.Popen(lane.command, cwd=root,
                                        env={**os.environ, **(lane.env or {}), RUN_VARIABLE: lane.token},
                                        stdin=subprocess.DEVNULL,
                                        stdout=lane.log, stderr=subprocess.STDOUT, start_new_session=True)
    except OSError:
        lane.log.close()
        raise
    print(f"Lane {lane.name}: started", flush=True)


def tool_output(command):
    """Run ps or docker in a session of its own, so that an interruption of the run does not reach it."""
    return subprocess.run(command, capture_output=True, text=True, check=True, start_new_session=True,
                          timeout=TOOL_SECONDS).stdout


def process_table():
    """Return {pid: (parent, group, state, start time)} of each process. It reads no environment."""
    table = {}
    for line in tool_output(["ps", "-A", "-o", "pid=,ppid=,pgid=,stat=,lstart="]).splitlines():
        pid, parent, group, state, started = line.split(None, 4)
        table[int(pid)] = (int(parent), int(group), state, started.strip())
    return table


def descendants(table, leaders):
    """Return {pid: start time} of each descendant of the leaders."""
    children = {}
    for pid, (parent, _, _, _) in table.items():
        children.setdefault(parent, []).append(pid)
    snapshot, waiting = {}, list(leaders)
    while waiting:
        for child in children.get(waiting.pop(), []):
            if child not in snapshot:
                snapshot[child] = table[child][3]
                waiting.append(child)
    return snapshot


def wait_until(ended, seconds):
    """Scan the processes until `ended(table)` is true. Return False when the time ends first."""
    deadline = time.monotonic() + seconds
    while True:
        if ended(process_table()):
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.2)


def signal_processes(pids, stop_signal, kill=os.kill):
    for pid in pids:
        try:
            kill(pid, stop_signal)
        # macOS refuses a signal to a group that has only a zombie leader with EPERM.
        except (ProcessLookupError, PermissionError):
            pass


# The Docker resources of a lane: the list command, the field of the name, and the remove command of each kind, in the
# order of removal. A network or a volume is removed after the containers that use it.
RUN_RESOURCES = (
    ("container", ["docker", "ps", "-a"], "ID", ["docker", "rm", "-fv"]),
    ("network", ["docker", "network", "ls"], "ID", ["docker", "network", "rm"]),
    ("volume", ["docker", "volume", "ls"], "Name", ["docker", "volume", "rm", "-f"]),
)


def run_resources(tokens, list_command, field):
    """The resources with one of the tokens. One command lists those of all lanes, also of many lanes."""
    lines = tool_output([*list_command, "--filter", f"label={RUN_LABEL}",
                         "--format", f'{{{{.{field}}}}} {{{{.Label "{RUN_LABEL}"}}}}']).splitlines()
    return [name for name, _, token in (line.partition(" ") for line in lines) if token in tokens]


def remove_run_resources(*tokens):
    """Remove each Docker resource with one of the tokens. Return False when a resource remains or is not verified."""
    remaining, verified = [], True
    # An error of one kind does not stop the removal of the other kinds.
    for kind, list_command, field, remove_command in RUN_RESOURCES:
        try:
            found = run_resources(tokens, list_command, field)
            if found:
                tool_output([*remove_command, *found])
        except (OSError, subprocess.SubprocessError) as error:
            print(f"check-lanes: the removal of the {kind}s of the run failed: {error}", flush=True)
        try:
            remaining += [f"{kind} {name}" for name in run_resources(tokens, list_command, field)]
        except (OSError, subprocess.SubprocessError) as error:
            print(f"check-lanes: the {kind}s of the run are not verified: {error}", flush=True)
            verified = False
    if remaining:
        print(f"check-lanes: these Docker resources of the run remain: {', '.join(remaining)}", flush=True)
    return verified and not remaining


def end_processes(snapshot, table=None):
    """Send SIGTERM, then SIGKILL, to each process of the snapshot that runs with its start time.

    The first signal uses the scan `table` when it is given. Return False when a process remains.
    """
    def survivors(table):
        return [pid for pid, started in snapshot.items()
                if pid in table and table[pid][3] == started and not table[pid][2].startswith("Z")]

    for stop_signal, seconds in ((signal.SIGTERM, STOP_SECONDS), (signal.SIGKILL, KILL_SECONDS)):
        remaining = survivors(process_table() if table is None else table)
        table = None
        if not remaining:
            return True
        signal_processes(remaining, stop_signal)
        if wait_until(lambda table: not survivors(table), seconds):
            return True
    return False


def connected_to_no_browser(output):
    """Return True when the output has the connect failure and its last Tests line, the summary, is `Tests  no tests`."""
    lines = COLORS.sub("", Path(output).read_text(errors="replace")).split("\n")
    tests = [line for line in lines if re.match(r"\s*Tests\s", line)]
    return (any(line.startswith(CONNECT_FAILURE) for line in lines) and bool(tests)
            and re.fullmatch(r"\s*Tests\s+no tests\s*", tests[-1]) is not None)


def watch_run(script, run, output):
    """Wait for the end of the process `run` of scripts/browser-vitest.sh, the script with the ID `script`.

    When the output stays a run that connected to no browser session for NO_EXIT_SECONDS, stop each descendant of the
    script, but not this process, that the scan at the start or at the end of that time finds. Return 0 when the run
    ended, 2 when the stop ended its processes, and 1 when they are not verified.
    """
    def ended():
        try:
            os.kill(run, 0)
            return False
        except ProcessLookupError:
            return True

    def processes(table):
        own = {os.getpid(), *descendants(table, [os.getpid()])}
        return {pid: started for pid, started in descendants(table, [script]).items() if pid not in own}

    since, snapshot = None, {}
    try:
        while not ended():
            if not connected_to_no_browser(output):
                since = None
            elif since is None:
                since, snapshot = time.monotonic(), processes(process_table())
            elif time.monotonic() - since >= NO_EXIT_SECONDS:
                table = process_table()
                snapshot.update(processes(table))
                # The output is examined again after the scan, so that a summary during the scan prevents the stop.
                if not ended() and connected_to_no_browser(output):
                    if end_processes(snapshot, table):
                        return 2
                    print("check-lanes: processes of the Vitest run remain", flush=True)
                    return 1
                since = None
            time.sleep(1)
        return 0
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"check-lanes: the Vitest run is not watched: {error}", flush=True)
        return 1


def ignore_stop_signals():
    """The stop of all lanes is the end of the run, so a later signal does not change it."""
    # A signal that comes during the change to "ignore" gives a traceback in the output of Python (issue 2537).
    signal.pthread_sigmask(signal.SIG_BLOCK, STOP_SIGNALS)
    for stop_signal in STOP_SIGNALS:
        signal.signal(stop_signal, signal.SIG_IGN)
    signal.pthread_sigmask(signal.SIG_UNBLOCK, STOP_SIGNALS)


def stop(lanes):
    """Stop each of these lanes whose leader the runner did not reap, then remove the Docker resources that they leave.

    The runner reaps a leader only at the end of the stop, so a leader keeps its ID, also as a zombie, and the
    system cannot give the ID of its process group to another process. A descendant in another process group or
    session, such as Google Chrome, is in a snapshot from before the first signal, and it gets a signal only while
    it runs with the same ID and start time. A lane that ended and passed before the stop is out of the scope of
    the stop: the runner reaped its leader. Return False when a process or a Docker resource is not verified as
    ended.
    """
    leaders = {lane.process.pid for lane in lanes if lane.process.returncode is None}
    stopped = True

    def groups_ended(table):
        return not any(group in leaders and not state.startswith("Z") for _, group, state, _ in table.values())

    try:
        try:
            snapshot = descendants(process_table(), leaders)
        finally:
            # The lanes get the signal also when the scan of the processes fails.
            signal_processes(leaders, signal.SIGTERM, os.killpg)

        if not wait_until(groups_ended, STOP_SECONDS):
            print(f"check-lanes: the lanes are killed after {STOP_SECONDS} s", flush=True)
            signal_processes(leaders, signal.SIGKILL, os.killpg)
            stopped = wait_until(groups_ended, KILL_SECONDS)
        stopped = end_processes(snapshot) and stopped
        if not stopped:
            print("check-lanes: processes of the stopped lanes remain", flush=True)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        # Without a scan, the runner cannot see when the lanes end, so it kills them at once.
        print(f"check-lanes: the processes are not verified, so the lanes are killed: {error}", flush=True)
        signal_processes(leaders, signal.SIGKILL, os.killpg)
        stopped = False
    finally:
        for lane in lanes:
            lane.process.poll()
    # A killed lane cannot remove its containers, networks, and volumes, so the runner removes them.
    return remove_run_resources(*(lane.token for lane in lanes)) and stopped


def exit_code(lane):
    """Return the exit code of the lane leader when it ended, or None. The leader stays unreaped (WNOWAIT)."""
    result = os.waitid(os.P_PID, lane.process.pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)
    if result is None:
        return None
    return result.si_status if result.si_code == os.CLD_EXITED else -result.si_status


def failed_files(lane):
    """The lanes of the second runs of a failed lane, by test file. It is empty when a second run is not permitted."""
    try:
        return lane.failed(Path(lane.log.name).read_text(errors="replace")) if lane.failed else {}
    except (ValueError, OSError, KeyError, TypeError) as error:
        print(f"check-lanes: the failed files of the lane {lane.name} are not known: {error}", flush=True)
        return {}


def failed_tests(root, lane):
    """A line for each failed test of the Vitest reports of the lane: its file and its full name."""
    lines = []
    for report in lane.reports():
        try:
            for suite in json.loads(report.read_text())["testResults"]:
                file = os.path.relpath(suite["name"], root / "apps/web")
                lines += [f"{file}: {test['fullName']}" for test in suite["assertionResults"]
                          if test["status"] == "failed"]
        # A lane that failed or was stopped can have no complete report.
        except (ValueError, OSError, KeyError, TypeError):
            continue
    return lines


def print_second_runs(lanes):
    counts = {lane.name: Path(lane.log.name).read_text(errors="replace").splitlines().count(SECOND_RUN_LINE)
              for lane in lanes}
    if sum(counts.values()):
        names = ", ".join(f"{name} {count}" for name, count in counts.items() if count)
        print(f"check-lanes: second runs of a browser Vitest run: {sum(counts.values())} ({names})", flush=True)


def run(root, lanes, final_checks):
    started, items = [], []
    try:
        code = run_lanes(root, lanes, final_checks, started, items)
    finally:
        # Each end of the run gives the count, also a failed final check (issue 1734).
        print_second_runs(started)
    if code is not None:
        return code
    if items:
        print("check-lanes: FAIL. The failures, and what did not run:")
        print("\n".join(f"- {item}" for item in items), flush=True)
        return 1
    print("check-lanes: PASS. Each lane and each final check passed.", flush=True)
    return 0


def run_lanes(root, lanes, final_checks, started, items):
    """Run the lanes, then the final checks. Put each failure and each thing that did not run into `items`. Return the
    exit code when the runner stopped the lanes, or None."""
    (root / "target/check").mkdir(parents=True, exist_ok=True)
    pending, running = list(lanes), []
    # The names of the lanes that gave their result. A lane whose failed test files run again is one of them.
    finished = set()
    # The test files that failed, each with the lane of its second run, and the file of each lane of a second run.
    again, second = {}, {}
    began = time.monotonic()
    # A signal only sets the flag, so that each started lane is in `started` when the runner stops the lanes.
    interrupted = []
    for stop_signal in STOP_SIGNALS:
        signal.signal(stop_signal, lambda number, _frame: interrupted.append(number))

    def fail(lane, reason):
        subject = f"{second[lane.name]}: failed two times" if lane.name in second else f"Lane {lane.name}: failed"
        if lane.duration is None:
            items.append(f"{subject} ({reason})")
            print(f"Lane {lane.name}: FAIL ({reason})", flush=True)
            return
        # The leader is not reaped, so the stop also ends each process that a lane with an exit code leaves.
        if not stop([lane]):
            reason += "; its processes or its Docker resources are not verified as ended"
        items.append("\n    ".join([f"{subject} ({reason}). The log: {lane.log.name}", *failed_tests(root, lane)]))
        print(f"Lane {lane.name}: FAIL after {round(lane.duration)} s ({reason}). The log {lane.log.name}:")
        print(Path(lane.log.name).read_text(errors="replace"), flush=True)

    try:
        while (pending or running or again) and not interrupted:
            ready = [lane for lane in pending if finished.issuperset(lane.after)]
            if not running and not ready:
                # No lane can give the result that these lanes wait for.
                items += [f"Lane {lane.name}: did not run. It waits for: "
                          f"{', '.join(name for name in lane.after if name not in finished)}" for lane in pending]
                pending.clear()
                if again:
                    # Each second run is alone: no other lane runs.
                    file = next(iter(again))
                    lane = again.pop(file)
                    second[lane.name] = file
                    pending.append(lane)
                    print(f"check-lanes: second run of {file}", flush=True)
                    write_evidence(root, f" second-run={file}")
                continue
            for lane in ready:
                if len(running) >= LANE_LIMIT or interrupted:
                    break
                # A lane without a browser can take a free lane while the browser lanes wait.
                if lane.browser and sum(other.browser for other in running) >= BROWSER_LANE_LIMIT:
                    continue
                pending.remove(lane)
                try:
                    start(root, lane, running)
                except (ValueError, OSError) as error:
                    fail(lane, f"the lane did not start: {error}")
                    continue
                started.append(lane)
                running.append(lane)
            time.sleep(0.2)
            for lane in list(running):
                code = None if interrupted else exit_code(lane)
                # A lane that the runner finds ended has the result of its exit code and its check (issue 1728).
                late = (code is None and not interrupted
                        and time.monotonic() - lane.started >= LANE_TIME_LIMIT_SECONDS)
                if code is None and not late:
                    continue
                running.remove(lane)
                lane.duration = time.monotonic() - lane.started
                lane.log.close()
                reason = (f"the lane ran longer than the time limit of {LANE_TIME_LIMIT_SECONDS} s" if late
                          else f"exit code {code}")
                if code == 0:
                    try:
                        more = lane.passed(Path(lane.log.name).read_text()) if lane.passed else []
                        # A passed lane is reaped here, so it is out of the scope of a later stop.
                        lane.process.wait()
                        pending[:0] = more
                        finished.add(lane.name)
                        print(f"Lane {lane.name}: PASS {round(lane.duration)} s", flush=True)
                        continue
                    except (ValueError, OSError, KeyError, TypeError, subprocess.SubprocessError) as error:
                        reason = str(error)
                elif code is not None and (files := failed_files(lane)):
                    lane.process.wait()
                    finished.add(lane.name)
                    again.update(files)
                    print(f"Lane {lane.name}: FAIL after {round(lane.duration)} s ({reason}). These test files failed, "
                          f"and each one runs again alone after the other lanes: {', '.join(files)}. The log: "
                          f"{lane.log.name}", flush=True)
                    continue
                fail(lane, reason)
        if interrupted:
            ignore_stop_signals()
            stopped = stop(started)
            print("check-lanes: interrupted. The lanes are stopped.", flush=True)
            return 130 if stopped else 1
    except (ValueError, OSError, KeyError, TypeError) as error:
        ignore_stop_signals()
        stop(started)
        print(f"check-lanes: {error}", file=sys.stderr, flush=True)
        return 1
    for check in final_checks:
        if missing := [name for name in check.needs() if name not in finished]:
            items.append(f"Final check {check.name}: did not run. It needs: {', '.join(missing)}")
            continue
        try:
            check.check()
        except (ValueError, OSError, KeyError, TypeError) as error:
            items.append(f"Final check {check.name}: failed ({error})")
    for lane in started:
        print(f"Lane {lane.name}: {round(lane.duration)} s, started at {round(lane.started - began)} s")
    return None


def main():
    if sys.argv[1:2] == ["--watch-run"] and len(sys.argv) == 5:
        return watch_run(int(sys.argv[2]), int(sys.argv[3]), sys.argv[4])
    if sys.argv[1:2] == ["--connected-to-no-browser"] and len(sys.argv) == 3:
        return 0 if connected_to_no_browser(sys.argv[2]) else 1
    root = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True,
                                        timeout=TOOL_SECONDS).strip())
    if sys.argv[1:] == ["--browser-start"]:
        claim_browser_start(root)
        return 0
    final_checks = []
    try:
        lanes = parse(root, sys.argv[1:], final_checks)
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        print(f"check-lanes: {error}", file=sys.stderr)
        return 1
    return run(root, lanes, final_checks)


if __name__ == "__main__":
    sys.exit(main())
