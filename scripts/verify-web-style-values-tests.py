#!/usr/bin/env python3
"""Tests of scripts/verify-web-style-values.py (issues 2316, 2343, 2345, and 2355), on source directories that the tests write.

make check-full runs these tests, and make check runs them for a change of the script."""

import importlib.util
from pathlib import Path
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parent / "verify-web-style-values.py"
SPEC = importlib.util.spec_from_file_location("verify_web_style_values", SCRIPT)
guard = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(guard)


def found(files: dict[str, str]) -> list[str]:
    """The problem of each refused line: its place and its first sentence, without what to do."""
    with tempfile.TemporaryDirectory() as directory:
        for name, text in files.items():
            (Path(directory) / name).write_text(text, encoding="utf-8")
        return [failure.split(". ")[0] for failure in guard.check(Path(directory))]


def css(declaration: str, selector: str = ".row") -> list[str]:
    return found({"area.css": f"{selector} {{ {declaration}; }}\n"})


def tsx(style: str) -> list[str]:
    return found({"part.tsx": f"export const Part = () => <div style={{{style}}} />;\n"})


def raw(declaration: str, group: str) -> str:
    return f"area.css:1: `{declaration}` has a raw {group}"


class RawValueTests(unittest.TestCase):
    def test_each_raw_colour_form_fails(self):
        for value in ("#fff", "#0002", "rgb(1, 2, 3)", "rgba(54, 51, 46, .1)", "hsl(0 0% 50%)", "white", "Red"):
            with self.subTest(value=value):
                self.assertEqual(css(f"color: {value}"), [raw(f"color: {value}", "colour")])
        for declaration in ("background: linear-gradient(transparent, #fff)", "border-left: 1px solid gray"):
            with self.subTest(declaration=declaration):
                self.assertEqual(css(declaration), [raw(declaration, "colour")])

    def test_a_raw_radius_fails(self):
        for declaration in ("border-radius: 6px", "border-radius: 50%", "border-radius: 0 8px",
                            "border-top-left-radius: 4px"):
            with self.subTest(declaration=declaration):
                self.assertEqual(css(declaration), [raw(declaration, "radius")])

    def test_a_raw_text_size_fails(self):
        for value in ("13px", "1.2em", "clamp(27px, 2.1vw, 32px)", "small"):
            with self.subTest(value=value):
                self.assertEqual(css(f"font-size: {value}"), [raw(f"font-size: {value}", "text size")])
        self.assertEqual(css("font: 600 14px/1.6 var(--font-ui)"),
                         [raw("font: 600 14px/1.6 var(--font-ui)", "text size or font")])

    def test_a_raw_shadow_fails(self):
        self.assertEqual(css("box-shadow: 0 4px 16px var(--line)"),
                         [raw("box-shadow: 0 4px 16px var(--line)", "shadow"),
                          "area.css:1: `--line` is a colour, and `box-shadow` takes a shadow"])
        self.assertEqual(css("filter: drop-shadow(0 1px 2px var(--line))"),
                         [raw("filter: drop-shadow(0 1px 2px var(--line))", "shadow"),
                          "area.css:1: `--line` is a colour, and `filter` takes a layout size"])

    def test_a_raw_font_family_fails(self):
        for declaration in ('font-family: "PingFang SC", sans-serif', "font-family: Georgia"):
            with self.subTest(declaration=declaration):
                self.assertEqual(css(declaration), [raw(declaration, "font")])
        self.assertEqual(css("font: var(--text-13) serif"), [raw("font: var(--text-13) serif", "text size or font")])

    def test_a_fallback_of_a_variable_fails(self):
        self.assertEqual(css("font-size: var(--x, 19px)"), [raw("font-size: var(--x, 19px)", "text size"),
                                                            "area.css:1: `font-size: var(--x, 19px)` has a var() "
                                                            "fallback"])
        self.assertEqual(css("padding: var(--gap, 4px)"), ["area.css:1: `padding: var(--gap, 4px)` has a var() "
                                                           "fallback"])

    def test_a_custom_property_outside_the_root_rule_of_the_base_file_fails(self):
        self.assertEqual(css("--paper: 19px"), ["area.css:1: `--paper: 19px` makes a new custom property"])
        self.assertEqual(css("--tree-width: 44px"), [])

    def test_a_raw_value_in_a_nested_keyframe_or_media_rule_fails(self):
        self.assertEqual(found({"area.css": ".row {\n  color: var(--ink);\n  .cell { color: #fff; }\n}\n"}),
                         ["area.css:3: `color: #fff` has a raw colour"])
        self.assertEqual(found({"area.css": "@keyframes land { 0% { background: #f1e6c8; } }\n"}),
                         ["area.css:1: `background: #f1e6c8` has a raw colour"])
        self.assertEqual(found({"area.css": "@media (width < 900px) {\n  .row { font-size: 12px; }\n}\n"}),
                         ["area.css:2: `font-size: 12px` has a raw text size"])

    def test_the_root_rule_of_the_base_file_can_have_raw_values(self):
        self.assertEqual(found({"ui-base.css": ':root { --ink: #23221e; --font-ui: "PingFang SC"; '
                                               "--shadow-low: 0 1px 2px rgba(54, 51, 46, .04); }\n"}), [])


