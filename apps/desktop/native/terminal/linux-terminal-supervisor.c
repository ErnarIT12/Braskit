#define _GNU_SOURCE
#include "owned-pty.h"
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <unistd.h>

#define PROJECT_FD 3
#define LIFELINE_FD 4
#define READY_FD 5
#define MAX_CHUNK 4096
#define OP_INPUT 1
#define OP_RESIZE 2

#ifdef BRASKIT_TERMINAL_FIXTURE
#ifndef BRASKIT_PTY_PROBE
#error Test-only build needs an absolute path to the fixed native reporter.
#endif
static char shell_path[] = BRASKIT_PTY_PROBE;
#else
static char shell_path[] = "/bin/bash";
#endif

static bool from_decimal(const char *text, uintmax_t *out) {
    if (!*text) return false;
    uintmax_t parsed = 0;
    for (const char *c = text; *c; ++c) {
        if (*c < '0' || *c > '9' || parsed > (UINTMAX_MAX - (unsigned)(*c - '0')) / 10)
            return false;
        parsed = parsed * 10 + (unsigned)(*c - '0');
    }
    *out = parsed;
    return true;
}

static int sealed_executable(void) {
    if (shell_path[0] != '/') return -1;
    const int image = open(shell_path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK);
    struct stat info = {0};
    unsigned char magic[4] = {0};
    if (image < 0) return -1;
    if (fstat(image, &info) != 0 || !S_ISREG(info.st_mode) ||
        (info.st_mode & (S_ISUID | S_ISGID | S_IWGRP | S_IWOTH)) != 0 ||
#ifdef BRASKIT_TERMINAL_FIXTURE
        info.st_uid != getuid() ||
#else
        info.st_uid != 0 ||
#endif
        pread(image, magic, sizeof magic, 0) != (ssize_t)sizeof magic ||
        magic[0] != 0x7f || magic[1] != 'E' || magic[2] != 'L' || magic[3] != 'F') {
        (void)close(image);
        return -1;
    }
    return image;
}

static bool nonblocking(int fd) {
    const int flags = fcntl(fd, F_GETFL);
    return flags >= 0 && fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0;
}

static uint16_t be_short(const unsigned char *bytes) {
    return (uint16_t)((uint16_t)bytes[0] * 256u + (uint16_t)bytes[1]);
}

static bool disconnected(short event) {
    return (event & (POLLHUP | POLLERR | POLLNVAL)) != 0;
}

static bool interrupted(void) {
    return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR;
}

