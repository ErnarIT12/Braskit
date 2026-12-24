"""Offline, build-only: fixed official Node and Electron package inputs, never executed."""
import hashlib
import io
import os
from pathlib import Path, PurePosixPath
import stat
import sys
import tarfile
import zipfile

NODE = "node-v26.13.0-linux-x64"
ELECTRON = "electron-v45.6.1-linux-x64.zip"
NODE_SHA = "d28a96af6c38596f6d9d97c0ee531c13d238d757742387d1928de822d959e997"
ELECTRON_SHA = "c0970f342bf3d1483195437015f1bb0d319478f6c3d210d538ed21e4222f6a3c"


def need(ok):
    if not ok:
        raise ValueError("Unexpected or incomplete Linux desktop input")


def pinned(path, name, limit, sha):
    need(path.name == name and path.is_absolute() and path == path.resolve(strict=True))
    fd = os.open(path, os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as reader:
        before = os.fstat(fd)
        need(stat.S_ISREG(before.st_mode) and 0 < before.st_size <= limit)
        payload = reader.read(before.st_size + 1)
        after = os.fstat(fd)
        need(len(payload) == before.st_size and before.st_mtime_ns == after.st_mtime_ns
             and before.st_ctime_ns == after.st_ctime_ns and hashlib.sha256(payload).hexdigest() == sha)
        return io.BytesIO(payload)


def put(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("xb") as out:
        out.write(payload)


def extract_node(archive, root):
    # No archive paths are used as output paths, and no package managers, scripts or addons travel.
    wanted = {NODE + "/bin/node": ("node", 200_000_000), NODE + "/LICENSE": ("LICENSE", 1_000_000)}
    seen = set()
    with tarfile.open(fileobj=archive, mode="r|xz") as image:
        for item in image:
            if item.name not in wanted:
                continue
            name, limit = wanted[item.name]
            need(item.isfile() and name not in seen and 0 < item.size <= limit)
            with image.extractfile(item) as raw:
                content = raw.read(item.size + 1)
            need(len(content) == item.size)
            put(root / name, content)
            seen.add(name)
    need(seen == {"node", "LICENSE"})


def extract_electron(archive, root):
    with zipfile.ZipFile(archive) as image:
        items = image.infolist()
        need(0 < len(items) <= 512 and sum(x.file_size for x in items) <= 1_000_000_000)
        seen = set()
        for item in items:
            raw = item.filename.removesuffix("/")
            path = PurePosixPath(raw)
            need(raw and raw == str(path) and not path.is_absolute() and ".." not in path.parts
                 and item.orig_filename == item.filename and "\\" not in raw and "\x00" not in raw and raw not in seen)
            seen.add(raw)
            kind = stat.S_IFMT(item.external_attr >> 16)
            need(kind in ({0, stat.S_IFDIR} if item.is_dir() else {0, stat.S_IFREG}))
            if item.is_dir() or raw in ("chrome-sandbox", "resources/default_app.asar"):
                continue
            need(0 < item.file_size <= 512_000_000)
            need(path.parts[0] != "resources")  # the stock app is deliberately excluded
            put(root / path, image.read(item))
        need({"electron", "version", "resources/default_app.asar"}.issubset(seen))


def main(args):
    need(len(args) == 3)
    node, electron, target = map(Path, args)
    st = target.lstat()
    need(target.is_absolute() and target == target.resolve(strict=True) and stat.S_ISDIR(st.st_mode)
         and st.st_uid == os.getuid() and st.st_mode & 0o077 == 0 and not any(target.iterdir()))
    with pinned(node, NODE + ".tar.xz", 90_000_000, NODE_SHA) as a:
        extract_node(a, target / "node-input")
    with pinned(electron, ELECTRON, 180_000_000, ELECTRON_SHA) as a:
        extract_electron(a, target / "electron-input")


if __name__ == "__main__":
    main(sys.argv[1:])
