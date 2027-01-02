#!/usr/bin/env python3
"""Tests of scripts/agent_trace_manuscript.py (issue 2778): the path of one Block, and the check of claims."""

import json
import tempfile
import unittest

import agent_trace_manuscript as manuscript

BLOCK = "Mara hid the brass key. Rain fell."


def call(name, position, blocks="", parts=(), sent="sent", at=None, omitted="", expands=(), form="exact"):
    """One call of the Chapter `a`. Its result is in the request `at`, which is the next one."""
    def item(**more):
        return dict(chapter_id="a", revision_id="a1", **more)

    delivery = dict(position=at or position + 1, attempt_id="next", request=sent, form=form)
    return dict(
        tool_call_id=name, attempt_id=f"attempt-{position}", position=position, omission_record="recorded", omitted_unnamed=0,
        returned=[item(blocks=blocks, parts=[dict(block=block, first_char=first, chars=chars, block_chars=len(BLOCK))
                                             for block, first, chars in parts])] if blocks or parts else [],
        omitted=[item(blocks=omitted, reason="result_limit")] if omitted else [],
        expands=[item(tool_call_id=earlier, blocks=of) for earlier, of in expands], delivery=delivery if sent else None)


def draft(position, block_id="b", proposal="proposal"):
    return dict(position=position, attempt_id=f"attempt-{position}", tool_call_id=f"edit-{position}", proposal_id=proposal,
                chapter_id="a", base_revision_id="a1", block_id=block_id, block=1)


def run(calls=(), drafts=(), opening=(), requests=3, text_items=(0,), refused=()):
    return dict(project_id="p", run_id="r", state="completed", calls=list(calls), drafts=list(drafts),
                citations=dict(manuscript="not_stated"),
                opening=[dict(position=position, chapter_id="a", revision_id="a1", blocks=2) for position in opening],
                requests=[dict(position=position, attempt_id=f"attempt-{position}", text_items=list(text_items),
                               request="refused" if position in refused else "sent") for position in range(requests)])


class BlockPathTests(unittest.TestCase):
    def path(self, record, block=1):
        return [(event["stage"], event["position"]) for event in manuscript.block_path(record, "a", block)["events"]]

    def test_the_events_have_the_order_of_their_positions(self):
        # The draft is of the response that made the call, so it did not have the result.
        record = run([call("search", 0, "1", sent="sent"), call("read", 1, "1")], [draft(0), draft(1)], opening=[0])
        self.assertEqual(self.path(record), [
            ("opening", 0), ("returned", 0), ("draft", 0), ("delivery", 1), ("returned", 1), ("draft", 1), ("delivery", 2)])
        unsent = run([call("read", 0, "1", sent=None)], [draft(0)])
        self.assertEqual(self.path(unsent), [("returned", 0), ("draft", 0), ("delivery", None)])

    def test_the_path_of_a_block_has_only_its_own_expansion(self):
        record = run([call("search", 0, "1", omitted="3"), call("read", 1, "1,3", expands=[("search", "3")])])
        self.assertEqual(self.path(record), [("returned", 0), ("delivery", 1), ("returned", 1), ("delivery", 2)])
        self.assertEqual(self.path(record, block=3),
                         [("omitted", 0), ("returned", 1), ("expansion", 1), ("delivery", 2)])

    def test_the_text_form_has_small_letters_and_each_zero(self):
        self.assertEqual(manuscript.fields(dict(a=True, b=0, c=None, d=[], e=[0, 1]), "abcde"), "a=true b=0 c=- d=- e=0,1")


