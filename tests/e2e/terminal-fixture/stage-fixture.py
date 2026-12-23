#!/usr/bin/env python3
"""Private Linux/x64 QA package builder. No downloads, installation, launch or upload."""
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import platform
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[3]
FIXTURE = "/opt/braskit-terminal-fixture"
NODE = "node-v26.13.0-linux-x64"
NODE_SHA = "d28a96af6c38596f6d9d97c0ee531c13d238d757742387d1928de822d959e997"
ELECTRON = "electron-v45.6.1-linux-x64.zip"
ELECTRON_SHA = "c0970f342bf3d1483195437015f1bb0d319478f6c3d210d538ed21e4222f6a3c"
CAP = 256_000_000  # Matches installed verifier's per-file ceiling.
FILES = {
    "resources/app/fixture-main.mjs": "apps/desktop/out/terminal/fixture/fixture-main.mjs",
    "resources/app/out/preload/index.cjs": "apps/desktop/out/preload/index.cjs",
    "resources/terminal/terminal-preload.cjs": "apps/desktop/out/terminal/preload/terminal-preload.cjs",
    "resources/terminal/terminal-worker.mjs": "apps/desktop/out/terminal/worker/terminal-worker.mjs",
    "resources/terminal/terminal.js": "apps/desktop/out/terminal/renderer/terminal.js",
    "resources/terminal/terminal.css": "apps/desktop/out/terminal/renderer/terminal.css",
    "resources/terminal/LICENSES.txt": "apps/desktop/out/terminal/renderer/.vite/license.md",
    "resources/terminal/index.html": "apps/desktop/src/terminal/terminal.html",
    "resources/app/LICENSE": "LICENSE",
}
PACKAGE = {"name": "braskit-terminal-ci-fixture", "productName": "Braskit Terminal Fixture",
           "version": "0.0.0", "main": "fixture-main.mjs", "type": "module"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


CAPS = {"CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb"}
FIELDS = CAPS | {"Uid", "Gid", "Groups", "NoNewPrivs"}


def require_stage_credentials(status, uids, gids):
    # This parser verifies the current process only. A separately qualified host must
    # establish a trusted /proc, compiler, linker, headers and source checkout.
    require(0 < len(status) <= 131_072 and status.endswith(b"\n"), "incomplete process status")
    fields = {}
    for line in status.decode("ascii").splitlines():
        key, separator, raw = line.partition(":")
        name = key.strip()
        if name not in FIELDS and not name.startswith("Cap"):
            continue
        require(separator and name == key and name in FIELDS and name not in fields,
                "unexpected or duplicate process credential field")
        fields[name] = raw.strip()
    require(fields.keys() == FIELDS, "missing process credential field")
    for key, identity in (("Uid", uids), ("Gid", gids)):
        parts = fields[key].split()
        require(len(identity) == 3 and len(parts) == 4
                and all(re.fullmatch("[1-9][0-9]{0,9}", part) for part in parts)
                and all(int(part) == identity[0] for part in parts)
                and 0 < identity[0] < 0xffffffff and len(set(identity)) == 1,
                "refusing root or mismatched real/effective/saved/filesystem IDs")
    require(all(group == str(gids[0]) for group in fields["Groups"].split()),
            "unexpected supplementary group")
    require(all(fields[key] == "0000000000000000" for key in CAPS)
            and fields["NoNewPrivs"] == "1", "staging requires zero capabilities and no-new-privileges")


def check_builder():
    require(sys.platform == "linux" and platform.machine() == "x86_64", "Linux/x64 required")
    fd = os.open("/proc/self/status", os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    with os.fdopen(fd, "rb") as source:
        require_stage_credentials(source.read(131_073), os.getresuid(), os.getresgid())


def snapshot(path, limit):
    require(path.is_absolute() and path == path.resolve(strict=True), "noncanonical input")
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    with os.fdopen(fd, "rb") as source:
        st = os.fstat(fd)
        require(stat.S_ISREG(st.st_mode) and 0 < st.st_size <= limit, "invalid file or size")
        payload = source.read(st.st_size + 1)
        after = os.fstat(fd)
        require(len(payload) == st.st_size and st.st_mtime_ns == after.st_mtime_ns
                and st.st_ctime_ns == after.st_ctime_ns, "input changed during read")
        return payload


def pin(payload, digest):
    require(hashlib.sha256(payload).hexdigest() == digest, "archive SHA-256 mismatch")
    return io.BytesIO(payload)


def checked_source(repo):
    require(snapshot(repo / ".node-version", 128).strip() == b"26.13.0", "Node pin changed")
    workspace = snapshot(repo / "pnpm-workspace.yaml", 1_000_000)
    require(re.search(rb"(?m)^  electron: 45\.6\.1$", workspace), "Electron pin changed")
    for target, source in FILES.items():
        yield target, snapshot(repo / source, 16_000_000)


def file_at(root, relative, payload, executable=False):
    target = root / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("xb") as writer:
        writer.write(payload)
    target.chmod(0o755 if executable else 0o644)


def electron_member(entry):
    raw = entry.filename.removesuffix("/")
    parsed = PurePosixPath(raw)
    mode = entry.external_attr >> 16
    require(entry.orig_filename == entry.filename and raw and raw == str(parsed) and parsed.parts and not parsed.is_absolute()
            and ".." not in parsed.parts and "\\" not in raw and "\0" not in raw,
            "unsafe Electron archive path")
    kind = stat.S_IFMT(mode)
    require(kind in ({0, stat.S_IFDIR} if entry.is_dir() else {0, stat.S_IFREG}),
            "nonregular Electron archive member")
    if raw in ("chrome-sandbox", "resources/default_app.asar"):
        return None
    require(parsed.parts[:1] not in (("fixture-files.json",), ("braskit-terminal-fixture",))
            and not (parsed.parts[0] == "resources" and len(parsed.parts) > 1),
            "unexpected Electron application overlay")
    return "braskit-terminal-fixture" if raw == "electron" else raw


def electron_files(stream):
    with zipfile.ZipFile(stream) as image:
        items = image.infolist()
        require(len(items) <= 512 and sum(x.file_size for x in items) <= 850_000_000,
                "unexpected Electron distribution size")
        seen = set()
        for item in items:
            require(item.filename not in seen, "duplicate Electron member")
            seen.add(item.filename)
            target = electron_member(item)
            if target and not item.is_dir():
                require(0 < item.file_size <= CAP, "unexpected Electron file size")
                yield target, image.read(item), bool(item.external_attr >> 16 & 0o111)
        require({"electron", "resources/default_app.asar"}.issubset(seen),
                "incomplete Electron distribution")


def node_files(stream):
    wanted = {f"{NODE}/bin/node": ("resources/runtime/node", 160_000_000, True),
              f"{NODE}/LICENSE": ("resources/runtime/LICENSE", 1_000_000, False)}
    seen = set()
    with tarfile.open(fileobj=stream, mode="r|xz") as image:
        for member in image:
            if member.name not in wanted:
                continue
            target, limit, executable = wanted[member.name]
            require(member.isfile() and 0 < member.size <= limit and target not in seen,
                    "invalid fixed Node member")
            seen.add(target)
            with image.extractfile(member) as source:
                payload = source.read(member.size + 1)
            require(len(payload) == member.size, "incomplete Node member")
            yield target, payload, executable
    require(len(seen) == len(wanted), "incomplete official Node archive")


def compile_reporters(repo, output):
    native = repo / "apps/desktop/native/terminal"
    reporter = repo / "tests/e2e/terminal-fixture/staged-pty-reporter.c"
    template = snapshot(native / "linux-terminal-supervisor.c", 128_000)
    old = b"#ifdef BRASKIT_TERMINAL_FIXTURE\n        info.st_uid != getuid() ||\n#else"
    require(template.count(old) == 1, "review changed fixture ownership predicate")
    # The later installed fixture expects UID 0 ownership; change only the test branch
    # in compiler stdin, never the source checkout or the production compile options.
    source = template.replace(old, old.replace(b"getuid()", b"0"))
    term = output / "resources/terminal"
    path = FIXTURE + "/resources/terminal/braskit-pty-reporter"
    flags = ["/usr/bin/cc", "-std=c11", "-Wall", "-Wextra", "-Wpedantic", "-Werror", "-O2",
             "-D_FORTIFY_SOURCE=3", "-fstack-protector-strong", "-Wl,-z,relro,-z,now"]
    opts = {"env": {"PATH": "/usr/bin:/bin", "LC_ALL": "C", "TMPDIR": str(output)},
            "cwd": str(output), "timeout": 30, "check": True}
    check_builder()
    subprocess.run([*flags, str(reporter), "-o", str(term / "braskit-pty-reporter")], **opts)
    check_builder()
    subprocess.run([*flags, "-DBRASKIT_TERMINAL_FIXTURE", f'-DBRASKIT_PTY_PROBE="{path}"',
                    "-I", str(native), str(native / "owned-pty.c"), "-x", "c", "-", "-lutil",
                    "-o", str(term / "braskit-pty-fixture")], input=source, **opts)
    helper = snapshot(term / "braskit-pty-fixture", 1_000_000)
    require(path.encode() + b"\0" in helper and b"/bin/bash" not in helper, "incorrect QA helper")


def stage(node, electron):
    check_builder()
    require(node.name == NODE + ".tar.xz" and electron.name == ELECTRON, "wrong archive names")
    output = Path(tempfile.mkdtemp(prefix="braskit-terminal-stage-", dir="/tmp"))
    try:
        expected = set(FILES) | {"resources/app/package.json", "resources/terminal/braskit-pty-fixture",
                                 "resources/terminal/braskit-pty-reporter"}
        for dest, blob in checked_source(ROOT):
            file_at(output, dest, blob)
        for path, digest, limit, members in [(node, NODE_SHA, 90_000_000, node_files),
                                              (electron, ELECTRON_SHA, 180_000_000, electron_files)]:
            with pin(snapshot(path, limit), digest) as stream:
                for dest, payload, executable in members(stream):
                    file_at(output, dest, payload, executable)
                    expected.add(dest)
        file_at(output, "resources/app/package.json", (json.dumps(PACKAGE) + "\n").encode())
        compile_reporters(ROOT, output)
        files = {}
        for path in sorted(output.rglob("*")):
            require(not path.is_symlink(), "symlink in private stage")
            if path.is_dir():
                path.chmod(0o755)
            else:
                relative = path.relative_to(output).as_posix()
                require(relative in expected and path.lstat().st_nlink == 1, "unexpected stage member")
                mode = path.stat().st_mode
                path.chmod(0o755 if mode & 0o100 else 0o644)
                files[relative] = hashlib.sha256(snapshot(path, CAP)).hexdigest()
        require(files.keys() == expected and len(files) <= 512, "incomplete or excessive stage")
        for exe in ("braskit-terminal-fixture", "resources/runtime/node",
                    "resources/terminal/braskit-pty-fixture", "resources/terminal/braskit-pty-reporter"):
            require((output / exe).stat().st_mode & 1, "non-executable package helper")
        table = (json.dumps({"fixture": "fixed-pty-reporter/v1", "files": files},
                            sort_keys=True, separators=(",", ":")) + "\n").encode()
        file_at(output, "fixture-files.json", table)
    except BaseException:
        shutil.rmtree(output)
        raise
    print(f"UNINSTALLED staging receipt: {output} {hashlib.sha256(table).hexdigest()}")


if __name__ == "__main__":
    if sys.argv[1:] == ["--check-build"]:
        for target, data in checked_source(ROOT):
            print(f"{hashlib.sha256(data).hexdigest()}  {target}")
    elif len(sys.argv) == 3:
        stage(*(Path(arg).absolute() for arg in sys.argv[1:]))
    else:
        raise SystemExit("usage: stage-fixture.py --check-build | NODE_TAR_XZ ELECTRON_ZIP")
