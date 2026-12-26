#!/usr/bin/env python3
"""Tests of scripts/verify-store-test-leads.py (issue 2234), on source directories that the tests write.

make check-full runs these tests, and make check runs them for a change of the script."""

import importlib.util
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parent / "verify-store-test-leads.py"
SPEC = importlib.util.spec_from_file_location("verify_store_test_leads", SCRIPT)
leads = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(leads)


def test(name: str, body: str) -> str:
    return f"""
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn {name}() {{
{body}
}}
"""


def collisions(files: dict[str, str], fixture: str | None = None) -> list[str]:
    with tempfile.TemporaryDirectory() as directory:
        source = Path(directory) / "src"
        for name, text in files.items():
            (source / name).parent.mkdir(parents=True, exist_ok=True)
            (source / name).write_text(text, encoding="utf-8")
        if fixture is not None:
            (Path(directory) / "tests").mkdir()
            (Path(directory) / "tests/fixture.sql").write_text(fixture, encoding="utf-8")
        return leads.check(source)[0]


def refusals(files: dict[str, str]) -> list[str]:
    with tempfile.TemporaryDirectory() as directory:
        source = Path(directory) / "src"
        for name, text in files.items():
            (source / name).parent.mkdir(parents=True, exist_ok=True)
            (source / name).write_text(text, encoding="utf-8")
        return leads.check(source)[2]


# The three functions of shared_tests/test_leads.rs, as the store crate has them.
BOUNDED = (Path(__file__).resolve().parents[1] / "crates/storyos-adapter-postgres/src/shared_tests/test_leads.rs").read_text(
    encoding="utf-8"
)


