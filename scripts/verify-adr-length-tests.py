#!/usr/bin/env python3
"""Tests of scripts/verify-adr-length.py (issue 2829)."""

from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from lane_test_tools import ROOT


class AdrLengthTests(unittest.TestCase):
    def test_an_adr_above_the_limit_fails_with_its_name_and_its_number(self):
        with tempfile.TemporaryDirectory(prefix="storyos-adr-") as directory:
            # The title line does not count. A word is a part between white space, as for `wc -w`.
            for name, words in (("0001-at-the-limit.md", 250), ("0002-above-the-limit.md", 251), ("template.md", 900)):
                (Path(directory) / name).write_text("# The Title of It\n\n" + "- word\n" * (words // 2) + "word " * (words % 2))
            result = subprocess.run([sys.executable, str(ROOT / "scripts/verify-adr-length.py"), directory],
                                    capture_output=True, text=True)
        self.assertEqual((result.returncode, result.stdout, result.stderr), (
            1, "", f"{directory}/0002-above-the-limit.md: 251 words after the title line, and the limit is 250\n"))


if __name__ == "__main__":
    unittest.main()
