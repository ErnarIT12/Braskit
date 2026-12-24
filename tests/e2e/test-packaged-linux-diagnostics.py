"""Synthetic CI filter checks; no child, desktop, filesystem probe, or network call."""
import io
from pathlib import Path
import runpy
import unittest

filter_module = runpy.run_path(str(Path(__file__).with_name("packaged-linux-diagnostics.py")))


def report(data):
    out = io.StringIO()
    code = filter_module["report"](io.BytesIO(data), out)
    return code, out.getvalue()


class DiagnosticSignals(unittest.TestCase):
    def test_no_input_or_unknown_failure_is_never_success(self):
        for data in (b"", b"some unchecked failure /sensitive-path/private"):
            code, text = report(data)
            self.assertEqual(code, 1)
            self.assertIn("none recognized", text)
            self.assertNotIn("sensitive", text)

    def test_realistic_known_signals_are_fixed_tokens_only(self):
        private = b"ws://fixture.invalid/private-marker"
        data = (b"private env and args: " + private + b"\nDebugger listening on " + private +
                b'\n\x1b[31m[pid=54203][err] FATAL: No usable SANDBOX! /file/private-marker\x1b[m\n'
                b'[pid=54203] exitCode=null signal=SIGTRAP\n')
        code, text = report(data)
        self.assertEqual(code, 1)
        self.assertIn("node-inspector-listening, chromium-no-usable-sandbox, process-sigtrap", text)
        for private_text in ("54203", "private-marker", "fixture.invalid", "\x1b"):
            self.assertNotIn(private_text, text)

    def test_boundary_split_and_untrusted_broad_log_stays_bounded(self):
        size = filter_module["CHUNK"]
        # Split one marker across the physical read boundary. Only the constant label survives.
        code, text = report(b"." * (size - 3) + b"No usable sandbox")
        self.assertEqual(code, 1)
        self.assertIn("chromium-no-usable-sandbox", text)
        ok = b"Braskit-Linux-Smoke/completed"
        self.assertEqual(report(ok)[0], 0)
        code, text = report(ok + b"x" * filter_module["BUDGET"])
        self.assertEqual(code, 1)
        self.assertLess(len(text), 220)


if __name__ == "__main__":
    unittest.main()