class CollisionTests(unittest.TestCase):
    def test_a_lead_and_a_prefix_inside_its_range_collide(self):
        # The collision of PR 2232: the lead 0x3f0 claims the prefixes 3f0 to 3f7.
        found = collisions({
            "a_tests.rs": test("resolved", "    Fixture::new(&store, &admin, 0x3f0, tool_loop).await;"),
            "b_tests.rs": test("capture", '    let (scope, _, source) = project(&store, &admin, "3f1").await;'),
        })
        self.assertEqual(found, [
            "a_tests.rs::resolved and b_tests.rs::capture claim the suffixes 3f10 to 3f1f: "
            '`0x3f0` (a_tests.rs:5) and `"3f1"` (b_tests.rs:5)'
        ])

    def test_free_leads_pass(self):
        self.assertEqual(collisions({
            "a_tests.rs": test("one", '    Fixture::new(&store, &admin, 0x3f0, l).await;\n    admit("3f2", 0x3f71).await;'),
            "b_tests.rs": test("two", '    project("3f8").await;\n    Fixture::new(&store, &admin, 0x400, l).await;'),
        }), [])

    def test_each_form_claims_its_suffixes(self):
        cases = [
            ("0x8a0", "0x8a00", True),  # PR 2228: a lead and a 4-hex number in its range
            ("0x8a0", "0x8a80", False),
            ('"c900"', "0xc900", True),
            ('"c900"', "0xc901", False),
            ('"resp_f80"', "0xf80a", True),
            ('"resp_f80_subrun"', '"f80b"', True),
            ('"f80"', '"f81"', False),
            ("0x3fe0_u16", '"3fe"', True),
        ]
        for one, other, collide in cases:
            with self.subTest(one=one, other=other):
                found = collisions({
                    "a_tests.rs": test("one", f"    call({one}).await;"),
                    "b_tests.rs": test("two", f"    call({other}).await;"),
                })
                self.assertEqual(bool(found), collide, found)

    def test_a_base_claims_the_offsets_that_its_test_adds(self):
        # The collision of issue 2234: `suffix + 10` makes 0x3115 from the base 0x3114.
        base = "    for suffix in [0x3114] {\n        undo(suffix + 10).await;\n    }"
        self.assertEqual(collisions({
            "a_tests.rs": test("two_copied", base),
            "b_tests.rs": test("explanations", "    undo(0x3115).await;"),
        }), [
            "a_tests.rs::two_copied and b_tests.rs::explanations claim the suffixes 3115 to 3115: "
            "`0x3114` (a_tests.rs:5) and `0x3115` (b_tests.rs:5)"
        ])
        # A constant larger than 0x40 is not a step of a suffix.
        self.assertEqual(collisions({
            "a_tests.rs": test("one", "    call(0x3114, position + 1000).await;"),
            "b_tests.rs": test("two", "    call(0x3115).await;"),
        }), [])

    def test_a_base_claims_the_steps_of_the_functions_that_get_it(self):
        # `set_current_chapter_call` issues `base + 9`, also through a function that gives it `base + 1`.
        helpers = """
pub(crate) async fn issue_call(store: &Store, base: u16) -> Call {
    issued(store, base + 9).await
}
pub(crate) async fn outer_call(store: &Store, label: &str, base: u16) -> Call {
    issue_call(store, base + 1).await
}
impl Fixture {
    async fn select(&self, base: u16, chapter: &str) { issued(store, base + 2).await; }
}
"""
        cases = [
            ("issue_call(&store, 0x3100)", "0x3109", True),
            ("issue_call(&store, 0x3100)", "0x310a", False),
            ('outer_call(&store, "a", 0x3100)', "0x310a", True),
            ('outer_call(&store, "a", 0x3100)', "0x310b", False),
            ('f.select(0x3100, "c")', "0x3102", True),
            # A function of another module with the same name and another count of parameters.
            ("issue_call(&store, label, 0x3100)", "0x3101", False),
        ]
        for call, other, collide in cases:
            with self.subTest(call=call, other=other):
                found = collisions({
                    "shared.rs": helpers,
                    "a_tests.rs": test("one", f"    {call}.await;"),
                    "b_tests.rs": test("two", f"    call({other}).await;"),
                })
                self.assertEqual(bool(found), collide, found)

    def test_a_row_of_sequence_rows_claims_the_step_of_its_builder(self):
        helpers = """
pub(crate) async fn create_volume_call(store: &Store, base: u16) -> Call {
    issued(store, base + 9).await
}
pub(crate) async fn withdraw_proposal_call(store: &Store, admin: &Client, base: u16) -> Call {
    issued(store, base + 4).await
}
"""
        cases = [
            ("0x3109", True),
            ("0x310a", False),
            ("0x3204", True),
            ("0x3205", False),
        ]
        for suffix in ("", "_u16"):
            for other, collide in cases:
                with self.subTest(suffix=suffix, other=other):
                    found = collisions({
                        "shared.rs": helpers,
                        "a_tests.rs": test(
                            "one",
                            "    let observed = sequence_rows!(check(&store), &store, &admin;\n"
                            f"        create_volume: 0x3100{suffix}, withdraw_proposal: 0x3200{suffix},\n    );",
                        ),
                        "b_tests.rs": test("two", f"    call({other}).await;"),
                    })
                    self.assertEqual(bool(found), collide, found)

    def test_a_row_of_sequence_rows_with_no_builder_stops_the_check(self):
        with self.assertRaisesRegex(SystemExit, "the row `delete_volume: 0x3300` of sequence_rows! has no builder"):
            collisions({
                "a_tests.rs": test(
                    "one",
                    "    let observed = sequence_rows!(check(&store), &store, &admin;\n"
                    "        delete_volume: 0x3300,\n    );",
                ),
            })

    def test_a_base_claims_what_the_functions_make_from_it(self):
        # The shapes of round 2 of PR 2235: `seed_long_tree`, `damaged_evidence`, `undo_call`, and
        # `MeasuredReorder` of the store tests.
        helpers = """
pub(crate) async fn seed_long_tree(store: &Store, first_suffix: u16) {
    for index in 0..12 { suffix(first_suffix + 0x30 + index as u16); }
}
async fn export_call<E: ExportInput>(store: &Store, base: u16) -> Call { issued(store, base + 9).await }
async fn damaged_evidence<E: ExportInput>(first_base: u16) {
    for (base, settled) in [(first_base, false), (first_base + 0x10, true)] {
        let call = export_call::<E>(&store, base).await;
    }
}
pub(crate) async fn undo_call(store: &Store, case: Case, base: u16) {
    issued(store, base + 9).await;
    two_chapter_writer(store, base).await;
}
async fn two_chapter_writer(store: &Store, base: u16) { issued(store, base + 4).await; }
struct Measured { project_suffix: u16, count: usize }
async fn measure(store: &Store, case: Measured) { seed_volume(store, case.project_suffix).await; }
async fn seed_volume(store: &Store, project_suffix: u16) { issued(store, project_suffix + 2).await; }
pub(crate) async fn admit(store: &Store, base: u16, offset: u16) { issued(store, base + offset).await; }
fn outside_helper() { export_call::<E>(&store, 0x2400); }
"""
        cases = [
            # Chained additions.
            ("seed_long_tree(&store, 0xc000)", "0xc031", True),
            ("seed_long_tree(&store, 0xc000)", "0xc03f", True),
            ("seed_long_tree(&store, 0xc000)", "0xc040", False),
            # A name that a function binds from an addition holds the base plus the addition.
            ("damaged_evidence::<E>(0xe640)", "0xe659", True),
            ("damaged_evidence::<E>(0xe640)", "0xe65a", False),
            # A parameter that a function gives on holds the base: 9 is the largest step, not 9 + 4.
            ("undo_call(&store, case, 0x2580)", "0x2589", True),
            ("undo_call(&store, case, 0x2580)", "0x258a", False),
            # A struct with a `u16` field carries the base.
            ("measure(&store, Measured { project_suffix: 0x6500, count: 5 })", "0x6502", True),
            ("measure(&store, Measured { project_suffix: 0x6500, count: 5 })", "0x6503", False),
            # A reference is not a base, so `admit` of another module gives no step.
            ("for suffix in [0x3120] { admit(&store, &scope, &run).await; issued(suffix); }", "0x3124", False),
            # A number outside a test gets the step of the function that it is an argument of.
            ("call(0x1000)", "0x2409", True),
            ("call(0x1000)", "0x240a", False),
        ]
        for body, other, collide in cases:
            with self.subTest(body=body, other=other):
                found = collisions({
                    "shared.rs": helpers,
                    "a_tests.rs": test("one", f"    {body}.await;"),
                    "b_tests.rs": test("two", f"    call({other}).await;"),
                })
                self.assertEqual(bool(found), collide, found)

    def test_a_bounded_form_claims_what_its_function_checks(self):
        # `block_suffix` claims to the end of the 16-block of its base, and `lead_prefix` claims the 8
        # prefixes of its lead. Each function stops a test that reaches outside its claim.
        cases = [
            ('for index in 0..4 { volume(&format!("{:04x}", block_suffix(0x7061, index))).await; }', "0x706f", True),
            ('for index in 0..4 { volume(&format!("{:04x}", block_suffix(0x7061, index))).await; }', "0x7070", False),
            ("two_chapter_writer(&store, 0x1240).await;", "0x124f", True),
            ("two_chapter_writer(&store, 0x1240).await;", "0x1250", False),
            ("for index in 0..8 { admit(&lead_prefix(0xa48, index)).await; }", '"a4f"', True),
            ("for index in 0..8 { admit(&lead_prefix(0xa48, index)).await; }", '"a50"', False),
            ("for index in 0..0x80 { chapter(lead_suffix(0xf00, index)).await; }", "0xf07f", True),
            ("for index in 0..0x80 { chapter(lead_suffix(0xf00, index)).await; }", "0xf080", False),
            # A name that a test adds to other data is not a step of its numbers.
            ("let suffix = 0x1240; call(suffix).await; let total = count + index;", "0x1241", False),
        ]
        writer = "pub(crate) async fn two_chapter_writer(store: &Store, base: u16) {\n"
        writer += '    let suffix = |offset: u16| format!("{:04x}", block_suffix(base, offset));\n}\n'
        for body, other, collide in cases:
            with self.subTest(body=body, other=other):
                files = {
                    "shared_tests/test_leads.rs": BOUNDED,
                    "shared_tests/writer.rs": writer,
                    "a_tests.rs": test("one", f"    {body}"),
                    "b_tests.rs": test("two", f"    call({other}).await;"),
                }
                self.assertEqual(refusals(files), [])
                found = collisions(files)
                self.assertEqual(bool(found), collide, found)


