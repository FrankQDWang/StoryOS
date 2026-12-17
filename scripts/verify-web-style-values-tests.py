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
    return found({"part.tsx": f"export const Part = () => <div style={{{style}}} />;\n"})


class RawValueTests(unittest.TestCase):
    def test_each_raw_colour_form_fails(self):
        for value in ("#fff", "#0002", "rgb(1, 2, 3)", "rgba(54, 51, 46, .1)", "hsl(0 0% 50%)", "white", "Red"):
            with self.subTest(value=value):
                self.assertEqual(css(f"color: {value}"), [f"area.css:1: raw colour: color: {value}"])
        self.assertEqual(css("background: linear-gradient(transparent, #fff)"),
                         ["area.css:1: raw colour: background: linear-gradient(transparent, #fff)"])
        self.assertEqual(css("border-left: 1px solid gray"), ["area.css:1: raw colour: border-left: 1px solid gray"])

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
                         ["area.css:1: raw text size or font family: font: 600 14px/1.6 var(--font-ui)"])

    def test_a_raw_shadow_fails(self):
        self.assertEqual(css("box-shadow: 0 4px 16px var(--line)"),
                         ["area.css:1: raw shadow: box-shadow: 0 4px 16px var(--line)"])
        self.assertEqual(css("filter: drop-shadow(0 1px 2px var(--line))"),
                         ["area.css:1: raw shadow: filter: drop-shadow(0 1px 2px var(--line))"])

    def test_a_raw_font_family_fails(self):
        self.assertEqual(css('font-family: "PingFang SC", sans-serif'),
                         ['area.css:1: raw font family: font-family: "PingFang SC", sans-serif'])
        self.assertEqual(css("font: var(--text-13) serif"),
                         ["area.css:1: raw text size or font family: font: var(--text-13) serif"])

    def test_a_fallback_of_a_variable_fails(self):
        self.assertEqual(css("font-size: var(--x, 19px)"), ["area.css:1: raw var() fallback: font-size: var(--x, 19px)",
                                                            "area.css:1: raw text size: font-size: var(--x, 19px)"])
        self.assertEqual(css("padding: var(--gap, 4px)"), ["area.css:1: raw var() fallback: padding: var(--gap, 4px)"])

    def test_a_custom_property_outside_the_base_file_fails(self):
        self.assertEqual(css("--paper: 19px"), ["area.css:1: raw custom property: --paper: 19px"])
        self.assertEqual(css("--assistant-rail-width: 44px"), [])

    def test_an_unquoted_font_family_fails(self):
        self.assertEqual(css("font-family: Georgia"), ["area.css:1: raw font family: font-family: Georgia"])

    def test_a_raw_value_in_a_nested_keyframe_or_media_rule_fails(self):
        self.assertEqual(found({"area.css": ".row {\n  color: var(--ink);\n  .cell { color: #fff; }\n}\n"}),
                         ["area.css:3: raw colour: color: #fff"])
        self.assertEqual(found({"area.css": "@keyframes land { 0% { background: #f1e6c8; } }\n"}),
                         ["area.css:1: raw colour: background: #f1e6c8"])
        self.assertEqual(found({"area.css": "@media (width < 900px) {\n  .row { font-size: 12px; }\n}\n"}),
                         ["area.css:2: raw text size: font-size: 12px"])

    def test_the_base_file_can_have_raw_values(self):
        self.assertEqual(found({"ui-base.css": ':root { --ink: #23221e; --font-ui: "PingFang SC"; '
                                               "--shadow-low: 0 1px 2px rgba(54, 51, 46, .04); }\n"
                                               "body { font-size: 13px; }\n"}), [])