class AccentTests(unittest.TestCase):
    def test_the_accent_outside_its_places_fails(self):
        for declaration, selector in (("background: var(--accent)", ".choice-button"),
                                      ("color: var(--accent-hover)", ".row"),
                                      ("background: var( --accent )", ".row"),
                                      ("background: var(--accent)", ".send-button, .choice-button"),
                                      ("color: var(--accent)", ".send-button-label"),
                                      ("color: var(--accent)", ".send-button svg")):
            with self.subTest(declaration=declaration, selector=selector):
                self.assertEqual(css(declaration, selector), [
                    f"area.css:1: `--accent` is only for the send button, the export button, 回到底部, and the "
                    f"ink of a look, and `{selector}` is another place"])

    def test_the_accent_in_a_script_fails(self):
        self.assertEqual(tsx('{ background: "var(--accent)" }'), [
            "part.tsx: `--accent` is only for the send button, the export button, 回到底部, and the ink of a look, in CSS",
            "part.tsx:1: An inline style sets `background`"])

    def test_the_accent_on_its_places_passes(self):
        self.assertEqual(css("background: var(--accent)", ".composer-controls .send-button:hover:not(:disabled)"), [])
        self.assertEqual(css("background: var(--accent-hover)", ".send-button, .export-button:hover"), [])
        self.assertEqual(css("color: var(--accent)", ".look-accent"), [])
        self.assertEqual(css("color: var(--accent)", ".assistant-to-end"), [])


class InlineStyleTests(unittest.TestCase):
    def test_an_inline_style_that_is_no_place_or_size_fails(self):
        for style, name in (('{ color: "#23221e" }', "color"), ("{ borderRadius: 6 }", "borderRadius"),
                            ('{ fontSize: "13px" }', "fontSize"), ('{ "box-shadow": "none" }', "box-shadow"),
                            ('open ? { left: 1, color: "red" } : undefined', "color"),
                            ('{ transform: "translate(1px, 2px)", width: "calc(1px; 2px)", color: "red" }', "color")):
            with self.subTest(style=style):
                self.assertEqual(tsx(style), [f"part.tsx:1: An inline style sets `{name}`"])

    def test_a_style_property_of_a_node_fails(self):
        self.assertEqual(found({"part.ts": 'node.style.color = "white";\nnode.style.setProperty("font-size", "1px");\n'
                                           'node.style.cssText = "top: 0";\n'}),
                         ["part.ts:1: An inline style sets `color`", "part.ts:2: `setProperty` sets `font-size`",
                          "part.ts:3: An inline style sets `cssText`"])

    def test_a_comment_or_an_empty_object_in_an_inline_style_passes(self):
        self.assertEqual(tsx("{ left: 1, /* the color: red of the sample */ top: 2 } // color: blue"), [])
        self.assertEqual(tsx("{}"), [])


