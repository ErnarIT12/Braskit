"""Exercise the real Node worker and native helper only with the fixed C reporter."""
import fcntl
import json
import os
from pathlib import Path
import selectors
import shutil
import struct
import tempfile
import sys
import time

ROOT = Path(sys.argv[1]).resolve()
ENTRY = Path(__file__).resolve().parents[3] / "src/terminal/terminal-worker-entry.ts"
FIXTURE = ROOT / "linux-terminal-supervisor-fixture"
NODE = shutil.which("node")
assert NODE


def exact(fd, size):
    result = b""
    deadline = time.monotonic() + 4
    with selectors.DefaultSelector() as ready:
        ready.register(fd, selectors.EVENT_READ)
        while len(result) < size:
            left = deadline - time.monotonic()
            assert left > 0 and ready.select(left), f"worker reply timeout {result!r}"
            chunk = os.read(fd, size - len(result))
            assert chunk, "worker stream EOF"
            result += chunk
    return result


def frame(value):
    payload = json.dumps(dict(value, generation=1), separators=(",", ":")).encode()
    return struct.pack(">I", len(payload)) + payload


def until(to_worker, from_worker, marker, reserve_credit=False):
    text = ""
    while marker not in text:
        size, = struct.unpack(">I", exact(from_worker, 4))
        assert 0 < size < 100_000
        message = json.loads(exact(from_worker, size))
        assert message["kind"] == "output"
        text += message["text"]
        assert len(text) <= 4096
        ack = frame({"kind": "ack", "sequence": message["sequence"]})
        if reserve_credit and marker in text:
            return ack
        os.write(to_worker, ack)
    return b""


with tempfile.TemporaryDirectory(dir=ROOT) as folder:
    directory = os.open(folder, os.O_DIRECTORY | os.O_PATH | os.O_CLOEXEC)
    send_r, send_w = os.pipe2(os.O_CLOEXEC)
    response_r, response_w = os.pipe2(os.O_CLOEXEC)
    status_r, status_w = os.pipe2(os.O_CLOEXEC)
    life_r, life_w = os.pipe2(os.O_CLOEXEC)
    owned = {directory, send_r, send_w, response_r, response_w, status_r, status_w, life_r, life_w}
    actions = []
    for source, dest in [(send_r, 0), (response_w, 1), (directory, 3), (status_w, 4), (life_r, 5)]:
        dup = fcntl.fcntl(source, fcntl.F_DUPFD_CLOEXEC, 20)
        owned.add(dup)
        actions.append((os.POSIX_SPAWN_DUP2, dup, dest))
    actions.append((os.POSIX_SPAWN_OPEN, 2, "/dev/null", os.O_WRONLY, 0))
    pinned = os.fstat(directory)
    command = [NODE, "--experimental-strip-types", str(ENTRY), "1", str(FIXTURE),
               str(pinned.st_dev), str(pinned.st_ino)]
    child = os.posix_spawn(NODE, command, {}, file_actions=actions)
    try:
        for fd in tuple(owned - {send_w, response_r, status_r, life_w}):
            os.close(fd)
            owned.remove(fd)
        assert exact(status_r, 1) == b"R"
        ack = until(send_w, response_r, f"ROOT {pinned.st_dev} {pinned.st_ino}\r\n", reserve_credit=True)
        # One OS write deliberately coalesces ACK, resize and two manual key frames.
        burst = ack + frame({"kind": "resize", "columns": 93, "rows": 29}) + \
            frame({"kind": "input", "text": "PI"}) + frame({"kind": "input", "text": "NG\n"})
        assert os.write(send_w, burst) == len(burst)
        until(send_w, response_r, "PONG 93x29\r\n")
        # Main-to-native lifeline is independent of Node's app-facing input and output.
        os.close(life_w)
        owned.remove(life_w)
        deadline = time.monotonic() + 3
        while True:
            observed, raw = os.waitpid(child, os.WNOHANG)
            if observed:
                assert os.waitstatus_to_exitcode(raw) == 0
                break
            assert time.monotonic() < deadline, "lifecycle close did not return"
            time.sleep(0.015)
        print("PASS private Main-shaped pipes -> real Node worker -> native devpts helper -> fixed C reporter; coalesced ordered ACK+resize+typing and independent lifeline EOF")
    finally:
        for fd in owned:
            os.close(fd)
