#define _GNU_SOURCE

#include "owned-pty.h"
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/pidfd.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

#ifndef BRASKIT_PTY_PROBE
#error Build only for the fixed native Braskit reporter.
#endif

#define REQUIRE(condition) do { if (!(condition)) { \
    fprintf(stderr, "check %d: %s errno=%d\n", __LINE__, #condition, errno); \
    exit(1); } } while (0)

static int read_through(int master, char *text, size_t capacity, const char *needle) {
    size_t length = strlen(text);
    for (unsigned i = 0; i < 15; ++i) {
        if (strstr(text, needle)) return 0;
        struct pollfd wait = { .fd = master, .events = POLLIN };
        int ready = poll(&wait, 1, 100);
        if (ready < 0) return -1;
        if (ready == 0) continue;
        ssize_t got = read(master, text + length, capacity - length - 1);
        if (got <= 0) return -1;
        length += (size_t)got;
        text[length] = 0;
        if (length >= capacity - 1) return -1;
    }
    return -1;
}

static int revoke_at_permit = -1;
void braskit_test_before_permit(void) {
    if (revoke_at_permit >= 0) {
        REQUIRE(shutdown(revoke_at_permit, SHUT_WR) == 0 && close(revoke_at_permit) == 0);
        revoke_at_permit = -1;
    }
}

static void check_pty(int dir, struct project_identity project, int probe, int lifetime, char *mode) {
    struct owned_pty p = OWNED_PTY_EMPTY;
    char image[] = BRASKIT_PTY_PROBE;
    char terminal[] = "TERM=xterm-256color";
    char *const args[] = {image, mode, NULL};
    char *const env[] = {terminal, NULL};
    REQUIRE(open_owned_pty(&p, dir, project, probe, lifetime, args, env) == 0);
    char text[512] = {0}, expected[140] = {0};
    REQUIRE(snprintf(expected, sizeof expected, "ROOT %" PRIuMAX " %" PRIuMAX "\r\n",
        (uintmax_t)project.device, (uintmax_t)project.inode) > 0);
    REQUIRE(read_through(p.master, text, sizeof text, expected) == 0);
    if (strcmp(mode, "io") == 0) {
        const struct winsize changed = { .ws_row = 29, .ws_col = 93 };
        REQUIRE(ioctl(p.master, TIOCSWINSZ, &changed) == 0);
        REQUIRE(write(p.master, "PING\n", 5) == 5);
        REQUIRE(read_through(p.master, text, sizeof text, "PONG 93x29\r\n") == 0);
        const pid_t original = p.child;
        REQUIRE(stop_owned_pty(&p) == 0 && p.child == -1 && p.master == -1 && p.pidfd == -1);
        REQUIRE(waitpid(original, NULL, WNOHANG) == -1 && errno == ECHILD);
        REQUIRE(stop_owned_pty(&p) == 0);
        puts("PASS pinned renamed directory, bounded real PTY input/output/resize, FD/env isolation, direct-child reap, repeat stop");
    } else {
        char *member_line = strstr(text, "\r\n");
        REQUIRE(member_line != NULL);
        member_line += 2;
        REQUIRE(read_through(p.master, member_line, sizeof text - (size_t)(member_line - text),
            "\r\n") == 0);
        char *value = strstr(member_line, "MEMBER ");
        REQUIRE(value != NULL);
        long member = 0;
        REQUIRE(sscanf(value, "MEMBER %ld", &member) == 1 && member > 1);
        const int memberfd = pidfd_open((pid_t)member, 0);
        REQUIRE(memberfd >= 0 && stop_owned_pty(&p) == 0);
        struct pollfd observation = { .fd = memberfd, .events = POLLIN };
        int status = 0;
        if (strcmp(mode, "group") == 0) {
            REQUIRE(poll(&observation, 1, 1000) == 1 &&
                waitpid((pid_t)member, &status, 0) == (pid_t)member &&
                WIFSIGNALED(status) && WTERMSIG(status) == SIGKILL);
            puts("PASS resistant initial process group member stopped with pidfd; matching child reaped");
        } else {
            REQUIRE(poll(&observation, 1, 100) == 0);
            /* No Braskit signal to this different group. The fixed fixture has its own alarm. */
            REQUIRE(poll(&observation, 1, 3500) == 1 &&
                waitpid((pid_t)member, &status, 0) == (pid_t)member &&
                WIFSIGNALED(status) && WTERMSIG(status) == SIGALRM);
            puts("PASS documented limitation: a signal-resistant foreground job in a distinct group can outlive stop");
        }
        REQUIRE(close(memberfd) == 0);
    }
}

