#!/usr/bin/env python3
"""Make the mutation rows of Web tests for a pull request body (issue 2197).

`scripts/mutation-rows.py <list file>` reads a JSON list of rows. Each row names one change of a product file and one
Vitest test of `apps/web`. The command copies the committed head to a new directory under `target/mutation-rows/`,
runs the test alone on the head, then runs it alone again with the change in the copy. It prints a Markdown table, the
list file, and the Mutation Evidence Line. It writes no file of the working tree, and it removes the copy at the end.
"""

import contextlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import signal
import subprocess
import sys
import tempfile
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parent.parent
WORK = ROOT / "target/mutation-rows"
WEB = "apps/web"
NOT_PRODUCT = ("apps/web/test", "generated/golden-wire")
CACHES = {".vite", ".vite-temp", ".vitest"}
FIELDS = ("name", "file", "find", "replace", "project", "test_file", "test")
OPTIONAL = ("expect", "reason")
MESSAGE_LIMIT = 160
LOG_LINES = 30
# One run of one test takes seconds. A run that does not end in this time does not end.
RUN_TIME_LIMIT_SECONDS = 300
STOP_TIME_LIMIT_SECONDS = 10
ANSI = re.compile(r"\x1b\[[0-9;]*m")


class RowError(Exception):
    """A row that the command cannot run. The message names the row."""


class Stopped(Exception):
    """SIGTERM came to the command."""


def stopped(_signal, _frame):
    raise Stopped


def label(index, row):
    return f'row {index} "{row["name"]}"' if isinstance(row, dict) and isinstance(row.get("name"), str) \
        else f"row {index}"


def relative(path):
    """True when `path` is a relative path of the repository with no `..` part."""
    return not PurePosixPath(path).is_absolute() and ".." not in PurePosixPath(path).parts


def inside(path, prefix):
    """True when the relative `path` is in the directory `prefix` of the repository."""
    path, prefix = PurePosixPath(path), PurePosixPath(prefix)
    return path.parts[:len(prefix.parts)] == prefix.parts


@contextlib.contextmanager
def signals_held():
    """Holds back SIGINT and SIGTERM. A signal that comes in the block arrives at its exit."""
    previous = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGINT, signal.SIGTERM})
    try:
        yield
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, previous)


def read_rows(text):
    """The rows of a list file. Each row has the FIELDS as strings (only `replace` can be empty), and `expect` "pass"
    only with a `reason`. The file is a product file of the head, and the test file is a file of `apps/web`."""
    try:
        rows = json.loads(text)
    except json.JSONDecodeError as error:
        raise RowError(f"the list file is not JSON: {error}") from None
    if not isinstance(rows, list) or not rows:
        raise RowError("the list file is not a list of rows")
    for index, row in enumerate(rows, 1):
        if not isinstance(row, dict):
            raise RowError(f"{label(index, row)} is not an object")
        absent = [field for field in FIELDS
                  if not isinstance(row.get(field), str) or (field != "replace" and not row[field])]
        unknown = sorted(set(row) - set(FIELDS) - set(OPTIONAL))
        if absent or unknown:
            raise RowError(f"{label(index, row)} has no text in {absent} or unknown fields {unknown}")
        if "expect" in row and (row["expect"] != "pass" or not isinstance(row.get("reason"), str) or not row["reason"]):
            raise RowError(f'{label(index, row)}: "expect" can only be "pass", with a "reason"')
        if "reason" in row and "expect" not in row:
            raise RowError(f'{label(index, row)} has a "reason" and no "expect"')
        if row["find"] == row["replace"]:
            raise RowError(f"{label(index, row)}: the new text is the text to replace")
        if not relative(row["file"]) or any(inside(row["file"], prefix) for prefix in NOT_PRODUCT):
            raise RowError(f"{label(index, row)}: the file is not a relative path of a product file with no '..' "
                           f"part, out of {' and '.join(NOT_PRODUCT)}")
        if not relative(row["test_file"]) or not inside(row["test_file"], WEB):
            raise RowError(f"{label(index, row)}: the test file is not a relative path under {WEB} with no '..' part")
    return rows


def mutate(text, index, row):
    """The product file text with the change of the row. The text to replace starts at exactly one position."""
    find = row["find"]
    starts = [position for position in range(len(text)) if text.startswith(find, position)]
    if len(starts) != 1:
        raise RowError(f'{label(index, row)}: the text to replace starts at {len(starts)} positions in '
                       f'{row["file"]}, not at one position')
    return text[:starts[0]] + row["replace"] + text[starts[0] + len(find):]


def name_pattern(name):
    """An exact pattern for `vitest -t`, which compares it with the full name of each test."""
    return "^" + re.sub(r"[\\^$.*+?()[\]{}|/]", r"\\\g<0>", name) + "$"


