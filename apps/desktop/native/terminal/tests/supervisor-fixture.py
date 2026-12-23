"""Black-box Linux proof against the fixture binary, never the actual shell supervisor."""
import os
from pathlib import Path
import selectors
import signal
import struct
import tempfile
import sys
import time

ROOT = Path(sys.argv[1]).resolve()
FIXED = str(ROOT / "linux-terminal-supervisor-fixture")


def read_until(fd, marker, seconds=2):
    data = b""
    with selectors.DefaultSelector() as selected:
        selected.register(fd, selectors.EVENT_READ)
        deadline = time.monotonic() + seconds
        while marker not in data:
            left = deadline - time.monotonic()
            assert left > 0 and selected.select(left), f"timeout for marker {marker!r}"
            packet = os.read(fd, 4096)
            assert packet, "unexpected EOF"
            data += packet
            assert len(data) <= 8192, "fixture output exceeded limit"
    return data


def status(pid):
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        seen, raw = os.waitpid(pid, os.WNOHANG)
        if seen:
            return os.waitstatus_to_exitcode(raw)
        time.sleep(0.015)
    # This is the exact direct child of our test and only a fixed harmless fixture.
    # No terminal, shell, transferred PGID, or other process is targeted.
    os.kill(pid, signal.SIGKILL)
    os.waitpid(pid, 0)
    raise AssertionError("fixture supervisor did not exit")


def packet(op, data):
    return bytes([op]) + struct.pack(">H", len(data)) + data


def run(project, malformed):
    project_fd = os.open(project, os.O_DIRECTORY | os.O_PATH | os.O_CLOEXEC)
    inbound_r, inbound_w = os.pipe2(os.O_CLOEXEC)
    outbound_r, outbound_w = os.pipe2(os.O_CLOEXEC)
    lifetime_r, lifetime_w = os.pipe2(os.O_CLOEXEC)
    ready_r, ready_w = os.pipe2(os.O_CLOEXEC)
    owned = {project_fd, inbound_r, inbound_w, outbound_r, outbound_w, lifetime_r,
             lifetime_w, ready_r, ready_w}
    pinned = os.fstat(project_fd)
    try:
        # Destinations 0,1,3,4,5 are independent of the passed high descriptors.
        import fcntl
        file_actions = []
        for source, dest in [(inbound_r, 0), (outbound_w, 1), (project_fd, 3),
                              (lifetime_r, 4), (ready_w, 5)]:
            duplicate = fcntl.fcntl(source, fcntl.F_DUPFD_CLOEXEC, 20)
            owned.add(duplicate)
            file_actions.append((os.POSIX_SPAWN_DUP2, duplicate, dest))
        file_actions.append((os.POSIX_SPAWN_OPEN, 2, "/dev/null", os.O_WRONLY, 0))
        child = os.posix_spawn(FIXED, [FIXED, str(pinned.st_dev), str(pinned.st_ino)], {},
                               file_actions=file_actions)
        for fd in tuple(owned - {ready_r, outbound_r, inbound_w, lifetime_w}):
            os.close(fd)
            owned.remove(fd)
        assert read_until(ready_r, b"R") == b"R"
        marker = f"ROOT {pinned.st_dev} {pinned.st_ino}\r\n".encode()
        assert marker in read_until(outbound_r, marker)
        if malformed:
            os.write(inbound_w, b"\x01\xff\xff")
            assert status(child) == 2
            return
        cmd = packet(2, struct.pack(">HH", 93, 29)) + packet(1, b"PING\n")
        for byte in cmd:
            os.write(inbound_w, bytes([byte]))
        assert b"PONG 93x29\r\n" in read_until(outbound_r, b"PONG 93x29\r\n")
        os.close(lifetime_w)
        owned.remove(lifetime_w)
        assert status(child) == 0
    finally:
        for fd in owned:
            os.close(fd)


with tempfile.TemporaryDirectory(dir=ROOT) as temporary:
    run(temporary, False)
    print("PASS real supervisor ready pipe, fragmented resize/input frames, output and independent EOF cleanup")
    run(temporary, True)
    print("PASS oversized private input frame rejects and fixed fixture is reaped")
