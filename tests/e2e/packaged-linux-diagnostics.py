"""Private CI stdin filter. Emit only compile-time labels, never raw browser/test output.

Run the *same* sandboxed Playwright command once through a pipe with pipefail. Raw browser
lines may include debugger URLs, command lines, paths and app data. Do not print, log, retain
or upload them. A label means a string was observed, not that its cause is established.
"""
import sys

# Bound retained input, work per read, number and size of labels. On overflow, drain without
# parsing the remainder and refuse success. Never spool the stream to disk.
BUDGET = 4 * 1024 * 1024
CHUNK = 4096
MARKERS = (
    (b"braskit-linux-smoke/first-launch", "first-launch"),
    (b"braskit-linux-smoke/first-attached", "first-attached"),
    (b"braskit-linux-smoke/first-verified", "first-verified"),
    (b"braskit-linux-smoke/restart-launch", "restart-launch"),
    (b"braskit-linux-smoke/restart-attached", "restart-attached"),
    (b"braskit-linux-smoke/restart-verified", "restart-verified"),
    (b"braskit-linux-smoke/completed", "smoke-completed"),
    (b"<launched> pid=", "process-spawned"),
    (b"debugger listening on ", "node-inspector-listening"),
    (b"devtools listening on ", "chromium-debugger-listening"),
    (b"no usable sandbox", "chromium-no-usable-sandbox"),
    (b"failed to move to new namespace", "chromium-namespace-creation-failed"),
    (b"the suid sandbox helper binary was found", "chromium-suid-helper-rejected"),
    (b"running as root without --no-sandbox", "chromium-root-rejected"),
    (b"error while loading shared libraries", "dynamic-loader-error"),
    (b"permission denied", "permission-denied-text"),
    (b"operation not permitted", "operation-not-permitted-text"),
    (b"missing x server or $display", "chromium-x-display-unavailable"),
    (b"cannot open display", "x-display-open-failed"),
    (b"xvfb failed to start", "xvfb-start-failed"),
    (b"no protocol specified", "x-auth-protocol-error-text"),
    (b"chrome_crashpad_handler: --database is required", "crashpad-database-required"),
    (b"process failed to launch", "playwright-launch-failed"),
    (b"signal=sigtrap", "process-sigtrap"),
    (b"signal=sigabrt", "process-sigabrt"),
    (b"signal=sigsegv", "process-sigsegv"),
)
WINDOW = max(len(pattern) for pattern, _ in MARKERS) - 1


def classify(stream):
    seen = set()
    previous = b""
    remaining = BUDGET
    exceeded = False
    while chunk := stream.read(CHUNK):
        if len(chunk) > remaining:
            exceeded = True
        take = min(remaining, len(chunk))
        if take:
            block = previous + chunk[:take].lower()
            for needle, label in MARKERS:
                if needle in block:
                    seen.add(label)
            previous = block[-WINDOW:]
            remaining -= take
    # No input bytes reach stdout even when a pattern straddles two reads.
    return [label for _, label in MARKERS if label in seen], exceeded


def report(stream, out):
    labels, exceeded = classify(stream)
    print("Linux packaged diagnostic signals: " + (", ".join(labels) or "none recognized"), file=out)
    if exceeded:
        print("Linux packaged diagnostic input exceeded its limit", file=out)
        return 1
    if "smoke-completed" not in labels:
        print("Packaged smoke did not report completion; do not treat this run as passed.", file=out)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(report(sys.stdin.buffer, sys.stdout))
