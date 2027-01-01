#!/usr/bin/env python3
"""Tests of scripts/verify-document-length.py (issue 2829)."""

from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from lane_test_tools import ROOT


class DocumentLengthTests(unittest.TestCase):
    def check(self, adr_words, delivery_words):
        with tempfile.TemporaryDirectory(prefix="storyos-documents-") as directory:
            # The title line of an ADR does not count, and `template.md` is no ADR.
            for name, text in (("adr/0001-a-decision.md", "# The Title of It\n\n" + "word\n" * adr_words),
                               ("adr/template.md", "word " * 900), ("agents/delivery.md", "- word\n" * (delivery_words // 2)
                                                                     + "word" * (delivery_words % 2))):
                file = Path(directory) / "docs" / name
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_text(text)
            result = subprocess.run([sys.executable, str(ROOT / "scripts/verify-document-length.py"), directory],
                                    capture_output=True, text=True)
        return result.returncode, result.stderr.splitlines()

    def test_a_document_above_its_limit_fails_with_its_name_and_its_number(self):
        adr = "docs/adr/0001-a-decision.md: 251 words after the title line, and the limit is 250"
        delivery = "docs/agents/delivery.md: 3501 words, and the limit is 3500"
        for words, lines in (((250, 3500), []), ((251, 3500), [adr]), ((250, 3501), [delivery]),
                             ((251, 3501), [adr, delivery])):
            with self.subTest(words=words):
                self.assertEqual(self.check(*words), (1 if lines else 0, lines))


if __name__ == "__main__":
    unittest.main()
