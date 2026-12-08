#!/usr/bin/env python3
"""Tests of the review request of a round after round 1 (issue 1749).

make check and make check-full run them after the make check-fast steps."""

import importlib.util
from pathlib import Path
import tempfile
import unittest

SPEC = importlib.util.spec_from_file_location("review", Path(__file__).resolve().parent / "review.py")
review = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(review)

BASE, ROUND_1, HEAD, TREE = "a" * 40, "b" * 40, "c" * 40, "d" * 40


def verdict_comment(axis, result, blocking, head=f"Head `{ROUND_1}`, tree `{TREE}`."):
    return {"url": f"https://example.test/{axis}",
            "body": f"## {axis} review, round 1: {result}\n\n{head}\n"
                    f"Reviewer: Codex plugin, new read-only thread `thread`.\nCheck Evidence Line: none.\n\n"
                    f"### Blocking\n\n{blocking}\n\n### Non-blocking\n\nNone.\n\n### Evidence\n\n- Read.\n"}


def pull(comments):
    return {"url": "https://example.test/pull/7", "body": "Body.", "closingIssuesReferences": [], "comments": comments,
            "headRefOid": HEAD, "baseRefOid": BASE, "baseRefName": "main"}


def request_text(number, value):
    with tempfile.TemporaryDirectory() as directory:
        return review.request(7, number, value, None, Path(directory)).read_text()


class RequestTests(unittest.TestCase):
    def test_round_2_gives_the_earlier_head_the_diff_command_and_each_blocking_list(self):
        blocking = "1. `a.py:3` has a defect:\n```text\n\n### Non-blocking\n```\n2. `b.md:9` breaks a rule."
        comments = [verdict_comment("Standards", "FAIL", blocking),
                    {"url": "https://example.test/note", "body": "A coordinator note."},
                    verdict_comment("Spec", "PASS", "None.")]
        text = request_text(2, pull(comments))
        start = text.index(f"- Scoped diff: `git diff {BASE}...{HEAD}`\n")
        self.assertEqual(text[start:text.index("# Pull request")],
                         f"- Scoped diff: `git diff {BASE}...{HEAD}`\n\n"
                         f"- Earlier round: round 1, head `{ROUND_1}`\n"
                         f"- Changes after the earlier round: `git diff {ROUND_1} {HEAD}`\n\n"
                         "# Blocking findings of the earlier rounds\n\n"
                         f"## Round 1, Standards axis\n\n{blocking}\n\n"
                         "## Round 1, Spec axis\n\nNone.\n\n")

    def test_round_1_gives_no_earlier_round(self):
        text = request_text(1, pull([verdict_comment("Spec", "FAIL", "1. `c.rs:1` has a defect.")]))
        for absent in ("Earlier round", f"git diff {ROUND_1}", "Blocking findings", "c.rs:1"):
            self.assertNotIn(absent, text)

    def test_round_2_refuses_an_earlier_round_that_is_not_complete(self):
        finding = "1. `a.py:3` has a defect."
        cases = {"no head": ([verdict_comment(axis, "FAIL", finding, head="") for axis in ("Standards", "Spec")],
                             "do not name one head"),
                 "two heads": ([verdict_comment("Standards", "FAIL", finding),
                                verdict_comment("Spec", "FAIL", finding, head=f"Head `{HEAD}`, tree `{TREE}`.")],
                               "do not name one head"),
                 "FAIL with no finding": ([verdict_comment("Standards", "FAIL", "None."),
                                           verdict_comment("Spec", "PASS", "None.")], "does not agree with its result"),
                 "FAIL with a blank list": ([verdict_comment("Standards", "FAIL", " \n "),
                                             verdict_comment("Spec", "PASS", "None.")], "does not agree with its result"),
                 "PASS with a finding": ([verdict_comment("Standards", "FAIL", finding),
                                          verdict_comment("Spec", "PASS", finding)], "does not agree with its result"),
                 "no Blocking list": ([{**verdict_comment("Standards", "FAIL", finding), "body": "## Standards review, "
                                        f"round 1: FAIL\n\nHead `{ROUND_1}`.\n\n{finding}\n"},
                                       verdict_comment("Spec", "PASS", "None.")], "has no Blocking list")}
        for name, (comments, refusal) in cases.items():
            with self.subTest(name), self.assertRaisesRegex(review.Refused, refusal):
                request_text(2, pull(comments))

class NextStepTests(unittest.TestCase):
    def test_only_a_failed_last_round_gives_the_small_fix_rule(self):
        self.assertIn(review.SMALL_FIX, review.next_step(7, review.ROUNDS, passed=False))
        for number, passed in ((1, False), (review.ROUNDS, True)):
            self.assertNotIn(review.SMALL_FIX, review.next_step(7, number, passed))


if __name__ == "__main__":
    unittest.main()
