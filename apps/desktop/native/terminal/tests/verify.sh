#!/bin/sh
set -eu
base=$(CDPATH="" cd -- "$(dirname -- "$0")/.." && pwd)
[ "$(uname -s)" = Linux ] || { printf '%s\n' 'Linux kernel required' >&2; exit 1; }
[ "$(id -u)" -ne 0 ] || { printf '%s\n' 'Run as a regular user' >&2; exit 1; }
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT HUP INT TERM
flags="-std=c11 -Wall -Wextra -Wpedantic -Werror -D_FORTIFY_SOURCE=3 -O2 -fstack-protector-strong"
cc $flags -Wl,-z,relro,-z,now "$base/tests/pty-reporter.c" -o "$scratch/pty-reporter"
cc $flags -Wl,-z,relro,-z,now "-DBRASKIT_PTY_PROBE=\"$scratch/pty-reporter\"" -DBRASKIT_TERMINAL_TEST_HOOKS -I"$base" \
  "$base/owned-pty.c" "$base/tests/owned-pty-test.c" -lutil -o "$scratch/owned-pty-test"
cc $flags -Wl,-z,relro,-z,now "-DBRASKIT_PTY_PROBE=\"$scratch/pty-reporter\"" -DBRASKIT_TERMINAL_FIXTURE \
  "$base/owned-pty.c" "$base/linux-terminal-supervisor.c" -lutil -o "$scratch/linux-terminal-supervisor-fixture"
# Compile the actual supervisor, but never start that shell-capable executable in the test.
cc $flags -Wl,-z,relro,-z,now "$base/owned-pty.c" "$base/linux-terminal-supervisor.c" -lutil -o "$scratch/linux-terminal-supervisor"
mkdir "$scratch/project"
printf 'not an executable\n' >"$scratch/invalid-image"
timeout -k 2s 15s "$scratch/owned-pty-test" "$scratch/project" "$scratch/original" "$scratch/invalid-image"
timeout -k 2s 15s python3 "$base/tests/supervisor-fixture.py" "$scratch"
timeout -k 2s 15s python3 "$base/tests/worker-fixture.py" "$scratch"
