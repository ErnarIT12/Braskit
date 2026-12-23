"""Exercise the offline package planner without network, processes or disk writes."""
import hashlib
import io
from pathlib import Path
import runpy
import stat
import tarfile
import unittest
from unittest.mock import patch
import zipfile

stage = runpy.run_path(str(Path(__file__).with_name("stage-fixture.py")))


def zfile(name, data=b"demo", mode=stat.S_IFREG | 0o644):
    info = zipfile.ZipInfo(name)
    info.external_attr = mode << 16
    return info, data


def zip_items(*entries):
    f = io.BytesIO()
    with zipfile.ZipFile(f, "w") as z:
        for name, data in entries:
            z.writestr(name, data)
    f.seek(0)
    return list(stage["electron_files"](f))


def node_items(*entries):
    f = io.BytesIO()
    with tarfile.open(fileobj=f, mode="w:xz") as t:
        for name, kind, data in entries:
            entry = tarfile.TarInfo(stage["NODE"] + "/" + name)
            entry.type = kind
            entry.size = len(data)
            t.addfile(entry, io.BytesIO(data))
    f.seek(0)
    return list(stage["node_files"](f))


class OfflinePackageTests(unittest.TestCase):
    def test_ordinary_stage_credentials_and_fail_closed(self):
        ids = b"1000\t1000\t1000\t1000"
        clean = {"Uid": ids, "Gid": ids, "Groups": b"", "NoNewPrivs": b"1",
                 **{key: b"0000000000000000" for key in stage["CAPS"]}}
        def status(fields):
            return b"".join(k.encode() + b":\t" + v + b"\n" for k, v in fields.items())
        def check(body, uids=(1000, 1000, 1000), gids=(1000, 1000, 1000)):
            stage["require_stage_credentials"](body, uids, gids)
        check(status(clean))
        check(status({**clean, "Groups": b"1000"}))
        bad = [status({**clean, key: b"0000000000000001"}) for key in stage["CAPS"]]
        for name in clean:
            bad.append(status({k: v for k, v in clean.items() if k != name}))
            bad.append(status(clean) + name.encode() + b":\t" + clean[name] + b"\n")
        for key in ("Uid", "Gid"):
            for value in (b"0 0 0 0", b"1000 1000 0 1000", b"1000 1000 1000 0",
                          b"1000 1000 1000", b"1000 +1000 1000 1000"):
                bad.append(status({**clean, key: value}))
        for key, value in (("NoNewPrivs", b"0"), ("CapEff", b"0"), ("Groups", b"1000 0"),
                           ("Groups", b"998"), ("CapFuture", b"0000000000000000")):
            bad.append(status({**clean, key: value}))
        bad.append(status(clean).rstrip(b"\n"))
        for payload in bad:
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                check(payload)
        for uids, gids in [((1000, 0, 1000), (1000, 1000, 1000)),
                           ((1000, 1000, 1000), (1001, 1001, 1001))]:
            with self.subTest(uids=uids, gids=gids), self.assertRaises(ValueError):
                check(status(clean), uids, gids)

    def test_denied_builder_does_not_create_stage_or_start_a_process(self):
        fn = stage["stage"]
        with patch.dict(fn.__globals__, {"check_builder": lambda: stage["require"](False, "HOLD")}), \
             patch.object(stage["tempfile"], "mkdtemp") as make, \
             patch.object(stage["subprocess"], "run") as run:
            with self.assertRaisesRegex(ValueError, "HOLD"):
                fn(Path("missing-node"), Path("missing-electron"))
        make.assert_not_called()
        run.assert_not_called()

    def test_pins_bind_exact_bytes(self):
        blob = b"offline input"
        digest = hashlib.sha256(blob).hexdigest()
        self.assertEqual(stage["pin"](blob, digest).read(), blob)
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            stage["pin"](blob + b"!", digest)

    def test_electron_paths_and_non_elevating_modes(self):
        items = zip_items(zfile("electron", b"elf", stat.S_IFREG | 0o4755),
                          zfile("resources/default_app.asar"), zfile("chrome-sandbox"),
                          zfile("LICENSE.electron.txt"))
        self.assertEqual(items, [("braskit-terminal-fixture", b"elf", True),
                                 ("LICENSE.electron.txt", b"demo", False)])

    def test_rejects_unexpected_layout_or_type(self):
        for name, mode in [("../foo", stat.S_IFREG), ("a/../b", stat.S_IFREG),
                           ("a//b", stat.S_IFREG), ("a\\b", stat.S_IFREG), ("/a", stat.S_IFREG),
                           ("resources/app.asar", stat.S_IFREG), ("fixture-files.json", stat.S_IFREG),
                           ("resources/terminal/braskit-pty", stat.S_IFREG), ("a", stat.S_IFLNK)]:
            with self.subTest(name=name), self.assertRaises(ValueError):
                stage["electron_member"](zfile(name, mode=mode)[0])
        with self.assertRaisesRegex(ValueError, "incomplete"):
            zip_items(zfile("electron"))

    def test_only_two_fixed_runtime_files(self):
        files = node_items(("bin/node", tarfile.REGTYPE, b"bin"), ("LICENSE", tarfile.REGTYPE, b"lic"),
                           ("bin/npm", tarfile.SYMTYPE, b""))
        self.assertEqual(files, [("resources/runtime/node", b"bin", True),
                                 ("resources/runtime/LICENSE", b"lic", False)])

    def test_rejects_missing_duplicate_or_nonregular_runtime(self):
        one = ("bin/node", tarfile.REGTYPE, b"bin")
        for sample in [(one,), (one, one), (("bin/node", tarfile.SYMTYPE, b""),)]:
            with self.subTest(sample=sample), self.assertRaises(ValueError):
                node_items(*sample)

    def test_build_inputs_match_both_standalone_preloads_and_fixture_main(self):
        repo = Path("/synthetic")
        expected = [repo / p for p in stage["FILES"].values()]
        versions = {repo / ".node-version": b"26.13.0", repo / "pnpm-workspace.yaml": b"  electron: 45.6.1"}
        observed = []
        def snapshot(path, limit):
            if path in versions:
                return versions[path]
            observed.append(path)
            return b"synthetic bundle"
        with patch.dict(stage["checked_source"].__globals__, {"snapshot": snapshot}):
            staged = dict(stage["checked_source"](repo))
        self.assertEqual(observed, expected)
        self.assertEqual(staged.keys(), stage["FILES"].keys())
        self.assertIn("resources/app/out/preload/index.cjs", staged)
        self.assertIn("resources/terminal/terminal-preload.cjs", staged)
        self.assertIn("resources/app/fixture-main.mjs", staged)
        self.assertNotIn("resources/terminal/manifest.json", staged)


if __name__ == "__main__":
    unittest.main()