class WayAroundTests(unittest.TestCase):
    """The ways around the guard of issue 2345, finding 1, and of the cross review of PR 2349."""

    def test_the_accent_in_capitals_fails(self):
        self.assertEqual(css("background: VAR(--accent)", ".row"), [
            "area.css:1: `--accent` is only for the send button, the export button, 回到底部, and the ink of a look, and `.row` is "
            "another place"])

    def test_a_layout_variable_with_a_colour_fails(self):
        self.assertEqual(css("--tree-width: red"),
                         ["area.css:1: `--tree-width: red` gives a layout size a value that is no length"])
        self.assertEqual(css("color: var(--tree-width)"),
                         ["area.css:1: `--tree-width` is a layout size, and `color` takes a colour"])

    def test_a_colour_in_a_text_stroke_a_border_image_or_a_filter_fails(self):
        for declaration, problem in (("-webkit-text-stroke: 1px red", "has a raw colour"),
                                     ("border-image: linear-gradient(red, blue) 1", "has a raw colour"),
                                     ("filter: brightness(.8)", "changes the colours with a filter"),
                                     ("backdrop-filter: blur(4px)", "changes the colours with a filter")):
            with self.subTest(declaration=declaration):
                self.assertEqual(css(declaration), [f"area.css:1: `{declaration}` {problem}"])

    def test_a_variable_of_another_group_fails(self):
        for declaration, variable, group, allowed in (
                ("border-radius: var(--text-17)", "--text-17", "text size", "radius"),
                ("font-size: var(--radius-8)", "--radius-8", "radius", "text size"),
                ("color: var(--shadow-low)", "--shadow-low", "shadow", "colour"),
                ("box-shadow: var(--ink)", "--ink", "colour", "shadow"),
                ("padding: var(--muted)", "--muted", "colour", "layout size")):
            with self.subTest(declaration=declaration):
                self.assertEqual(css(declaration), [f"area.css:1: `{variable}` is a {group}, and "
                                                    f"`{declaration.split(':')[0]}` takes a {allowed}"])

    def test_a_variable_that_no_table_has_fails(self):
        for declaration, variable in (("color: var(--typo)", "--typo"), ("gap: var(--space-8)", "--space-8")):
            with self.subTest(declaration=declaration):
                self.assertEqual(css(declaration), [f"area.css:1: `{variable}` is in no table of "
                                                    "docs/design/ui-standards.md and is no layout size"])

    def test_a_value_in_another_rule_of_the_base_file_fails(self):
        self.assertEqual(found({"ui-base.css": ":root { --ink: #23221e; }\nbody { --glow: #ff00aa; color: #fff; }\n"
                                               ".row { color: var(--glow); }\n"}),
                         ["ui-base.css:2: `--glow: #ff00aa` makes a new custom property",
                          "ui-base.css:2: `color: #fff` has a raw colour",
                          "ui-base.css:3: `--glow` is in no table of docs/design/ui-standards.md and is no layout size"])

    def test_a_variable_of_ui_base_css_that_is_in_no_table_of_the_standard_fails(self):
        for rule, line, name in ((":root {", 1, "the :root rule"), ('[data-look="ink"] {', 3, "the rule of `ink`"),
                                 ('[data-look="sepia"] {', 4, "the rule of `sepia`")):
            with self.subTest(rule=rule):
                base = BASE.replace(rule, f"{rule} --glow: #ff00aa;") if rule in BASE else f"{BASE}{rule} --glow: #ff00aa; }}"
                self.assertEqual(guard.check_base(base, STANDARD), [
                    f"apps/web/src/ui-base.css:{line}: --glow of {name} is in no table of docs/design/ui-standards.md, "
                    '"Base values": add it there, or remove it here'])

    def test_a_value_of_ui_base_css_that_differs_from_the_standard_fails(self):
        for value, row, line, name, rule in (("#23221e", 5, 2, "--ink", "the rule of `paper`"),
                                             ("#e4e1da", 5, 3, "--ink", "the rule of `ink`"),
                                             ("4px", 9, 1, "--radius-4", "the :root rule")):
            with self.subTest(value=value):
                wrong = "#000" if value.startswith("#") else "5px"
                self.assertEqual(guard.check_base(BASE.replace(value, wrong), STANDARD), [
                    f"docs/design/ui-standards.md:{row}: {name} is `{value}`, but apps/web/src/ui-base.css:{line} has "
                    f"`{wrong}` in {rule}: change the one that is wrong"])

    def test_a_look_that_is_not_complete_fails(self):
        self.assertEqual(guard.check_base(BASE, STANDARD), [])
        self.assertEqual(guard.check_base(BASE.replace(" --ink: #e4e1da;", ""), STANDARD), [
            "docs/design/ui-standards.md:5: --ink is not in the rule of `ink` of apps/web/src/ui-base.css: add "
            "it there, or remove the value"])
        self.assertEqual(guard.check_base(BASE.replace(" color-scheme: dark;", ""), STANDARD), [
            "apps/web/src/ui-base.css: the rule of `ink` has no `color-scheme`. Add `light` for a day look, or "
            "`dark` for a night look."])
        only = "| Group | Variable | 纸 `paper` | Use |\n| --- | --- | --- | --- |\n| Text | `--caret` | `#fff` | Caret |\n"
        self.assertEqual(guard.check_base(BASE.replace("--ink: #23221e;", "--ink: #23221e; --caret: #fff;"),
                                          STANDARD.replace("## Common", f"{only}\n## Common")), [
            "docs/design/ui-standards.md: --caret has no value for `ink`. Add it to the table and to "
            "apps/web/src/ui-base.css."])

    def test_a_font_has_the_value_of_its_column_and_needs_no_color_scheme(self):
        fonts = "| Group | Variable | 宋 `song` | 黑 `hei` | Use |\n| --- | --- | --- | --- | --- |\n" \
                "| Font | `--font-serif` | `serif` | `sans-serif` | Titles |\n"
        base = f'{BASE}:root, [data-font="song"] {{ --font-serif: serif; }}\n[data-font="hei"] {{ --font-serif: sans-serif; }}\n'
        standard = STANDARD.replace("## Common", f"{fonts}\n## Common")
        self.assertEqual(guard.check_base(base, standard), [])
        row = standard.split("\n").index("| Font | `--font-serif` | `serif` | `sans-serif` | Titles |") + 1
        self.assertEqual(guard.check_base(base.replace(": sans-serif", ": serif"), standard), [
            f"docs/design/ui-standards.md:{row}: --font-serif is `sans-serif`, but apps/web/src/ui-base.css:"
            f"{base.count(chr(10))} has `serif` in the rule of `hei`: change the one that is wrong"])
        self.assertEqual(guard.check_base(base.replace('data-font="hei"', 'data-look="hei"'), standard), [
            f"apps/web/src/ui-base.css:{base.count(chr(10))}: `--font-serif` of the rule of `hei` has the wrong attribute. "
            "Use `data-font`, the one of its table."])

    def test_a_look_can_change_a_value_of_the_root_rule(self):
        only = "| Group | Variable | 纸 `paper` | Use |\n| --- | --- | --- | --- |\n| Radius | `--radius-4` | `0` | Mark |\n"
        self.assertEqual(guard.check_base(BASE.replace("--ink: #23221e;", "--ink: #23221e; --radius-4: 0;"),
                                          STANDARD.replace("## Common", f"{only}\n## Common")), [])

    def test_a_colour_of_a_look_that_is_not_one_colour_value_fails(self):
        for value in ("white", "var(--muted)", "light-dark(#fff, #000)", "#fff #000"):
            with self.subTest(value=value):
                self.assertEqual(guard.check_base(BASE.replace("#23221e", value), STANDARD.replace("#23221e", value)), [
                    f"apps/web/src/ui-base.css:2: `--ink: {value}` is not one colour value. Give the colour of this look."])

    def test_a_colour_with_only_one_value_fails(self):
        standard = "## Base values\n\n| Group | Variable | Value | Use |\n| --- | --- | --- | --- |\n" \
                   "| Scrim | `--scrim` | `{ink}` | Card |\n| Shadow | `--shadow-low` | `{shadow}` | Composer |\n\n" \
                   "## Common parts\n"
        two = {"ink": "light-dark(#fff, #000)",
               "shadow": "0 1px 2px light-dark(rgba(0, 0, 0, .1), rgba(0, 0, 0, .2)), inset 0 1px light-dark(#fff, #000)"}
        for name, value in (("ink", "#23221e"), ("ink", "white"), ("ink", "light-dark(#23221e)"),
                            ("ink", "light-dark(#23221e, )"), ("ink", "var(--muted)"),
                            ("ink", "light-dark(var(--muted), #000)"), ("ink", "light-dark(#fff, #000) #000"),
                            ("ink", "light-dark(#fff, #000), light-dark(#fff, #000)"),
                            ("shadow", "0 1px 2px rgba(0, 0, 0, .1)"), ("shadow", "0 1px 2px var(--ink)"),
                            ("shadow", f"{two['shadow']}, 0 0 0 1px #0002"), ("shadow", f"0 1px 2px, {two['shadow']}"),
                            ("shadow", f"{two['shadow']} light-dark(#fff, #000)")):
            with self.subTest(value=value):
                now = {**two, name: value}
                failures = guard.check_base(f":root {{ --scrim: {now['ink']}; --shadow-low: {now['shadow']}; }}\n",
                                            standard.format(**now))
                variable = {"ink": "--scrim", "shadow": "--shadow-low"}[name]
                self.assertEqual([failure.split(". ")[0] for failure in failures],
                                 [f"apps/web/src/ui-base.css:1: `{variable}: {value}` does not have two values for each "
                                  "colour"])
                self.assertRegex(failures[0], REMEDY)
        self.assertEqual(guard.check_base(f":root {{ --scrim: {two['ink']}; --shadow-low: {two['shadow']}; }}\n",
                                          standard.format(**two)), [])

    def test_another_file_that_asks_which_colours_show_fails(self):
        for name, text in (("area.css", "@media (prefers-color-scheme: dark) { .row { margin: 0; } }\n"),
                           ("area.css", ".row { color-scheme: dark; }\n"),
                           ("part.ts", 'const dark = matchMedia("(prefers-color-scheme: dark)").matches;\n'),
                           ("index.html", '<meta name="color-scheme" content="light dark">\n')):
            with self.subTest(text=text):
                self.assertEqual(found({name: text}), [f"{name}:1: `color-scheme` is only for ui-base.css"])
        for name in ("data-look", "data-font", "data-text-size"):
            self.assertEqual(found({"area.css": f'html[{name}="ink"] .row {{ margin: 0; }}\n'}),
                             [f"area.css:1: `{name}` is only for ui-base.css"])
        self.assertEqual(css("color: light-dark(var(--ink), var(--muted))"),
                         [raw("color: light-dark(var(--ink), var(--muted))", "colour")])
        self.assertEqual(found({"ui-base.css": '[data-look="ink"] { color-scheme: dark; --ink: #fff; }\n',
                                "appearance.ts": 'matchMedia("(prefers-color-scheme: dark)");\n',
                                "part.ts": "// The color-scheme of the page.\n"}), [])

    def test_the_groups_come_from_the_tables_of_the_standard(self):
        standard = STANDARD.replace("\n\n## Common", "\n| | `--round` | `50%` | Mark |\n\n## Common")
        self.assertEqual(guard.read_groups(standard), {"--ink": "colour", "--radius-4": "radius", "--round": "radius",
                                                       **{name: "layout size" for name in guard.LAYOUT_PROPERTIES}})

    def test_an_svg_colour_in_tsx_fails(self):
        for attribute in ('fill="#fff"', "stroke={tone}", 'color="red"', 'fill = "#fff"', 'fill={on ? "red" : "none"}'):
            with self.subTest(attribute=attribute):
                self.assertEqual(found({"part.tsx": f"export const A = () => <path {attribute} />;\n"}),
                                 [f"part.tsx:1: The SVG colour `{attribute.replace(' = ', '=')}` is no `none` or "
                                  "`currentColor`"])
        self.assertEqual(found({"part.ts": 'path.setAttribute("fill", "#f00");\npath.setAttribute("stroke", tone);\n'}),
                         ["part.ts:1: The SVG colour `fill` is no `none` or `currentColor`",
                          "part.ts:2: The SVG colour `stroke` is no `none` or `currentColor`"])

    def test_a_style_attribute_in_another_form_fails(self):
        with self.subTest(style="style = {{ color }}"):
            self.assertEqual(found({"part.tsx": 'export const A = () => <div style = {{ color: "red" }} />;\n'}),
                             ["part.tsx:1: An inline style sets `color`"])
        for style, name in (("{ color }", "color"), ("{ ...look, left: 1 }", "...look"), ("{ [name]: 1 }", "[name]"),
                            ('{ "color": "red" }', "color")):
            with self.subTest(style=style):
                self.assertEqual(tsx(style), [f"part.tsx:1: An inline style sets `{name}`"])
        for style in ("look", "place(anchor)"):
            with self.subTest(style=style):
                self.assertEqual(tsx(style), [f"part.tsx:1: `style={{{style}}}` is no literal place"])

    def test_a_place_function_with_another_return_type_fails(self):
        for returned in ("{ left: number } & CSSProperties", '{ "left": number; color: string }', "Place",
                         "{ left: number; color: string }"):
            with self.subTest(returned=returned):
                self.assertEqual(found({"part.tsx": f"function at(a: A): {returned} {{ return a; }}\n"
                                                    "export const B = () => <i style={at(a)} />;\n"}),
                                 ["part.tsx:2: `style={at(a)}` is no literal place"])

    def test_a_node_style_in_another_form_fails(self):
        for code, failure in (("const look = node.style;", "`style;` is a style in another form"),
                              ("const { style } = node;", "`style } = node;` is a style in another form"),
                              ('Object.assign(node.style, { color: "red" });',
                               '`style, { color: "red" });` is a style in another form'),
                              ('node.style.setProperty(name, "red");', "`setProperty` sets `a name that is not written`"),
                              ('node.style.setProperty("color", "red");', "`setProperty` sets `color`"),
                              ('node.attributeStyleMap.set("color", "red");',
                               "`attributeStyleMap` makes a style in script")):
            with self.subTest(code=code):
                self.assertEqual(found({"part.ts": f"{code}\n"}), [f"part.ts:1: {failure}"])

    def test_a_string_that_names_a_style_fails(self):
        for code, string in (('node["style"] = "color: red";', '"style"'),
                             ('node.setAttribute("style", "color: red");', '"style"'),
                             ('document.createElement("style");', '"style"'),
                             ('Decoration.node(0, 1, { "style": "display: none" });', '"style"'),
                             ("host.innerHTML = '<p style=\"color: red\">a</p>';", "'<p style=\"color: red\">a</p>'"),
                             ("host.innerHTML = `<style>p { color: red; }</style>`;",
                              "`<style>p { color: red; }</style>`")):
            with self.subTest(code=code):
                self.assertEqual(found({"part.ts": f"{code}\n"}), [f"part.ts:1: The string {string} names a style"])

    def test_a_style_sheet_in_script_fails(self):
        for name in ("CSSStyleSheet", "insertRule", "replaceSync", "adoptedStyleSheets"):
            with self.subTest(name=name):
                self.assertEqual(found({"part.ts": f"sheet.{name};\n"}), [f"part.ts:1: `{name}` makes a style in script"])

    def test_a_style_in_html_fails(self):
        for html in ('<div style="color: red"></div>', "<style>p { color: red; }</style>"):
            with self.subTest(html=html):
                self.assertEqual(found({"index.html": f"{html}\n"}), ["index.html:1: An HTML file has a style"])

    def test_the_accent_on_its_places_in_a_selector_with_brackets_passes(self):
        self.assertEqual(css("background: var(--accent)", ".bar :is(.send-button, .export-button)"), [])
        self.assertEqual(css("background: var(--accent)", ".bar :is(.send-button:not(:disabled), .export-button)"), [])

    def test_an_opacity_that_is_not_0_or_1_fails(self):
        for value in (".4", "0.6", "72%", "var(--faint)"):
            with self.subTest(value=value):
                self.assertIn(f"area.css:1: `opacity: {value}` gives a part opacity", css(f"opacity: {value}"))
        self.assertEqual(found({"area.css": "@keyframes fade { from { opacity: .5; } }\n"}),
                         ["area.css:1: `opacity: .5` gives a part opacity"])
        for name in ("fill-opacity", "stroke-opacity"):
            with self.subTest(name=name):
                self.assertEqual(css(f"{name}: .5"), [f"area.css:1: `{name}: .5` gives a part opacity"])

    def test_an_opacity_in_the_root_rule_of_the_base_file_fails(self):
        self.assertEqual(found({"ui-base.css": ":root { --ink: #222; opacity: .5; }\n"}),
                         ["ui-base.css:1: `opacity: .5` gives a part opacity"])


