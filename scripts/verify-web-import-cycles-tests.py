#!/usr/bin/env python3
"""Tests of scripts/verify-web-import-cycles.py (issue 2259), on source directories that the tests write.

make check and make check-full run these tests after the make check-fast steps."""

import importlib.util
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parent / "verify-web-import-cycles.py"
SPEC = importlib.util.spec_from_file_location("verify_web_import_cycles", SCRIPT)
cycles = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(cycles)


def found(files: dict[str, str]) -> list[str]:
    with tempfile.TemporaryDirectory() as directory:
        source = Path(directory)
        for name, text in files.items():
            (source / name).parent.mkdir(parents=True, exist_ok=True)
            (source / name).write_text(text, encoding="utf-8")
        return cycles.check(source)


class CycleTests(unittest.TestCase):
    def test_two_modules_that_import_each_other_fail(self):
        self.assertEqual(found({
            "a.ts": 'import { b } from "./b.ts";\nexport const a = 1;\n',
            "b.ts": 'import { a } from "./a.ts";\nexport const b = 2;\n',
        }), ["a.ts -> b.ts -> a.ts"])

    def test_a_cycle_through_more_modules_fails(self):
        self.assertEqual(found({
            "a.ts": 'import { b } from "./b.ts";\n',
            "b.ts": 'import { c } from "./nested/c.tsx";\n',
            "nested/c.tsx": 'import { a } from "../a.ts";\n',
            "d.ts": 'import { a } from "./a.ts";\n',
        }), ["a.ts -> b.ts -> nested/c.tsx -> a.ts"])

    def test_two_cycles_through_one_module_give_two_lines(self):
        # The cycles of main at c30be6eb: local-edit-journal.ts is in both.
        self.assertEqual(found({
            "acceptance.ts": 'import { version } from "./journal.ts";\n',
            "journal.ts": 'import { read } from "./acceptance.ts";\nimport { has } from "./upgrade.ts";\n',
            "upgrade.ts": 'import { snapshot } from "./journal.ts";\n',
        }), ["acceptance.ts -> journal.ts -> acceptance.ts", "journal.ts -> upgrade.ts -> journal.ts"])

    def test_each_run_time_form_makes_a_cycle(self):
        forms = [
            'import a from "./a.ts";',
            'import * as a from "./a.ts";',
            'import "./a.ts";',
            'import {\n  one,\n  two,\n} from "./a.ts";',
            'import { type One, two } from "./a.ts";',
            # verbatimModuleSyntax keeps this import as `import {} from "./a.ts"`.
            'import { type One } from "./a.ts";',
            'export { one } from "./a.ts";',
            'export * from "./a.ts";',
        ]
        for form in forms:
            with self.subTest(form=form):
                self.assertEqual(found({
                    "a.ts": 'import { b } from "./b.ts";\n',
                    "b.ts": form + "\n",
                }), ["a.ts -> b.ts -> a.ts"])

    def test_a_type_import_makes_no_cycle(self):
        forms = [
            'import type { One } from "./a.ts";',
            'import type {\n  One,\n} from "./a.ts";',
            'export type { One } from "./a.ts";',
            'let one: import("./a.ts").One;',
            '// import { one } from "./a.ts";',
        ]
        for form in forms:
            with self.subTest(form=form):
                self.assertEqual(found({
                    "a.ts": 'import { b } from "./b.ts";\n',
                    "b.ts": form + "\n",
                }), [])

    def test_an_import_outside_the_source_directory_makes_no_cycle(self):
        self.assertEqual(found({
            "a.ts": 'import { b } from "../outside/b.ts";\nimport "./a.css";\nimport { c } from "react";\n',
        }), [])

    def test_the_command_fails_on_a_cycle_and_passes_without_one(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory)
            (source / "a.ts").write_text('import { b } from "./b.ts";\n', encoding="utf-8")
            (source / "b.ts").write_text('import { a } from "./a.ts";\n', encoding="utf-8")
            failed = subprocess.run([sys.executable, SCRIPT, source], capture_output=True, text=True)
            (source / "b.ts").write_text('import type { A } from "./a.ts";\n', encoding="utf-8")
            passed = subprocess.run([sys.executable, SCRIPT, source], capture_output=True, text=True)
        self.assertEqual((failed.returncode, failed.stderr), (1,
            "Modules of the Web source import each other at run time:\n"
            "a.ts -> b.ts -> a.ts\n"
            "Move the shared values to a module that imports none of them, or use `import type`.\n"))
        self.assertEqual((passed.returncode, passed.stdout), (
            0, "verified the run-time imports of 2 Web source modules: no cycle\n"))


if __name__ == "__main__":
    unittest.main()