class ClaimTests(unittest.TestCase):
    def check(self, record, source="hid the brass key", texts=None, missing=(), **claim):
        """The facts of one claim. `texts` has the changes of each draft call by its Block."""
        def item(kind, name, index=None, field=None):
            if kind in missing:
                return None
            if kind == "arguments":
                changes = (texts or {"b": "Mara hid it."}).items()
                return json.dumps(dict(changes=[dict(block_id=block, candidate_text=text) for block, text in changes]))
            self.assertEqual((name, index, field) if kind == "block" else field, ("a1", 1, "text") if kind == "block" else "text")
            return BLOCK if kind == "block" else "Mara hid it."

        claims = [dict(id="key", chapter_id="a", revision_id="a1", block=1, source=source, agrees=["Mara hid"],
                       contradicts=["never hid"], **claim)]
        [found] = manuscript.check_claims(record, claims, item)
        return found["delivery"], found["tool_call_id"], found["source"], found["draft"], found["claim"]

    def test_the_source_is_confirmed_only_in_the_part_that_a_sent_request_had(self):
        cut, whole = (1, 0, 23), call("read", 0, "1")
        for name, record, source, expected in (
            ("whole", run([whole], [draft(1)]), "Rain fell.", ("delivered", "read", "confirmed", "agrees", "correct")),
            ("before the cut", run([call("read", 0, parts=[cut])], [draft(1)]), "brass key.",
             ("part_delivered", "read", "confirmed", "agrees", "correct")),
            ("after the cut", run([call("read", 0, parts=[cut])], [draft(1)]), "Rain fell.",
             ("part_delivered", "read", "not_found", "agrees", "not_checked")),
            ("the part with the words", run([call("read", 0, parts=[cut]), call("more", 0, parts=[(1, 24, 10)])], [draft(1)]),
             "Rain fell.", ("part_delivered", "more", "confirmed", "agrees", "correct")),
            ("another Block of the result", run([call("read", 0, "1,2")], [draft(1)]), "Gulls cried.",
             ("delivered", "read", "not_found", "agrees", "not_checked")),
            ("only another Block", run([call("read", 0, "2")], [draft(1)]), "brass",
             ("not_returned", None, "not_delivered", "agrees", "not_checked")),
            ("no sent request", run([call("read", 0, "1", sent=None)], [draft(1)]), "brass",
             ("returned_not_delivered", "read", "not_delivered", "agrees", "not_checked")),
            ("a refused request", run([call("read", 0, "1", sent="refused")], [draft(1)]), "brass",
             ("returned_not_delivered", "read", "not_delivered", "agrees", "not_checked")),
            ("the opening and a result with no sent request", run([call("read", 0, "1", sent=None)], [draft(0)], opening=[0]),
             "brass", ("delivered_in_opening", None, "confirmed", "agrees", "correct")),
            ("a refused opening", run([], [draft(1)], opening=[0], refused=[0]), "brass",
             ("returned_not_delivered", None, "not_delivered", "agrees", "not_checked")),
        ):
            with self.subTest(name):
                self.assertEqual(self.check(record, source), expected)

    def test_a_whole_block_of_a_cut_result_does_not_confirm_the_source(self):
        cut, whole = dict(call("cut", 0, "1", form="excerpt"), omission_record="unknown"), call("whole", 0, "1")
        unknown = ("delivered", "cut", "unavailable", "agrees", "not_checked")
        for name, record, source, expected in (
            ("only the cut result, with no record of its parts", run([cut], [draft(1)]), "brass key", unknown),
            ("a record of the parts that has the whole Block", run([dict(cut, omission_record="recorded")], [draft(1)]), "brass key",
             ("delivered", "cut", "confirmed", "agrees", "correct")),
            ("the part that the cut result keeps", run([call("cut", 0, parts=[(1, 0, 23)], form="excerpt")], [draft(1)]), "brass key",
             ("part_delivered", "cut", "confirmed", "agrees", "correct")),
            ("a complete result too", run([cut, whole], [draft(1)]), "brass key", ("delivered", "whole", "confirmed", "agrees", "correct")),
            ("the opening too", run([cut], [draft(1)], opening=[0]), "brass key",
             ("delivered_in_opening", None, "confirmed", "agrees", "correct")),
            ("a complete part with other words", run([cut, call("part", 0, parts=[(1, 0, 23)])], [draft(1)]), "Rain fell.", unknown),
        ):
            with self.subTest(name):
                self.assertEqual(self.check(record, source), expected)

    def test_a_delivery_after_the_draft_does_not_count(self):
        late = ("delivered_after_draft", "read", "not_delivered", "agrees", "not_checked")
        for position, expected in ((1, late), (2, late), (0, ("delivered", "read", "confirmed", "agrees", "correct"))):
            with self.subTest(position):
                self.assertEqual(self.check(run([call("read", position, "1")], [draft(1)])), expected)

    def test_the_draft_is_the_text_of_the_changes_that_opened(self):
        texts = {"b": "Night fell.", "c": "Mara never hid it."}
        record = run([call("read", 0, "1")], [draft(1), draft(1, "c", proposal=None)])
        self.assertEqual(self.check(record, texts=texts), ("delivered", "read", "confirmed", "silent", "not_stated"))
        record = run([call("read", 0, "1")], [draft(1), draft(1, "c")])
        self.assertEqual(self.check(record, texts=texts)[3:], ("contradicts", "incorrect"))

    def test_a_text_that_the_command_cannot_read_is_unavailable(self):
        edited, answered = run([call("read", 0, "1")], [draft(1)]), run([call("read", 0, "1")], text_items=[0, 9])
        self.assertEqual(self.check(answered), ("delivered", "read", "confirmed", "agrees", "correct"))
        unread = ("delivered", "read", "confirmed", "unavailable", "not_checked")
        for name, record, missing, expected in (
            ("the changes", edited, ["arguments"], unread), ("the answer", answered, ["output"], unread),
            ("an answer with no text", run([call("read", 0, "1")], text_items=[]), [], unread),
            ("the source", edited, ["block"], ("delivered", "read", "unavailable", "agrees", "not_checked")),
        ):
            with self.subTest(name):
                self.assertEqual(self.check(record, missing=missing), expected)

    def test_a_claim_names_a_block_from_1(self):
        for block, valid in ((1, True), (0, False), (-1, False), ("1", False)):
            claim = dict(id="key", chapter_id="a", revision_id="a1", block=block, source="x", agrees=["x"], contradicts=[])
            with self.subTest(block=block), tempfile.NamedTemporaryFile("w", suffix=".json") as file:
                json.dump(dict(claims=[claim]), file)
                file.flush()
                if valid:
                    self.assertEqual(manuscript.read_claims(file.name), [claim])
                else:
                    self.assertRaises(ValueError, manuscript.read_claims, file.name)


if __name__ == "__main__":
    unittest.main()
