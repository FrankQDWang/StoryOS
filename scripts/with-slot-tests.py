#!/usr/bin/env python3
"""Tests of scripts/with-slot.sh and of the slot of scripts/check-evidence.sh (issue 2829). Each test has its own slot folder."""

import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile
import time
import unittest

from lane_test_tools import ROOT, RUNNER, wait_for

WITH_SLOT, EVIDENCE = ROOT / "scripts/with-slot.sh", ROOT / "scripts/check-evidence.sh"
# A shell starts a command with `&` with SIGINT ignored, and each child gets that. This handler gives the children of the
# tests the default action.
signal.signal(signal.SIGINT, signal.default_int_handler)
LINE = r"^Check Evidence Line: tier={} commit=\w+ tree=\w+ result=PASS time=\S+ duration=(\d+)s\n\Z"


def ended_process():
    process = subprocess.Popen(["true"])
    process.wait()
    return process.pid


def until(condition, message):
    deadline = time.monotonic() + 60
    while not condition():
        if time.monotonic() > deadline:
            raise AssertionError(message)
        time.sleep(0.05)


class SlotTests(unittest.TestCase):
    def setUp(self):
        self.directory = Path(tempfile.mkdtemp(prefix="storyos-slot-")).resolve()
        self.folder, self.processes = self.directory / "slots", []
        self.slot, self.queue = self.folder / "slot-1", self.folder / "queue"
        self.environment = {**os.environ, "STORYOS_SLOT_FOLDER": str(self.folder), "STORYOS_SLOT_LINE_SECONDS": "1"}
        self.environment.pop("FIRST_IN_LINE", None)

    def tearDown(self):
        for process in self.processes:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGKILL)
            process.communicate()

    def start(self, *command, **environment):
        process = subprocess.Popen([str(part) for part in command], cwd=self.directory, text=True, stdout=subprocess.PIPE,
                                   stderr=subprocess.STDOUT, start_new_session=True,
                                   env={**self.environment, **environment})
        self.processes.append(process)
        return process

    def output(self, process):
        return process.communicate(timeout=60)[0]

    def hold(self, name="holder"):
        """A caller that has the slot until the file `release` exists."""
        process = self.start(WITH_SLOT, name, "sh", "-c", wait_for(self.directory / "release"))
        until((self.slot / "owner").exists, "the holder did not take the slot")
        return process

    def own(self, text):
        self.slot.mkdir(parents=True)
        (self.slot / "owner").write_text(f"{text}\n")

    def wait_in_queue(self, name):
        """Wait until the caller with this name has its place."""
        def names():
            # A caller can remove a place between the list and the read.
            return [subprocess.run(["cat", place], capture_output=True, text=True).stdout.strip()
                    for place in self.queue.iterdir()]
        until(lambda: name in names(), f"{name} does not wait")

    def assert_free(self):
        self.assertEqual((self.slot.exists(), list(self.queue.iterdir())), (False, []))

    def repository(self, recipe="echo ran"):
        """A repository whose `make check`, `make check-full`, and `make check-fast` run the recipe as the Makefile does."""
        (self.directory / "Makefile").write_text(
            f"check check-full check-fast:\n\t@{EVIDENCE} $@ sh -exc '{recipe}'\n")
        (self.directory / ".gitignore").write_text("/target/\n/slots/\n/release\n/ready\n")
        subprocess.run(["sh", "-ec", "git init -q; git add .; "
                        "git -c user.name=test -c user.email=test@example.invalid commit -q -m test"],
                       cwd=self.directory, check=True)

    def test_a_free_slot_is_taken_and_released_and_the_exit_code_is_that_of_the_command(self):
        process = self.start(WITH_SLOT, "name", "sh", "-c", f"cat {self.slot}/owner; ls {self.queue}; exit 7")
        self.assertRegex(self.output(process), rf"^name \(pid {process.pid}, group {process.pid}, \d\d:\d\d:\d\d\)\n\Z")
        self.assertEqual(process.returncode, 7)
        self.assert_free()

    def test_the_callers_get_the_slot_in_their_order_and_an_ended_caller_does_not_block_them(self):
        holder, callers = self.hold(), []
        (self.queue / f"1-{ended_process()}").write_text("ended\n")
        for index, environment in enumerate(({}, {}, {"FIRST_IN_LINE": "1"}), 1):
            callers.append(self.start(WITH_SLOT, index, "sh", "-c", f"echo {index} >> {self.directory}/order", **environment))
            self.wait_in_queue(str(index))
        (self.directory / "release").touch()
        for process in (holder, *callers):
            self.output(process)
        self.assertEqual((self.directory / "order").read_text().split(), ["3", "1", "2"])
        self.assert_free()

    def test_a_waiting_caller_prints_the_owner_at_each_interval(self):
        holder, process = self.hold(), self.start(WITH_SLOT, "second", "echo", "ran")
        lines = [process.stdout.readline() for _ in range(2)]
        (self.directory / "release").touch()
        for line in lines:
            self.assertRegex(line, rf"^with-slot: second waits for the slot of: holder \(pid {holder.pid}, ")
        self.assertTrue(self.output(process).endswith("ran\n"))

    def test_the_slot_of_an_ended_owner_goes_to_the_next_caller(self):
        holder = self.hold()
        os.killpg(holder.pid, signal.SIGKILL)
        holder.wait()
        self.assertTrue(self.slot.exists())
        self.assertIn("the owner of the slot ended and did not release it: holder", self.output(
            self.start(WITH_SLOT, "next", "true")))
        self.assert_free()

    def test_the_slot_of_an_ended_owner_stays_with_its_command_that_still_runs(self):
        started, ended = self.directory / "started", self.directory / "ended"
        # The shell of the holder goes on after the script, so a process of its group lives also after the command.
        line = f'"{WITH_SLOT}" holder sh -c "touch {started}; {wait_for(self.directory / "release")}; touch {ended}"; {wait_for(self.directory / "never")}'
        self.start("sh", "-c", line)
        # The holder has the slot before its command starts.
        until(started.exists, "the command of the holder did not start")
        owner = (self.slot / "owner").read_text()
        os.kill(int(re.search(r"\(pid (\d+),", owner)[1]), signal.SIGKILL)
        process = self.start(WITH_SLOT, "next", "ls", ended)
        for _ in range(2):
            self.assertIn(f"next waits for the slot of: {owner.strip()}", process.stdout.readline())
        (self.directory / "release").touch()
        self.assertTrue(self.output(process).endswith(f"\n{ended}\n"))
        self.assertEqual(process.returncode, 0)
        self.assert_free()

    def test_an_ended_owner_with_no_group_gives_the_slot_to_the_next_caller(self):
        # The form of the old helper.
        self.own(f"old (pid {ended_process()}, 12:00:00)")
        process = self.start(WITH_SLOT, "next", "echo", "ran")
        self.assertTrue(self.output(process).endswith("ran\n"))
        self.assert_free()

    def test_a_slot_with_no_owner_file_is_free(self):
        self.slot.mkdir(parents=True)
        process = self.start(WITH_SLOT, "next", "cat", self.slot / "owner")
        self.assertRegex(self.output(process), rf"^next \(pid {process.pid}, ")
        self.assert_free()

    def test_a_call_in_a_run_stops_when_ps_gives_no_parent(self):
        (self.directory / "bin").mkdir()
        (self.directory / "bin/ps").write_text("#!/bin/sh\nexit 1\n")
        (self.directory / "bin/ps").chmod(0o755)
        process = self.start(WITH_SLOT, "outer", "env", f"PATH={self.directory}/bin:{os.environ['PATH']}", WITH_SLOT,
                             "inner", "echo", "ran")
        self.assertRegex(self.output(process), r"^with-slot: ps gives no parent of the process \d+, .*\n\Z")
        self.assertEqual(process.returncode, 1)
        self.assert_free()

    def test_an_owner_file_with_no_process_keeps_the_slot(self):
        # Before this script, a session wrote the owner file by hand.
        self.own("a session")
        process = self.start(WITH_SLOT, "next", "true")
        self.assertIn("waits for the slot of: a session", process.stdout.readline())
        self.assertIsNone(process.poll())

    def test_a_signal_during_the_wait_releases_the_place_and_not_the_slot_of_the_owner(self):
        self.repository()
        self.hold()
        for command, name in (([WITH_SLOT, "x", "echo", "ran"], "x"),
                              (["make", "check"], f"make check in {self.directory.name}")):
            for number in (signal.SIGINT, signal.SIGTERM):
                with self.subTest(command=command[0], signal=number.name):
                    process = self.start(*command)
                    self.wait_in_queue(name)
                    os.killpg(process.pid, number)
                    self.assertNotIn("ran\n", self.output(process))
                    self.assertNotEqual(process.returncode, 0)
                    until(lambda: not list(self.queue.iterdir()), "the place stays in the queue")
                    self.assertTrue((self.slot / "owner").exists())

    def test_a_signal_during_the_run_releases_the_slot_after_the_lanes_stopped(self):
        ready, ended = self.directory / "ready", self.directory / "target/ended"
        # The lane needs time to stop. It runs in a session of its own, so only the runner stops it.
        self.repository(f"exec python3 {RUNNER} --lane \"slot-test=trap \\\"sleep 1; touch {ended}; exit 1\\\" TERM; "
                        f"touch {ready}; while :; do sleep 0.1; done\"")
        for number in (signal.SIGINT, signal.SIGTERM):
            with self.subTest(number.name):
                process = self.start("make", "check")
                until(ready.exists, "the lane did not start")
                os.killpg(process.pid, number)
                until(lambda: not self.slot.exists(), "the slot is not released")
                self.assertTrue(ended.exists(), "the slot was released before the lane ended")
                self.assertIn("check-lanes: interrupted. The lanes are stopped.", self.output(process))
                ready.unlink()
                ended.unlink()

    def test_the_heavy_tiers_take_one_slot_and_the_fast_tier_takes_none(self):
        self.repository(f"cat {self.slot}/owner || echo none")
        name = re.escape(self.directory.name)
        for command, tier, owner in ((["make", "check"], "check", f"make check in {name}"),
                                     (["make", "check-full"], "check-full", f"make check-full in {name}"),
                                     ([WITH_SLOT, "x", "make", "check"], "check", "x"),
                                     (["make", "check-fast"], "check-fast", None)):
            with self.subTest(command=command):
                process = self.start(*command)
                output = self.output(process)
                self.assertEqual(process.returncode, 0, output)
                self.assertRegex(output, rf"(?m)^{owner} \(pid \d+, " if owner else r"(?m)^none$")
                self.assertRegex(output[output.index("Check Evidence Line"):], LINE.format(tier))
                self.assertFalse(self.slot.exists())

    def test_the_duration_does_not_include_the_wait(self):
        self.repository()
        self.hold()
        process = self.start("make", "check")
        for _ in range(4):
            self.assertIn("waits for the slot", process.stdout.readline())
        (self.directory / "release").touch()
        output = self.output(process)
        # The caller waited for 3 s or more.
        self.assertLess(int(re.search(r"duration=(\d+)s", output).group(1)), 3, output)

    def test_a_tree_with_changes_is_refused_before_the_wait(self):
        self.repository()
        self.hold()
        (self.directory / "new").touch()
        process = self.start("make", "check")
        output = self.output(process)
        self.assertIn("make check needs a clean working tree.", output)
        self.assertNotIn("waits", output)

    def test_a_linked_worktree_uses_the_slot_folder_of_the_main_checkout(self):
        self.repository()
        (self.directory / "scripts").mkdir()
        (self.directory / "scripts/with-slot.sh").write_text(WITH_SLOT.read_text())
        subprocess.run(["sh", "-ec", "chmod +x scripts/with-slot.sh; git add .; git -c user.name=test "
                        "-c user.email=test@example.invalid commit -q -m script; git worktree add -q linked"],
                       cwd=self.directory, check=True)
        for checkout in (self.directory, self.directory / "linked"):
            with self.subTest(checkout.name):
                process = self.start(checkout / "scripts/with-slot.sh", "x", "cat",
                                     self.directory / "target/verify-slots/slot-1/owner", STORYOS_SLOT_FOLDER="")
                self.assertRegex(self.output(process), r"^x \(pid ")


if __name__ == "__main__":
    unittest.main()