STANDARD = "## Base values\n\n| Group | Variable | 纸 `paper` | 墨 `ink` | Use |\n| --- | --- | --- | --- | --- |\n" \
           "| Text | `--ink` | `#23221e` | `#e4e1da` | Titles |\n\n" \
           "| Group | Variable | Value | Use |\n| --- | --- | --- | --- |\n" \
           "| Radius | `--radius-4` | `4px` | Mark |\n\n## Common parts\n"
BASE = ':root { --radius-4: 4px; }\n' \
       ':root, [data-look="paper"] { color-scheme: light; --ink: #23221e; }\n' \
       '[data-look="ink"] { color-scheme: dark; --ink: #e4e1da; }\n'
REMEDY = r"\. (Use|Give|Set|Put|Remove|Add|Write) "


class GeneralRuleTests(unittest.TestCase):
    """The general rules of issue 2355, each with the lines that the coordinator found."""

    def test_a_property_with_a_vendor_prefix_has_the_check_of_its_property(self):
        for declaration, group in (("-webkit-box-shadow: 0 0 2px red", "shadow"),
                                   ("-webkit-border-radius: 3px", "radius"), ("-moz-border-radius: 3px", "radius"),
                                   ("-webkit-text-fill-color: #fff", "colour"), ("-webkit-font-size: 12px", "text size")):
            with self.subTest(declaration=declaration):
                self.assertEqual(css(declaration), [raw(declaration, group)])
        self.assertEqual(css("-webkit-line-clamp: 3; -webkit-box-orient: vertical; display: -webkit-box; "
                             "-webkit-box-shadow: var(--shadow-low)"), [])

    def test_a_base_rule_has_only_the_variables_of_the_tables_each_one_time(self):
        for rule, line, name in ((":root {", 1, "the :root rule"), ('[data-look="ink"] {', 3, "the rule of `ink`")):
            with self.subTest(rule=rule):
                variable = "--radius-4: 4px" if line == 1 else "--ink: #e4e1da"
                failures = guard.check_base(BASE.replace(rule, f"{rule} {variable}; filter: grayscale(1);"), STANDARD)
                self.assertEqual([failure.split(". ")[0] for failure in failures], [
                    f"apps/web/src/ui-base.css:{line}: `filter: grayscale(1)` is in {name}, which has only the variables "
                    "of the tables",
                    f"apps/web/src/ui-base.css:{line}: `{variable.split(':')[0]}` is in {name} a second time"])
                for failure in failures:
                    self.assertRegex(failure, REMEDY)
        self.assertEqual(guard.check_base(f"{BASE}body {{ margin: 0; }}\n", STANDARD), [])

    def test_a_string_in_a_script_is_no_colour_value(self):
        for value in ('"#ff0000"', "'#fff'", '"rgb(1, 2, 3)"', '"rgba(0,0,0,.2)"', '"hsl(0 0% 50%)"', '"1px solid #ccc"',
                      '"color-mix(in srgb, red, blue)"', '"linear-gradient(#fff, #000)"', '"(#123"'):
            with self.subTest(value=value):
                self.assertEqual(found({"part.ts": f"const tone = {value};\n"}),
                                 [f"part.ts:1: The string {value} is a colour value"])
        # A string in the `${…}` of a template is a string of its own.
        template = '`${on ? "#ff0000" : "#fff"}`'
        self.assertEqual(found({"part.ts": f"const tone = {template};\n"}),
                         ['part.ts:1: The string "#ff0000" is a colour value',
                          'part.ts:1: The string "#fff" is a colour value'])
        failure = guard.check_script("part.ts", 'const tone = "#ff0000";\n')[0]
        self.assertRegex(failure, REMEDY)
        self.assertEqual(found({"part.ts": 'const issue = "(#2166)";\nconst id = "#section";\n'
                                           'const label = "red";\nconst path = "M0 0";\nconst tone = `#${hex}`;\n'
                                           'const name = `${kind}-${"(#12)"}`;\n'}), [])

    def test_an_svg_colour_is_none_or_current_colour_also_as_a_key_of_an_object(self):
        for line, shown in (('const line = { fill: "none", stroke: "red" };', 'stroke: "red"'),
                            ("const line = {\n  stroke: tone,\n};", "stroke: tone"),
                            ("const a = { 'fill': on ? \"none\" : \"#fff\" };", 'fill: on ? "none" : "#fff"')):
            with self.subTest(line=line):
                self.assertEqual(found({"ui-symbols-dom.ts": line + "\n"}),
                                 [f"ui-symbols-dom.ts:{1 + line.count(chr(10)) // 2}: The SVG colour `{shown}` is no "
                                  "`none` or `currentColor`"])
        self.assertEqual(found({"part.tsx": "export const A = () => <path fill={on ? 'none' : 'currentColor'} "
                                            "stroke=\"currentColor\" />;\n",
                                "part.ts": 'const line = { fill: "none", stroke: "currentColor" };\n'
                                           'node.setAttribute("fill", "none");\nconst k = on ? fill : stroke;\n'}), [])

    def test_an_svg_opacity_is_0_or_1_as_a_number_or_a_string(self):
        for attribute in ("opacity={0.3}", "fillOpacity={0.3}", 'strokeOpacity=".5"', "stopOpacity={on ? 1 : .4}",
                          "floodOpacity={level}", 'fill-opacity="0.3"'):
            with self.subTest(attribute=attribute):
                failures = found({"part.tsx": f"export const A = () => <path {attribute} />;\n"})
                self.assertEqual(failures, [f"part.tsx:1: The SVG opacity `{attribute}` is no 0 or 1"])
        for key in ("opacity: 0.3", "strokeOpacity: 0.3", '"fill-opacity": ".3"'):
            with self.subTest(key=key):
                self.assertEqual(len(found({"ui-symbols-dom.ts": f"const line = {{ {key} }};\n"})), 1)
        self.assertEqual(found({"part.ts": 'path.setAttribute("fill-opacity", ".3");\n'}),
                         ['part.ts:1: The SVG opacity `fill-opacity` is no 0 or 1'])
        self.assertRegex(guard.check_script("part.tsx", "export const A = () => <path opacity={0.3} />;\n")[0], REMEDY)
        self.assertEqual(found({"part.tsx": 'export const A = () => <path opacity={0} fillOpacity="1" '
                                            'strokeOpacity={on ? 1 : 0} fill-opacity="0" />;\n'
                                            'export const B = () => <path opacity={"1"} />;\n',
                                "part.ts": 'path.setAttribute("opacity", "0");\npath.setAttribute("opacity", 1);\n'
                                           "const line = { opacity: 1, strokeOpacity: \"0\" };\n"}), [])


