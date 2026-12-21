#!/usr/bin/env python3
"""Replay the stderr of a failed process with different pipe read sizes."""
import io
import json
import os
from pathlib import Path
import runpy
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


profile = runpy.run_path(str(Path(__file__).with_name("diagnostic-profile.py")))


def replay(data, width):
    output = io.BytesIO()
    read, write = os.pipe()
    with os.fdopen(read) as control, os.fdopen(write, "w"), tempfile.TemporaryFile() as source:
        source.write(data)
        source.seek(0)
        child = SimpleNamespace(stderr=source, wait=lambda: 7)
        with (patch("sys.stdin", control),
              patch("os.read", lambda fd, size: source.read(min(width, size))),
              patch("os.write", lambda fd, message: output.write(message))):
            status = profile["run"](child, profile["Window"](50, 60000), False)
    return status, output.getvalue()


class PipeTests(unittest.TestCase):
    def test_failure_counts_do_not_depend_on_pipe_read_size(self):
        data = (
            b'{"target":"storyos_server","level":"INFO","fields":{"message":"run watch ended","outcome":"admission_refused"}}\n'
            b'{"target":"storyos_adapter_postgres","level":"INFO","fields":{"message":"close"},'
            b'"span":{"name":"settle_project_command","command_kind":"createVolume","outcome":"stale_tree_revision"}}\n'
            b'{"target":"storyos_worker","level":"WARN","fields":{"message":"Worker claim failed","attempt":1}}\n'
            b'{"target":"storyos_worker","level":"WARN","fields":{"message":"Worker claim failed","attempt":2}}\n'
            + b'x' * 65536 + b'\ninvalid\npartial'
        )
        totals = []
        for width in (17, 65536):
            status, output = replay(data, width)
            self.assertEqual(status, 7)
            self.assertTrue(output)
            report = json.loads(output)
            self.assertEqual(report["retained_bytes"], 0)
            totals.append(report["totals"])
        self.assertEqual(totals[0], totals[1])
        counts = totals[0]
        self.assertEqual(counts["bytes"], len(data))
        self.assertEqual(counts["records"], counts["dropped"])
        self.assertEqual(counts["oversize"], 5)
        self.assertEqual(counts["invalid"], 2)
        self.assertEqual(counts["failures"], 4)
        self.assertEqual(counts["dropped_failure"], 2)
        self.assertEqual(counts["dropped_warning"], 2)
        self.assertEqual(counts["claim_retries"], 1)


if __name__ == "__main__":
    unittest.main()