def refused_in_test(body: str) -> list[str]:
    return refusals({"a_tests.rs": test("one", body), "shared_tests/test_leads.rs": BOUNDED})


class RefusalTests(unittest.TestCase):
    """One test for each rule of `refused()`: each probe is a row of the case table of PR 2518."""

    def assert_refused(self, cases: list[tuple[str, str]], form: str):
        for body, text in cases:
            with self.subTest(body=body):
                found = refused_in_test(f"    {body}")
                self.assertEqual(len(found), 1, found)
                self.assertEqual(found[0].split(": ", 2)[1], form)
                self.assertTrue(found[0].split(": ", 2)[2].startswith(text.rstrip("`")), found)

    def test_a_lead_number_outside_a_read_form_is_refused(self):
        self.assert_refused([
            ("for (index, suffix) in (0..4).zip(0x3150..) { accept(suffix).await; }", "`0x3150..)`"),
            ("for base in (0x3800..).step_by(0x10) { undo(base).await; }", "`0x3800..)`"),
            ("volume(0x7061 + index).await;", "`0x7061 +`"),
            ("volume(index + 0xa48).await;", "`0xa48).`"),
            ("volume(0xa48 + (index)).await;", "`0xa48 +`"),
            ("queued(&store, 0x630 + 1).await;", "`0x630 +`"),
            ("undo(0x3000 + 0x10 * index).await;", "`0x3000 +`"),
            ("undo(0xa48u16.wrapping_add(index)).await;", "`0xa48u16.wr`"),
            ("undo(0x7000 as usize + index).await;", "`0x7000 as`"),
        ], "a lead number in a form that the guard does not read")

    def test_a_lead_of_another_digit_count_than_its_function_is_refused(self):
        self.assert_refused([("admit(&lead_prefix(0x0a48, 1)).await;", "`0x0a48`")], "a lead of another digit count than the 3 of `lead_prefix`")
        self.assert_refused([("volume(block_suffix(0x706, 1)).await;", "`0x706`")], "a lead of another digit count than the 4 of `block_suffix`")

    def test_a_lead_name_as_an_operand_or_a_receiver_is_refused(self):
        form = "a lead name or a u16 name as an operand or a receiver"
        self.assert_refused([
            ("for base in [0x3000, 0x3010] { undo(base + index).await; }", "`base + index)`"),
            ("let lead = 0xa48; admit(lead.wrapping_add(index)).await;", "`lead.wrapping_add(index)).`"),
            ("let lead = 0xa48; admit(lead | index).await;", "`lead | index)`"),
            ("let mut suffix = 0x7000; suffix += 1; undo(suffix).await;", "`suffix += 1;`"),
            ("let lead = 0xa48; admit(lead + 1).await;", "`lead + 1)`"),
            ("let base = 0x7000; undo(base as usize + 1).await;", "`base as usize`"),
            ("let base = 0x7000; let lead = (base >> 4) + 1;", "`base >> 4)`"),
            ("let (count, base) = (1, 0x7000); undo(base * 2).await;", "`base * 2)`"),
            ("for (index, suffix) in (0..4).zip([0x7000, 0x7010]) { undo(suffix + index).await; }", "`suffix + index)`"),
            ("for (index, suffix) in [0x7000, 0x7010].iter().enumerate() { undo(suffix - 1).await; }", "`suffix - 1)`"),
            ("let bases = [0x3000, 0x3010]; for base in bases { undo(base + index).await; }", "`base + index)`"),
            ("for suffix in [0x3124] { undo(suffix + 0x50).await; }", "`suffix + 0x50)`"),
        ], form)
        # A step of a name is read only in the test that binds it.
        found = refusals({"a_tests.rs": "fn outside() { let base = 0x7000; undo(base + 1); }\n" + test("one", "    outside();")})
        self.assertEqual(found, [f"a_tests.rs:1: {form}: `base + 1); }}`"])
        found = refusals({"a_tests.rs": "const BASE: u16 = 0x7000;\n" + test("one", "    undo(BASE + 1).await;")})
        self.assertEqual(found, [f"a_tests.rs:6: {form}: `BASE + 1).await;`"])

    def test_a_u16_parameter_or_field_as_an_operand_is_refused(self):
        helpers = """struct Runs { lead: u16 }
impl Runs {
    fn prefix(&self, index: u16) -> String { format!("{:03x}", self.lead + index) }
}
fn payload(lead: u16) -> String { format!("{:03x}0", lead + 7) }
fn writer(store: &Store, base: u16) { let suffix = |offset: u16| format!("{:04x}", base + offset); }
fn block_suffix(base: u16, offset: u16) -> u16 { base + offset }
async fn settle_each(first_suffix: u16, inputs: Vec<Input>) { for (suffix, input) in (first_suffix..).zip(inputs) {} }
"""
        form = "a lead name or a u16 name as an operand or a receiver"
        self.assertEqual(refusals({"shared_tests/support.rs": helpers}), [
            "shared_tests/support.rs:3: a u16 field as an operand or a receiver: `lead + index) }`",
            f"shared_tests/support.rs:3: {form}: `index) }}`",
            f"shared_tests/support.rs:5: {form}: `lead + 7) }}`",
            f"shared_tests/support.rs:6: {form}: `base + offset); }}`",
            f"shared_tests/support.rs:7: {form}: `base + offset }}`",
            f"shared_tests/support.rs:7: {form}: `offset }}`",
            "shared_tests/support.rs:8: a range that starts at a lead name or a u16 name: `first_suffix..).zip(inputs) {} }`",
        ])

    def test_a_fixture_lead_given_to_a_function_that_adds_8_or_more_is_refused(self):
        helpers = "pub(crate) fn issue(store: &Store, base: u16) { issued(store, base + 9); }\n"
        found = refusals({"shared_tests/support.rs": helpers, "a_tests.rs": test("one", "    issue(&store, 0xa48);")})
        self.assertEqual(found, [
            "a_tests.rs:5: a Fixture lead as the argument of a function that adds 8 or more to it: `0xa48);`"
        ])

    def test_a_range_that_starts_at_a_lead_name_is_refused(self):
        found = refused_in_test("    let first = 0x7000;\n    for (suffix, input) in (first..).zip(inputs) {}")
        self.assertEqual(found, ["a_tests.rs:6: a range that starts at a lead name or a u16 name: `first..).zip(inputs) {}`"])

    def test_a_number_that_code_parses_from_a_string_as_an_operand_is_refused(self):
        self.assert_refused([(
            'let prefix = format!("{:03x}", u16::from_str_radix(lead, 16).unwrap() + 1);',
            "`from_str_radix(lead, 16).unwrap() + 1`",
        )], "a number that code parses from a string as an operand")

    def test_each_read_form_is_not_refused(self):
        helpers = """pub(crate) fn call(store: &Store, base: u16) { issued(store, base + 9); }
fn numbered(prefix: &str, count: u16) -> Vec<String> { (1..=count).map(|index| format!("{prefix} {index}")).collect() }
pub(crate) fn edit(store: &Store, suffix: u16) { let suffix = format!("{suffix:04x}"); use_it(suffix + "x"); }
"""
        body = """    call(&store, 0x3114).await;
    for suffix in [0x3124, 0x3134] { undo(suffix + 10).await; }
    let lead = 0xa48;
    admit(&lead_prefix(lead, index)).await;
    let runs = Runs { lead: 0xd93 };
    volume(block_suffix(0x7061, index)).await;
    if suffix == 0xae75 { delete(0xae74).await; }
    let size = 1 << 20;
    let total = count + index;
    let prefix = |index: u16| lead_prefix([0xa48, 0xcf8][usize::from(index / 8)], index % 8);
    for (index, block) in blocks.iter().enumerate() { mark(index + 1); }
    for (index, suffix) in [0x7000, 0x7010].iter().enumerate() { mark(index * 2); undo(suffix).await; }
    for base in [0x3000] { runs.iter().map(|base| call(base)); }"""
        self.assertEqual(refusals({
            "a_tests.rs": test("one", body),
            "shared_tests/support.rs": helpers,
            "shared_tests/test_leads.rs": BOUNDED,
            "listener.rs": "fn year(days: u16) -> u16 { (days >> 2) + 0x100 + days }\n",
        }), [])

    def test_comments_and_one_test_and_braces_do_not_collide(self):
        self.assertEqual(collisions({
            "a_tests.rs": test("one", '    // `0x3f0` of another test\n    call("{", 0x3f0).await;\n    call(0x3f00).await;'),
            "b_tests.rs": "/// The prefix `3f1`.\n" + test("two", '    let text = "}"; call(0x400).await; // 0x3f1'),
            # A block comment can have a value and braces, and a string can have SQL with a call.
            "c_tests.rs": "/* The lead 0x3f0 {\n   and /* \"3f1\" */ } */\n"
            + test("three", '    let sql = "SELECT f(x, (y"; let raw = r"g(}"; call(0x410).await; /* 0x3f2 */'),
        }), [])

    def test_a_test_body_collides_in_its_own_file(self):
        body = "async fn a_head_test_body() {\n    call(0xe7e0).await;\n}\n"
        self.assertEqual(collisions({"a_tests.rs": body + test("two", "    call(0xe7e0).await;")}), [
            "a_tests.rs::a_head_test_body and a_tests.rs::two claim the suffixes e7e0 to e7e0: "
            "`0xe7e0` (a_tests.rs:2) and `0xe7e0` (a_tests.rs:8)"
        ])

    def test_code_outside_a_test_collides_only_with_another_file(self):
        helper = 'async fn admit() { run("e7e").await; }\n'
        self.assertEqual(collisions({"a_tests.rs": helper + test("one", "    call(0xe7e0).await;")}), [])
        self.assertEqual(collisions({
            "a_tests.rs": helper,
            "b_tests.rs": test("two", "    call(0xe7e0).await;"),
        }), [
            "a_tests.rs::the code outside a test and b_tests.rs::two claim the suffixes e7e0 to e7e0: "
            '`"e7e"` (a_tests.rs:1) and `0xe7e0` (b_tests.rs:5)'
        ])

    def test_a_fixture_database_id_collides(self):
        fixture = "INSERT INTO storyos.projects VALUES ('018f0000-0000-7001-8000-000000000101');\n"
        found = collisions({"a_tests.rs": test("one", '    project("010").await;')}, fixture)
        self.assertEqual(found, [
            "a_tests.rs::one and tests/fixture.sql::the fixture database claim the suffixes 0101 to 0101: "
            '`"010"` (a_tests.rs:5) and `018f0000-0000-7001-8000-000000000101`'
        ])

    def test_main_fails_with_the_collision_and_free_leads(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory)
            (source / "a_tests.rs").write_text(test("one", "    call(0x100).await;"), encoding="utf-8")
            (source / "b_tests.rs").write_text(test("two", '    call("101").await;'), encoding="utf-8")
            failed = subprocess.run([sys.executable, SCRIPT, source], capture_output=True, text=True)
            (source / "c_tests.rs").write_text(test("three", "    call(0x7061 + index).await;"), encoding="utf-8")
            refused = subprocess.run([sys.executable, SCRIPT, source], capture_output=True, text=True)
            (source / "c_tests.rs").unlink()
            (source / "b_tests.rs").write_text(test("two", '    call("108").await;'), encoding="utf-8")
            passed = subprocess.run([sys.executable, SCRIPT, source], capture_output=True, text=True)
        self.assertEqual(refused.returncode, 1)
        self.assertIn("c_tests.rs:5: a lead number in a form that the guard does not read: `0x7061 + index).await;`", refused.stderr)
        self.assertIn("use lead_prefix, lead_suffix, or block_suffix", refused.stderr)
        self.assertEqual(failed.returncode, 1)
        self.assertIn("a_tests.rs::one and b_tests.rs::two claim the suffixes 1010 to 101f", failed.stderr)
        self.assertIn("Free Fixture leads: 0x108, 0x110, ", failed.stderr)
        self.assertEqual((passed.returncode, passed.stdout), (
            0, "verified the test ID suffixes of the store tests: 144 claimed, no collision\n"))


if __name__ == "__main__":
    unittest.main()