int main(int argc, char **argv) {
    REQUIRE(argc == 4 && signal(SIGPIPE, SIG_IGN) != SIG_ERR &&
        prctl(PR_SET_CHILD_SUBREAPER, 1) == 0);
    alarm(12);
    const int cwd = open(argv[1], O_DIRECTORY | O_PATH | O_CLOEXEC);
    const int probe = open(BRASKIT_PTY_PROBE, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
    struct stat info = {0};
    REQUIRE(cwd >= 3 && probe >= 3 && fstat(cwd, &info) == 0);
    const struct project_identity pinned = { info.st_dev, info.st_ino };
    int active_lifetime[2] = {-1, -1};
    REQUIRE(pipe2(active_lifetime, O_CLOEXEC) == 0);
    REQUIRE(setenv("BRASKIT_SYNTHETIC_APP_SECRET", "test-only", 1) == 0);
    REQUIRE(dup2(probe, 42) == 42);
    REQUIRE(rename(argv[1], argv[2]) == 0 && mkdir(argv[1], 0700) == 0);
    const pid_t canary = fork();
    REQUIRE(canary >= 0);
    if (canary == 0) {
        if (setsid() < 0) _exit(31);
        alarm(8);
        for (;;) pause();
    }
    const int unrelated = pidfd_open(canary, 0);
    REQUIRE(unrelated >= 0);
    struct owned_pty rejected = OWNED_PTY_EMPTY;
    char image[] = BRASKIT_PTY_PROBE;
    char mode[] = "io";
    char *const args[] = {image, mode, NULL};
    char *const env[] = {NULL};
    const int replacement = open(argv[1], O_DIRECTORY | O_PATH | O_CLOEXEC);
    REQUIRE(replacement >= 3 && open_owned_pty(&rejected, replacement, pinned, probe, active_lifetime[0], args, env) == -1 &&
        rejected.child == -1 && rejected.master == -1);
    const int invalid_image = open(argv[3], O_RDONLY | O_CLOEXEC);
    REQUIRE(invalid_image >= 3 && open_owned_pty(&rejected, cwd, pinned, invalid_image, active_lifetime[0], args, env) == -1 &&
        rejected.child == -1 && rejected.master == -1 && rejected.pidfd == -1);
    puts("PASS replacement directory refused and exec failure closes the job");
    const int proc_dir = open("/proc", O_PATH | O_DIRECTORY | O_CLOEXEC);
    struct stat proc_info = {0};
    REQUIRE(proc_dir >= 3 && fstat(proc_dir, &proc_info) == 0);
    struct project_identity proc = { proc_info.st_dev, proc_info.st_ino };
    REQUIRE(open_owned_pty(&rejected, proc_dir, proc, probe, active_lifetime[0], args, env) == -1 &&
        rejected.child == -1 && rejected.master == -1);
    puts("PASS fstatfs rejects an unsupported filesystem even with exact descriptor identity");
    int revocation[2] = {-1, -1};
    REQUIRE(socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, revocation) == 0);
    char marker_mode[] = "marker";
    char *const marker_args[] = {image, marker_mode, NULL};
    const char marker[] = ".braskit-reporter-exec";
    REQUIRE(open_owned_pty(&rejected, cwd, pinned, probe, active_lifetime[0], marker_args, env) == 0);
    struct pollfd fixture = { .fd = rejected.pidfd, .events = POLLIN };
    REQUIRE(poll(&fixture, 1, 1000) == 1 && stop_owned_pty(&rejected) == 0 &&
        unlinkat(cwd, marker, 0) == 0);
    revoke_at_permit = revocation[1];
    REQUIRE(open_owned_pty(&rejected, cwd, pinned, probe, revocation[0], marker_args, env) == -1 &&
        revoke_at_permit == -1 && rejected.child == -1 && rejected.master == -1 &&
        faccessat(cwd, marker, F_OK, 0) == -1 && errno == ENOENT);
    REQUIRE(close(revocation[0]) == 0);
    puts("PASS closing the direct lifeline at the deterministic pre-permit barrier prevents exec");
    char group[] = "group", foreground[] = "foreground";
    check_pty(cwd, pinned, probe, active_lifetime[0], mode);
    check_pty(cwd, pinned, probe, active_lifetime[0], group);
    check_pty(cwd, pinned, probe, active_lifetime[0], foreground);
    struct pollfd observed = { .fd = unrelated, .events = POLLIN };
    REQUIRE(poll(&observed, 1, 0) == 0);
    /* Test teardown of our explicitly created out-of-session canary, unrelated to the target PTY. */
    REQUIRE(pidfd_send_signal(unrelated, SIGTERM, NULL, 0) == 0 && waitpid(canary, NULL, 0) == canary);
    puts("PASS unrelated live session not signaled by either terminal stop");
    return 0;
}
