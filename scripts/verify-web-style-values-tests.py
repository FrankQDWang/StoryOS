#!/usr/bin/env python3
"""Tests of scripts/verify-web-style-values.py (issue 2316), on source directories that the tests write.

make check and make check-full run these tests after the make check-fast steps."""

import importlib.util
from pathlib import Path
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parent / "verify-web-style-values.py"
SPEC = importlib.util.spec_from_file_location("verify_web_style_values", SCRIPT)
guard = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(guard)


def found(files: dict[str, str]) -> list[str]:
    with tempfile.TemporaryDirectory() as directory:
        for name, text in files.items():
            (Path(directory) / name).write_text(text, encoding="utf-8")
        return guard.check(Path(directory))


def css(declaration: str, selector: str = ".row") -> list[str]:
    return found({"area.css": f"{selector} {{ {declaration}; }}\n"})


def tsx(style: str) -> list[str]:
    return found({"part.tsx": f"export const Part = () => <div style={{{{ {style} }}}} />;\n"})


class RawValueTests(unittest.TestCase):
    def test_each_raw_colour_form_fails(self):
        for value in ("#fff", "#f0eeea", "#0002", "rgb(1, 2, 3)", "rgba(54, 51, 46, .1)", "hsl(0 0% 50%)", "white"):
            with self.subTest(value=value):
                self.assertEqual(css(f"color: {value}"), [f"area.css:1: raw colour: color: {value}"])

    def test_a_raw_colour_in_a_gradient_or_a_variable_fails(self):
        self.assertEqual(css("background: linear-gradient(transparent, #fff)"),
                         ["area.css:1: raw colour: background: linear-gradient(transparent, #fff)"])
        self.assertEqual(css("--paper: #fff"), ["area.css:1: raw colour: --paper: #fff"])

    def test_a_raw_radius_fails(self):
        for value in ("6px", "50%", "0 8px"):
            with self.subTest(value=value):
                self.assertEqual(css(f"border-radius: {value}"), [f"area.css:1: raw radius: border-radius: {value}"])
        self.assertEqual(css("border-top-left-radius: 4px"),
                         ["area.css:1: raw radius: border-top-left-radius: 4px"])

    def test_a_raw_text_size_fails(self):
        for value in ("13px", "1.2em", "clamp(27px, 2.1vw, 32px)", "small"):
            with self.subTest(value=value):
                self.assertEqual(css(f"font-size: {value}"), [f"area.css:1: raw text size: font-size: {value}"])
        self.assertEqual(css("font: 600 14px/1.6 var(--font-ui)"),
                         ["area.css:1: raw text size: font: 600 14px/1.6 var(--font-ui)"])

    def test_a_raw_shadow_fails(self):
        self.assertEqual(css("box-shadow: 0 4px 16px var(--line)"),
                         ["area.css:1: raw shadow: box-shadow: 0 4px 16px var(--line)"])
        self.assertEqual(css("filter: drop-shadow(0 1px 2px var(--line))"),
                         ["area.css:1: raw shadow: filter: drop-shadow(0 1px 2px var(--line))"])

    def test_a_raw_font_family_fails(self):
        self.assertEqual(css('font-family: "PingFang SC", sans-serif'),
                         ['area.css:1: raw font family: font-family: "PingFang SC", sans-serif'])
        self.assertEqual(css("font: var(--text-13) serif"),
                         ["area.css:1: raw font family: font: var(--text-13) serif"])

    def test_one_declaration_gives_each_of_its_kinds(self):
        self.assertEqual(css('font: 13px "PingFang SC"'), ['area.css:1: raw text size: font: 13px "PingFang SC"',
                                                           'area.css:1: raw font family: font: 13px "PingFang SC"'])

    def test_a_raw_value_in_a_keyframe_or_a_media_rule_fails(self):
        self.assertEqual(found({"area.css": "@keyframes land { 0% { background: #f1e6c8; } }\n"}),
                         ["area.css:1: raw colour: background: #f1e6c8"])
        self.assertEqual(found({"area.css": "@media (width < 900px) {\n  .row { font-size: 12px; }\n}\n"}),
                         ["area.css:2: raw text size: font-size: 12px"])

    def test_the_base_file_can_have_raw_values(self):
        self.assertEqual(found({"ui-base.css": ':root { --ink: #23221e; --font-ui: "PingFang SC"; '
                                               "--shadow-low: 0 1px 2px rgba(54, 51, 46, .04); }\n"
                                               "body { font-size: 13px; }\n"}), [])

    def test_a_raw_inline_style_fails(self):
        self.assertEqual(tsx('color: "#23221e"'), ['part.tsx:1: raw colour in an inline style: color: "#23221e"'])
        self.assertEqual(tsx("borderRadius: 6"), ["part.tsx:1: raw radius in an inline style: border-radius: 6"])
        self.assertEqual(tsx('fontSize: "13px"'), ["part.tsx:1: raw text size in an inline style: font-size: 13px"])
        self.assertEqual(tsx('boxShadow: "0 1px 2px var(--line)"'),
                         ["part.tsx:1: raw shadow in an inline style: box-shadow: 0 1px 2px var(--line)"])
        self.assertEqual(tsx("fontFamily: \"'PingFang SC'\""),
                         ["part.tsx:1: raw font family in an inline style: font-family: 'PingFang SC'"])
        self.assertEqual(found({"part.ts": 'node.style.color = "white";\n'}),
                         ['part.ts:1: raw colour in an inline style: color: "white"'])


class AccentTests(unittest.TestCase):
    def test_the_accent_outside_its_two_buttons_fails(self):
        self.assertEqual(css("background: var(--accent)", ".choice-button"),
                         ["area.css:1: --accent outside the send button and the export button: .choice-button"])
        self.assertEqual(css("color: var(--accent-hover)", ".row"),
                         ["area.css:1: --accent outside the send button and the export button: .row"])
        self.assertEqual(tsx('background: "var(--accent)"'),
                         ["part.tsx: --accent outside the send button and the export button"])

    def test_the_accent_on_its_two_buttons_passes(self):
        self.assertEqual(css("background: var(--accent)", ".composer-controls .send-button"), [])
        self.assertEqual(css("background: var(--accent-hover)", ".export-button:hover"), [])


class AcceptedFormTests(unittest.TestCase):
    def test_an_issue_number_in_a_comment_passes(self):
        self.assertEqual(found({"area.css": "/* The question has a line (#2095). */\n.row { color: var(--ink); }\n",
                                "part.tsx": "// The order of #1992 and #fff.\nexport const a = 1;\n"}), [])

    def test_white_space_and_other_words_pass(self):
        self.assertEqual(css("white-space: pre-wrap"), [])
        self.assertEqual(css("background: transparent; color: currentColor; border-color: inherit"), [])

    def test_variables_and_zero_pass(self):
        self.assertEqual(css("color: var(--ink); border: 1px solid var(--line); border-radius: var(--radius-8); "
                             "font: 500 var(--text-13)/1.9 var(--font-ui); box-shadow: var(--shadow-card); "
                             "font-family: var(--font-serif)"), [])
        self.assertEqual(css("border-radius: 0; box-shadow: none; font-size: inherit; font: inherit"), [])

    def test_a_position_in_an_inline_style_passes(self):
        self.assertEqual(tsx("left: position.x, top: position.y"), [])
        self.assertEqual(tsx('visibility: "hidden"'), [])


if __name__ == "__main__":
    unittest.main()
