"""Synthetic archive tests only, no downloads, application launch or real user files."""
import hashlib
import io
from pathlib import Path
import runpy
import stat
import tarfile
import tempfile
import unittest
import warnings
import zipfile

stage = runpy.run_path(str(Path(__file__).with_name("extract-linux-inputs.py")))


def tar(entries):
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:xz") as archive:
        for name, data, special in entries:
            item = tarfile.TarInfo(name)
            if special:
                item.type, item.linkname = tarfile.SYMTYPE, "outside"
                archive.addfile(item)
            else:
                item.size = len(data)
                archive.addfile(item, io.BytesIO(data))
    out.seek(0)
    return out


def zip_image(entries):
    out = io.BytesIO()
    with warnings.catch_warnings(), zipfile.ZipFile(out, "w") as archive:
        warnings.filterwarnings("ignore", category=UserWarning, message="Duplicate name.*")
        for name, data, mode in entries:
            item = zipfile.ZipInfo(name)
            item.create_system = 3
            item.external_attr = mode << 16
            archive.writestr(item, data)
    out.seek(0)
    return out


class LinuxPackageInputs(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="braskit-pinned-synthetic-")
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)

    def test_pin_rejects_wrong_name_content_size_or_link(self):
        path = self.base / "sample"; path.write_bytes(b"known")
        sha = hashlib.sha256(b"known").hexdigest()
        self.assertEqual(stage["pinned"](path, "sample", 5, sha).read(), b"known")
        for args in [(path, "other", 5, sha), (path, "sample", 4, sha), (path, "sample", 5, "0"*64)]:
            with self.assertRaises(ValueError): stage["pinned"](*args)
        alias = self.base / "alias"; alias.symlink_to(path)
        with self.assertRaises(ValueError): stage["pinned"](alias, "alias", 5, sha)

    def test_node_accepts_only_two_regular_selected_members(self):
        name = stage["NODE"]
        entries = [(name+"/bin/node", b"elf", False), (name+"/LICENSE", b"license", False),
                   (name+"/bin/npm", b"not bundled", False), ("../untrusted", b"not bundled", False)]
        root = self.base / "ok"
        stage["extract_node"](tar(entries), root)
        self.assertEqual({p.name for p in root.iterdir()}, {"node", "LICENSE"})
        self.assertEqual((root / "node").read_bytes(), b"elf")
        for i, bad in enumerate([entries[1:], entries + entries[:1], [(name+"/bin/node", b"", True), entries[1]]]):
            with self.assertRaises(ValueError): stage["extract_node"](tar(bad), self.base / str(i))

    def test_electron_does_not_unpack_setuid_or_stock_app(self):
        ordinary = stat.S_IFREG | 0o644
        data = [("electron", b"elf", ordinary), ("version", b"45.6.1", ordinary),
                ("chrome-sandbox", b"su", stat.S_IFREG | 0o4755),
                ("resources/default_app.asar", b"default", ordinary)]
        stage["extract_electron"](zip_image(data), self.base / "ok")
        self.assertEqual({p.name for p in (self.base/"ok").iterdir()},{"electron","version"})
        for i, bad in enumerate([[("../external", b"no", ordinary)], [("resources/private", b"no", ordinary)],
                                 [("/abs", b"no", ordinary)], [("link", b"file", stat.S_IFLNK | 0o777)], data[:1]]):
            with self.assertRaises(ValueError):
                stage["extract_electron"](zip_image(data + bad), self.base / str(i))


if __name__ == "__main__":
    unittest.main()