def counts(report):
    """The counts of a JSON report, in the words of the Vitest summary line."""
    parts = [(report["numFailedTests"], "failed"), (report["numPassedTests"], "passed"),
             (report["numPendingTests"], "skipped"), (report["numTodoTests"], "todo")]
    return (" | ".join(f"{number} {word}" for number, word in parts if number) or "no tests") \
        + f" ({report['numTotalTests']})"


def test_result(report, test_file, index, row):
    """The status, the counts, and the first failure line of the one test of the row in a JSON report of Vitest.

    Raises RowError when the report has another file than `test_file`, or when not exactly one test ran."""
    files = [suite["name"] for suite in report["testResults"]]
    if files != [str(test_file)]:
        raise RowError(f'{label(index, row)}: the run has the test files {files}, not only {row["test_file"]}')
    ran = [test for test in report["testResults"][0]["assertionResults"] if test["status"] in ("passed", "failed")]
    if not ran:
        raise RowError(f'{label(index, row)}: the test "{row["test"]}" did not run ({counts(report)})')
    if len(ran) != 1 or ran[0]["fullName"] != row["test"]:
        raise RowError(f'{label(index, row)}: {len(ran)} tests ran ({[test["fullName"] for test in ran]}), '
                       f'not only the test "{row["test"]}"')
    messages = ran[0]["failureMessages"]
    first = ANSI.sub("", messages[0]).strip().splitlines()[0] if messages and messages[0].strip() else ""
    return {"status": ran[0]["status"], "counts": counts(report), "message": first}


def cell(text):
    """One table cell: one line, with `|` escaped."""
    return " ".join(text.split()).replace("|", "\\|")


def message(text):
    """The first failure line, cut to MESSAGE_LIMIT characters."""
    text = " ".join(text.split())
    return cell(text if len(text) <= MESSAGE_LIMIT else text[:MESSAGE_LIMIT - 1] + "…")


def markdown(rows, results, list_text, commit, tree, time):
    """The pull request body part: the table, the list file in a closed block, and the Mutation Evidence Line."""
    lines = ["| Row | File | Test | On the head | Under the mutation | Expected |", "|---|---|---|---|---|---|"]
    for index, (row, (head, mutation)) in enumerate(zip(rows, results), 1):
        under = f'{mutation["status"]}: {cell(mutation["counts"])}'
        if mutation["status"] == "failed":
            under += f': {message(mutation["message"])}'
        lines.append(f'| {index}. {cell(row["name"])} | `{row["file"]}` | {cell(row["test"])} | '
                     f'{head["status"]}: {cell(head["counts"])} | {under} | {row.get("expect", "fail")} |')
    failed = sum(mutation["status"] == "failed" for _, mutation in results)
    expected = all((mutation["status"] == "passed") == (row.get("expect") == "pass")
                   for row, (_, mutation) in zip(rows, results))
    fence = "````" if "```" in list_text else "```"
    lines += ["", "<details>", "<summary>The list file</summary>", "", f"{fence}json", list_text.rstrip("\n"), fence,
              "", "</details>", "",
              f"Mutation Evidence Line: commit={commit} tree={tree} rows={len(rows)} failed={failed} "
              f"passed={len(rows) - failed} result={'PASS' if expected else 'FAIL'} time={time}"]
    return "\n".join(lines) + "\n", expected


def git(*arguments):
    return subprocess.run(["git", *arguments], cwd=ROOT, check=True, capture_output=True, text=True).stdout


def link_packages(source, target):
    """A directory `target` with one link to each entry of `source`, but no link to a cache."""
    target.mkdir()
    for entry in source.iterdir():
        if entry.name not in CACHES:
            (target / entry.name).symlink_to(entry)


def make_copy(commit, copy):
    """The files of `commit`, with links to the installed packages of the checkout and no link to their caches."""
    packages, web_packages = ROOT / "node_modules", ROOT / WEB / "node_modules"
    if not packages.is_dir() or not web_packages.is_dir():
        raise RowError("the checkout has no installed packages: run pnpm install --frozen-lockfile")
    copy.mkdir()
    archive = subprocess.run(["git", "archive", "--format=tar", commit], cwd=ROOT, check=True, capture_output=True)
    subprocess.run(["tar", "-x", "-C", str(copy)], input=archive.stdout, check=True)
    link_packages(packages, copy / "node_modules")
    link_packages(web_packages, copy / WEB / "node_modules")


def start(command, cwd, output, temporary):
    """Starts a process in its own process group, with its own temporary directory: the browser profile of a
    Vitest run is then in the copy too. The process does not hold back the signals that the command holds back."""
    return subprocess.Popen(command, cwd=cwd, stdout=output, stderr=subprocess.STDOUT, start_new_session=True,
                            env={**os.environ, "TMPDIR": str(temporary)},
                            preexec_fn=lambda: signal.pthread_sigmask(signal.SIG_UNBLOCK, {signal.SIGINT, signal.SIGTERM}))


