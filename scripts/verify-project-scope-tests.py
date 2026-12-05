#!/usr/bin/env python3
"""Tests of the cleanup of scripts/verify-project-scope.sh (issue 2076).

The cleanup stops the process of the wake check and removes its log. A value of the same name in the environment of
the script is not the process or the log of the script, so the cleanup keeps it.
"""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).strip())


class CleanupTests(unittest.TestCase):
    def test_the_cleanup_keeps_a_process_and_a_file_that_the_environment_names(self):
        process = subprocess.Popen(["sleep", "60"])
        self.addCleanup(process.wait)
        self.addCleanup(process.kill)
        with tempfile.NamedTemporaryFile() as log:
            environment = dict(os.environ, wake_pid=str(process.pid), wake_log=log.name)
            refused = subprocess.run(
                ["sh", str(ROOT / "scripts/verify-project-scope.sh"), "no-such-mode"],
                env=environment,
                capture_output=True,
                check=False,
            )

            self.assertEqual(
                (refused.returncode, process.poll(), Path(log.name).exists()),
                (2, None, True),
            )


if __name__ == "__main__":
    unittest.main()