static int forward(struct owned_pty *pty) {
    const short read_event = POLLIN, write_event = POLLOUT;
    unsigned char frame[MAX_CHUNK + 3] = {0};
    size_t used = 0, size = 3, sent = 0;
    unsigned operation = 0;
    unsigned char out[MAX_CHUNK];
    size_t out_used = 0, out_sent = 0;
    for (;;) {
        struct pollfd fds[] = {
            { .fd = LIFELINE_FD, .events = read_event }, /* any bytes or EOF stop */
            { .fd = pty->pidfd, .events = read_event },
            { .fd = STDIN_FILENO, .events = used < size ? read_event : 0 },
            { .fd = STDOUT_FILENO, .events = out_used ? write_event : 0 },
            { .fd = pty->master, .events = (short)((out_used ? 0 : read_event) |
                (operation == OP_INPUT && size == used ? write_event : 0)) },
        };
        if (poll(fds, sizeof fds / sizeof *fds, -1) < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        if (fds[0].revents || fds[1].revents || disconnected(fds[2].revents) ||
            disconnected(fds[3].revents) || disconnected(fds[4].revents)) return 0;

        if (fds[2].revents & read_event) {
            const ssize_t n = read(STDIN_FILENO, frame + used, size - used);
            if (n == 0) return 0;
            if (n < 0 && !interrupted()) return -1;
            if (n > 0) used += (size_t)n;
            if (size == 3 && used == 3) {
                operation = frame[0];
                const uint16_t count = be_short(frame + 1);
                if ((operation != OP_INPUT && operation != OP_RESIZE) || count > MAX_CHUNK ||
                    count == 0 || (operation == OP_RESIZE && count != 4)) return -1;
                size += (size_t)count;
            }
            if (operation == OP_RESIZE && used == size) {
                const struct winsize dims = { .ws_col = be_short(frame + 3), .ws_row = be_short(frame + 5) };
                if (dims.ws_col < 2 || dims.ws_col > 300 || dims.ws_row < 2 || dims.ws_row > 120 ||
                    ioctl(pty->master, TIOCSWINSZ, &dims) != 0) return -1;
                used = sent = operation = 0;
                size = 3;
            }
        }
        if (fds[4].revents & write_event) {
            const ssize_t n = write(pty->master, frame + 3 + sent, size - 3 - sent);
            if (n < 0 && !interrupted()) return -1;
            if (n > 0) sent += (size_t)n;
            if (sent == size - 3) { used = sent = operation = 0; size = 3; }
        }
        if (fds[4].revents & read_event) {
            const ssize_t n = read(pty->master, out, sizeof out);
            if (n < 0 && errno == EIO) return 0;
            if (n < 0 && !interrupted()) return -1;
            if (n == 0) return 0;
            if (n > 0) out_used = (size_t)n;
        }
        if (fds[3].revents & write_event) {
            const ssize_t n = write(STDOUT_FILENO, out + out_sent, out_used - out_sent);
            if (n < 0 && !interrupted()) return -1;
            if (n > 0) out_sent += (size_t)n;
            if (out_sent == out_used) out_sent = out_used = 0;
        }
    }
}

int main(int argc, char **argv) {
    uintmax_t device = 0, inode = 0;
    const struct sigaction swallow_pipe = { .sa_handler = SIG_IGN };
    struct pollfd lifetime = { .fd = LIFELINE_FD, .events = POLLIN };
    if (argc != 3 || getuid() == 0 || geteuid() != getuid() || getegid() != getgid() ||
        !from_decimal(argv[1], &device) || !from_decimal(argv[2], &inode) ||
        (uintmax_t)(dev_t)device != device || (uintmax_t)(ino_t)inode != inode ||
        sigaction(SIGPIPE, &swallow_pipe, NULL) != 0 || poll(&lifetime, 1, 0) != 0 ||
        fcntl(PROJECT_FD, F_GETFD) < 0 || fcntl(READY_FD, F_GETFD) < 0 ||
        !nonblocking(STDIN_FILENO) || !nonblocking(STDOUT_FILENO)) return 1;
    const int image = sealed_executable();
    if (image < 0) return 1;
    struct owned_pty terminal = OWNED_PTY_EMPTY;
#ifdef BRASKIT_TERMINAL_FIXTURE
    char mode[] = "io";
    char *const shell_argv[] = {shell_path, mode, NULL};
#else
    char noprofile[] = "--noprofile", norc[] = "--norc", interactive[] = "-i";
    char *const shell_argv[] = {shell_path, noprofile, norc, interactive, NULL};
#endif
    char path[] = "PATH=/usr/bin:/bin", term[] = "TERM=xterm-256color";
    char language[] = "LC_ALL=C.UTF-8", history[] = "HISTFILE=/dev/null";
    char *const shell_env[] = {path, term, language, history, NULL};
    const struct project_identity approved = { (dev_t)device, (ino_t)inode };
    const int start = open_owned_pty(&terminal, PROJECT_FD, approved, image, LIFELINE_FD, shell_argv, shell_env);
    (void)close(image);
    (void)close(PROJECT_FD);
    if (start != 0) return start == -2 ? 3 : 1;
    const bool announced = poll(&lifetime, 1, 0) == 0 && write(READY_FD, "R", 1) == 1;
    (void)close(READY_FD);
    const int result = announced ? forward(&terminal) : -1;
    if (stop_owned_pty(&terminal) != 0) return 3; /* Unknown cleanup; higher-level lease quarantined. */
    return result == 0 ? 0 : 2;
}