def stop(process):
    """Stops the process group of a run: SIGTERM, so that Vitest closes its browser, then SIGKILL for each process
    of the group that stays, also a worker of a Vitest that ended."""
    for kill, wait in ((signal.SIGTERM, STOP_TIME_LIMIT_SECONDS), (signal.SIGKILL, None)):
        try:
            os.killpg(process.pid, kill)
        except ProcessLookupError:
            pass
        try:
            process.wait(timeout=wait)
        except subprocess.TimeoutExpired:
            pass


def run_vitest(command, cwd, log, temporary):
    """The exit status of one Vitest run, or None when it did not end in RUN_TIME_LIMIT_SECONDS and was stopped.

    A signal during the start arrives in the `try`, where the command stops the run."""
    with log.open("w") as output, contextlib.ExitStack() as held:
        held.enter_context(signals_held())
        process = start(command, cwd, output, temporary)
        try:
            held.close()
            return process.wait(timeout=RUN_TIME_LIMIT_SECONDS)
        except subprocess.TimeoutExpired:
            stop(process)
            return None
        except BaseException:
            stop(process)
            raise


def run_test(copy, work, step, index, row):
    """Runs the test of the row alone in the copy, and gives its result from the JSON report of Vitest."""
    report, log = work / f"{index}-{step}.json", work / f"{index}-{step}.log"
    command = ["./node_modules/.bin/vitest", "run", "--project", row["project"],
               str(Path(row["test_file"]).relative_to(WEB)), "-t", name_pattern(row["test"]),
               "--reporter=default", "--reporter=json", f"--outputFile={report}"]
    print(f"mutation-rows: {label(index, row)}: the test alone {step}", file=sys.stderr)
    status = run_vitest(command, copy / WEB, log, work / "tmp")
    tail = "\n".join(ANSI.sub("", log.read_text(errors="replace")).splitlines()[-LOG_LINES:])
    if status is None:
        raise RowError(f"{label(index, row)}: Vitest did not end in {RUN_TIME_LIMIT_SECONDS} s {step}, "
                       f"and the command stopped it:\n{tail}")
    if not report.is_file():
        raise RowError(f"{label(index, row)}: Vitest wrote no report {step} (exit status {status}):\n{tail}")
    try:
        result = test_result(json.loads(report.read_text()), copy / row["test_file"], index, row)
    except RowError as error:
        raise RowError(f"{error} {step}:\n{tail}") from None
    if (result["status"] == "passed") != (status == 0):
        raise RowError(f'{label(index, row)}: the test {result["status"]} {step}, '
                       f"and Vitest has the exit status {status}:\n{tail}")
    return result


def run_row(copy, work, index, row):
    path = copy / row["file"]
    if not path.is_file() or copy.resolve() not in path.resolve().parents:
        raise RowError(f'{label(index, row)}: the head has no file {row["file"]}')
    original = path.read_text()
    mutated = mutate(original, index, row)
    head = run_test(copy, work, "on the head", index, row)
    if head["status"] != "passed":
        raise RowError(f'{label(index, row)}: the test does not pass on the head: {head["message"]}')
    path.write_text(mutated)
    try:
        mutation = run_test(copy, work, "under the mutation", index, row)
    finally:
        path.write_text(original)
    return head, mutation


def remove(work):
    """Removes the directory of the run. A Ctrl-C or a SIGTERM during the removal arrives after it."""
    with signals_held():
        shutil.rmtree(work)


def main(arguments):
    if len(arguments) != 1:
        print("usage: scripts/mutation-rows.py <list file>", file=sys.stderr)
        return 2
    previous = signal.signal(signal.SIGTERM, stopped)
    try:
        return run(arguments)
    finally:
        signal.signal(signal.SIGTERM, previous)


def run(arguments):
    try:
        try:
            list_text = Path(arguments[0]).read_text()
        except OSError as error:
            raise RowError(f"the list file {arguments[0]} cannot be read: {error.strerror}") from None
        rows = read_rows(list_text)
        changes = git("--no-optional-locks", "status", "--porcelain")
        if changes:
            raise RowError(f"the working tree has changes: commit them, then run the command again:\n{changes}")
        commit = git("rev-parse", "--verify", "HEAD^{commit}").strip()
        tree = git("rev-parse", "--verify", f"{commit}^{{tree}}").strip()
        WORK.mkdir(parents=True, exist_ok=True)
        work = Path(tempfile.mkdtemp(dir=WORK))
        try:
            (work / "tmp").mkdir()
            make_copy(commit, work / "copy")
            results = [run_row(work / "copy", work, index, row) for index, row in enumerate(rows, 1)]
        finally:
            remove(work)
    except RowError as error:
        print(f"mutation-rows: {error}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("mutation-rows: stopped; the copy is removed", file=sys.stderr)
        return 130
    except Stopped:
        print("mutation-rows: stopped by SIGTERM; the copy is removed", file=sys.stderr)
        return 143
    time = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    text, passed = markdown(rows, results, list_text, commit, tree, time)
    print(text, end="")
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