class AccentTests(unittest.TestCase):
    def test_the_accent_outside_its_two_buttons_fails(self):
        self.assertEqual(css("background: var(--accent)", ".choice-button"),
                         ["area.css:1: --accent outside the send button and the export button: .choice-button"])
        self.assertEqual(css("color: var(--accent-hover)", ".row"),
                         ["area.css:1: --accent outside the send button and the export button: .row"])

    def test_the_accent_with_spaces_in_the_variable_fails(self):
        self.assertEqual(css("background: var( --accent )", ".row"),
                         ["area.css:1: --accent outside the send button and the export button: .row"])

    def test_the_accent_on_a_selector_list_with_another_control_fails(self):
        self.assertEqual(css("background: var(--accent)", ".send-button, .choice-button"),
                         ["area.css:1: --accent outside the send button and the export button: "
                          ".send-button, .choice-button"])

    def test_the_accent_on_a_longer_class_or_a_child_fails(self):
        for selector in (".send-button-label", ".send-button svg"):
            with self.subTest(selector=selector):
                self.assertEqual(css("color: var(--accent)", selector),
                                 [f"area.css:1: --accent outside the send button and the export button: {selector}"])

    def test_the_accent_in_a_script_fails(self):
        self.assertEqual(tsx('{ background: "var(--accent)" }'),
                         ["part.tsx: --accent outside the send button and the export button",
                          "part.tsx:1: inline style sets background"])

    def test_the_accent_on_its_two_buttons_passes(self):
        self.assertEqual(css("background: var(--accent)", ".composer-controls .send-button:hover:not(:disabled)"), [])
        self.assertEqual(css("background: var(--accent-hover)", ".send-button, .export-button:hover"), [])


class InlineStyleTests(unittest.TestCase):
    def test_an_inline_style_that_is_no_place_or_size_fails(self):
        for style, name in (('{ color: "#23221e" }', "color"), ("{ borderRadius: 6 }", "borderRadius"),
                            ('{ fontSize: "13px" }', "fontSize"), ('{ "box-shadow": "none" }', "box-shadow")):
            with self.subTest(style=style):
                self.assertEqual(tsx(style), [f"part.tsx:1: inline style sets {name}"])

    def test_a_conditional_inline_style_fails(self):
        self.assertEqual(tsx('open ? { left: 1, color: "red" } : undefined'), ["part.tsx:1: inline style sets color"])

    def test_a_style_property_of_a_node_fails(self):
        self.assertEqual(found({"part.ts": 'node.style.color = "white";\nnode.style.setProperty("font-size", "1px");\n'
                                           'node.style.cssText = "top: 0";\n'}),
                         ["part.ts:1: inline style sets color", "part.ts:2: inline style sets font-size",
                          "part.ts:3: inline style sets cssText"])

    def test_a_name_after_a_value_with_a_comma_or_a_semicolon_fails(self):
        self.assertEqual(tsx('{ transform: "translate(1px, 2px)", width: "calc(1px; 2px)", color: "red" }'),
                         ["part.tsx:1: inline style sets color"])

    def test_a_comment_in_an_inline_style_passes(self):
        self.assertEqual(tsx("{ left: 1, /* the color: red of the sample */ top: 2 } // color: blue"), [])

    def test_an_empty_inline_style_passes(self):
        self.assertEqual(tsx("{}"), [])

    def test_a_place_a_size_or_the_visibility_passes(self):
        self.assertEqual(tsx("{ left: position.x, top: position.y }"), [])
        self.assertEqual(tsx('height === undefined ? { visibility: "hidden" } : place(anchor)'), [])
        self.assertEqual(found({"part.ts": "node.style.width = `${size}px`;\nif (node.style.top == \"0\") {}\n"}), [])


class AcceptedFormTests(unittest.TestCase):
    def test_an_issue_number_in_a_comment_passes(self):
        self.assertEqual(found({"area.css": "/* The question has a line (#2095). */\n.row { color: var(--ink); }\n",
                                "part.tsx": "// The order of #1992 and #fff.\nexport const a = 1;\n"}), [])

    def test_white_space_and_words_with_no_colour_pass(self):
        self.assertEqual(css("white-space: pre-wrap"), [])
        self.assertEqual(css("background: transparent; color: currentColor; border-color: inherit; "
                             "border-left: 3px solid var(--line); text-decoration: underline"), [])

    def test_variables_zero_and_keywords_pass(self):
        self.assertEqual(css("color: var(--ink); border-radius: var(--radius-8); font-size: var(--text-13); "
                             "font: 500 var(--text-13)/1.9 var(--font-ui); font-family: var(--font-serif)"), [])
        self.assertEqual(css("border-radius: 0; box-shadow: none; font-size: inherit; font: inherit"), [])

    def test_shadows_from_two_variables_and_inherit_pass(self):
        self.assertEqual(css("box-shadow: var(--shadow-low), var(--shadow-menu)"), [])
        self.assertEqual(css("box-shadow: inherit"), [])


if __name__ == "__main__":
    unittest.main()