class MessageTests(unittest.TestCase):
    def test_each_message_says_what_to_do(self):
        failures = guard.check_css("area.css", ".row { color: #fff; font-size: var(--x, 2px); --a: 1px; "
                                               "--tree-width: red; filter: blur(1px); color: var(--typo); opacity: .4; "
                                               "gap: var(--ink); color: var(--accent); }\n",
                                   {"--ink": "colour", "--accent": "colour"})
        failures += guard.check_script("part.tsx", 'const a = "--accent";\nconst s = "style";\nx.insertRule;\n'
                                                   "export const P = () => <i style={look} fill=\"red\" />;\n"
                                                   "export const Q = () => <i style={{ color }} />;\n"
                                                   "node.style.color = c;\nnode.style.setProperty(n, c);\n"
                                                   "const l = node.style;\nnode.setAttribute(\"stroke\", c);\n")
        failures += guard.check_html("index.html", '<p style="color: red"></p>\n')
        self.assertEqual(len(failures), 21)
        for failure in failures:
            with self.subTest(failure=failure):
                self.assertRegex(failure, r"\. (Use|Give|Set|Put|Remove|Add|Write) ")


class AllowedFormTests(unittest.TestCase):
    """Each form that the guard allows, so that it does not refuse good code."""

    def test_a_literal_place_a_conditional_and_a_place_function_pass(self):
        self.assertEqual(tsx("{ left: 1, top: 2, width: 3, height: 4, right: 5, bottom: 6, transform: t }"), [])
        self.assertEqual(tsx("{ inset: 0, maxWidth: 1, minWidth: 2, maxHeight: 3, minHeight: 4, zIndex: 5 }"), [])
        self.assertEqual(tsx("(open ? { left } : undefined)"), [])
        self.assertEqual(found({"part.tsx": "function at(a: A): { top: number; left?: number } { return a; }\n"
                                            "export const B = () => <i style={at(a)} />;\n"
                                            "export const C = () => <i style={open ? { visibility: \"hidden\" } "
                                            ": at(a)} />;\n"}), [])

    def test_a_node_style_of_a_place_or_a_layout_size_passes(self):
        self.assertEqual(found({"part.ts": "node.style.left = `${x}px`;\nnode.style.transform = move;\n"
                                           "const top = node.style.top;\nnode.style.zIndex = \"2\";\n"
                                           "root.style.setProperty(\"--tree-width\", `${w}px`);\n"
                                           "root.style.setProperty(\"max-width\", `${w}px`);\n"
                                           "root.style.removeProperty(\"--assistant-panel-width\");\n"}), [])

    def test_an_svg_colour_of_none_or_the_current_colour_passes(self):
        self.assertEqual(found({"part.tsx": 'export const A = () => <path fill="none" stroke = "currentColor" />;\n'
                                            'export const B = () => <path fill={"none"} stroke={on ? "currentColor" '
                                            ': "none"} />;\n',
                                "part.ts": 'path.setAttribute("fill", "none");\n'}), [])

    def test_a_data_attribute_a_word_in_a_comment_and_a_longer_string_pass(self):
        self.assertEqual(found({"part.tsx": '// The style of the menu.\nconst sheet = "stylesheet";\n'
                                            'export const A = () => <i data-style="wide" />;\n'}), [])

    def test_html_with_a_link_to_a_style_sheet_passes(self):
        self.assertEqual(found({"index.html": '<link rel="stylesheet" href="./src/a.css" />\n'}), [])

    def test_a_layout_size_and_its_variable_pass(self):
        self.assertEqual(css("--tree-width: clamp(220px, 17.5vw, 268px)"), [])
        self.assertEqual(css("grid-template-columns: var(--tree-width) minmax(480px, 1fr) var(--assistant-panel-width)"),
                         [])

    def test_a_variable_with_important_passes(self):
        self.assertEqual(css("color: var(--ink) !important; border-radius: var(--radius-8) !IMPORTANT"), [])

    def test_the_other_rules_of_the_base_file_with_variables_pass(self):
        self.assertEqual(found({"ui-base.css": ":root { --ink: #23221e; }\nbody { color: var(--ink); margin: 0; }\n"}),
                         [])

    def test_the_standard_and_the_base_file_of_the_repository_are_one_list(self):
        root = SCRIPT.parent.parent
        self.assertEqual(guard.check_base((root / "apps/web/src/ui-base.css").read_text(encoding="utf-8"),
                                          (root / "docs/design/ui-standards.md").read_text(encoding="utf-8")), [])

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
        self.assertEqual(css("box-shadow: var(--shadow-low), var(--shadow-menu)"), [])
        self.assertEqual(css("box-shadow: inherit"), [])
        self.assertEqual(css("opacity: 0; opacity: 1"), [])


if __name__ == "__main__":
    unittest.main()
