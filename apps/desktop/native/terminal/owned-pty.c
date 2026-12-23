#define _GNU_SOURCE
#include "owned-pty.h"

#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <pty.h>
#include <signal.h>
#include <stdbool.h>
#include <sys/ioctl.h>
#include <sys/pidfd.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <sys/vfs.h>
#include <time.h>
#include <unistd.h>

#ifndef PIDFD_SIGNAL_PROCESS_GROUP
/* Linux UAPI include/uapi/linux/pidfd.h; capability is still tested at runtime. */
#define PIDFD_SIGNAL_PROCESS_GROUP (1U << 2)
#endif

static bool local_filesystem(int fd) {
    struct statfs actual = {0};
    if (fstatfs(fd, &actual) != 0) return false;
    switch ((unsigned long)actual.f_type) {
    case 0x0000ef53UL: /* ext */
    case 0x58465342UL: /* XFS */
    case 0x9123683eUL: /* Btrfs */
    case 0x01021994UL: /* tmpfs */
    case 0x794c7630UL: /* overlayfs, fixture and supported local profiles */
        return true;
    default: return false;
    }
}

static bool lifeline_held(int lifetime) {
    struct pollfd signal = { .fd = lifetime, .events = POLLIN };
    return lifetime >= 3 && poll(&signal, 1, 0) == 0;
}

static bool directory_is(int fd, struct project_identity expected) {
    struct stat actual = {0};
    return fstat(fd, &actual) == 0 && S_ISDIR(actual.st_mode) &&
        actual.st_dev == expected.device && actual.st_ino == expected.inode && local_filesystem(fd);
}

static int64_t elapsed_ms(void) {
    struct timespec now = {0};
    if (clock_gettime(CLOCK_MONOTONIC, &now) != 0) return -1;
    return (int64_t)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

static int wait_readable_or_revoke(int fd, int lifetime, int ms) {
    const int64_t start = elapsed_ms();
    if (start < 0) return -1;
    struct pollfd events[] = {
        { .fd = lifetime, .events = POLLIN },
        { .fd = fd, .events = POLLIN },
    };
    for (;;) {
        const int64_t now = elapsed_ms();
        if (now < 0 || now >= start + ms) return 0;
        const int ready = poll(events, 2, (int)(start + ms - now));
        if (ready < 0 && errno == EINTR) continue;
        if (ready <= 0) return ready;
        return events[0].revents || !(events[1].revents & (POLLIN | POLLHUP)) ? -1 : ready;
    }
}

static void close_fd(int *fd) {
    if (*fd >= 0) {
        const int owned = *fd;
        *fd = -1;
        (void)close(owned);
    }
}

static void child_start(int slave, int ready, int permit, pid_t expected_parent, int dirfd,
                        struct project_identity approved, int executable, int lifetime,
                        char *const argv[], char *const env[]) {
    const struct sigaction reset = { .sa_handler = SIG_DFL };
    const char setup = 'R';
    char allowed = 0;
    sigset_t no_blocked;
    if (sigaction(SIGPIPE, &reset, NULL) != 0 || sigemptyset(&no_blocked) != 0 ||
        sigprocmask(SIG_SETMASK, &no_blocked, NULL) != 0 || setsid() < 0 ||
        prctl(PR_SET_PDEATHSIG, SIGHUP) != 0 || getppid() != expected_parent ||
        ioctl(slave, TIOCSCTTY, 0) != 0 || !directory_is(dirfd, approved) ||
        fchdir(dirfd) != 0) _exit(111);
    const int current = open(".", O_PATH | O_DIRECTORY | O_CLOEXEC);
    if (current < 0 || !directory_is(current, approved)) _exit(111);
    (void)close(current);
    if (dup2(slave, STDIN_FILENO) < 0 || dup2(slave, STDOUT_FILENO) < 0 ||
        dup2(slave, STDERR_FILENO) < 0 || close_range(3u, UINT_MAX, CLOSE_RANGE_CLOEXEC) != 0 ||
        write(ready, &setup, 1) != 1 || read(permit, &allowed, 1) != 1 ||
        allowed != 'Y' || getppid() != expected_parent || !lifeline_held(lifetime)) _exit(111);
    (void)close(permit);
    /* The same preopened ELF is executed; close-on-exec drops every descriptor except 0-2.
     * On success the private setup writer closes; on exec failure an explicit byte precedes EOF. */
    fexecve(executable, argv, env);
    const char failed = 'F';
    if (write(ready, &failed, 1) != 1) _exit(114);
    _exit(112);
}

static int bounded_reap(pid_t child, int milliseconds) {
    const int64_t start = elapsed_ms();
    if (start < 0) return -1;
    struct timespec pause = { .tv_nsec = 10000000 };
    for (;;) {
        const pid_t seen = waitpid(child, NULL, WNOHANG);
        if (seen == child) return 0;
        if (seen < 0 && errno != EINTR) return -1;
        const int64_t now = elapsed_ms();
        if (now < 0 || now >= start + milliseconds) return -1;
        (void)nanosleep(&pause, NULL);
    }
}

int open_owned_pty(struct owned_pty *p, int dirfd, struct project_identity project,
                   int executable, int lifetime, char *const argv[], char *const env[]) {
    int tty = -1, ready[2] = {-1, -1}, permit[2] = {-1, -1};
    const struct winsize initial = { .ws_row = 24, .ws_col = 80 };
    const pid_t parent = getpid();
    bool group_verified = false;
    char status = 0;
    if (p->child != -1 || p->pidfd != -1 || p->master != -1 || dirfd < 3 ||
        executable < 3 || !lifeline_held(lifetime) || !directory_is(dirfd, project)) return -1;
    if (pipe2(ready, O_CLOEXEC) != 0 || pipe2(permit, O_CLOEXEC) != 0 ||
        openpty(&p->master, &tty, NULL, NULL, &initial) != 0 ||
        fcntl(p->master, F_SETFD, FD_CLOEXEC) != 0 ||
        fcntl(p->master, F_SETFL, O_NONBLOCK) != 0) goto failed;
    p->child = fork();
    if (p->child < 0) goto failed;
    if (!p->child) {
        close_fd(&p->master);
        close_fd(&ready[0]);
        close_fd(&permit[1]);
        child_start(tty, ready[1], permit[0], parent, dirfd, project, executable, lifetime, argv, env);
        _exit(113);
    }
    close_fd(&tty);
    close_fd(&ready[1]);
    close_fd(&permit[0]);
    /* This direct child cannot be reaped by anyone else in the supervisor. It has no
     * permission to exec until its own pidfd + group signal flag have been confirmed. */
    p->pidfd = pidfd_open(p->child, 0);
    if (p->pidfd < 0 || wait_readable_or_revoke(ready[0], lifetime, 1500) <= 0 ||
        read(ready[0], &status, 1) != 1 || status != 'R' ||
        getsid(p->child) != p->child || getpgid(p->child) != p->child ||
        pidfd_send_signal(p->pidfd, 0, NULL, PIDFD_SIGNAL_PROCESS_GROUP) != 0) goto failed;
    group_verified = true;
#ifdef BRASKIT_TERMINAL_TEST_HOOKS
    extern void braskit_test_before_permit(void);
    braskit_test_before_permit();
#endif
    // This parent permit is the launch linearization point; the child checks the
    // same live pipe again immediately before exec. There is no atomic EOF+exec
    // syscall. Revocation after permit is handled by ongoing native supervision.
    if (!lifeline_held(lifetime) || write(permit[1], "Y", 1) != 1) goto failed;
    close_fd(&permit[1]);
    if (wait_readable_or_revoke(ready[0], lifetime, 1500) <= 0 || read(ready[0], &status, 1) != 0)
        goto failed;
    close_fd(&ready[0]);
    return 0;

failed:
    close_fd(&tty);
    close_fd(&ready[0]); close_fd(&ready[1]);
    close_fd(&permit[0]); close_fd(&permit[1]);
    if (group_verified) (void)stop_owned_pty(p);
    else {
        close_fd(&p->master);
        if (p->pidfd >= 0) (void)pidfd_send_signal(p->pidfd, SIGKILL, NULL, 0);
        close_fd(&p->pidfd);
        if (p->child > 0 && bounded_reap(p->child, 1500) != 0) return -2;
        p->child = -1;
    }
    return p->child > 0 ? -2 : -1;
}

static int signal_group(int fd, int signal) {
    if (pidfd_send_signal(fd, signal, NULL, PIDFD_SIGNAL_PROCESS_GROUP) == 0)
        return 0;
    return errno == ESRCH ? 0 : -1;
}

int stop_owned_pty(struct owned_pty *p) {
    if (p->child < 0) return p->pidfd < 0 && p->master < 0 ? 0 : -1;
    close_fd(&p->master); /* Kernel hangs up associated slave; not a death guarantee. */
    if (p->pidfd < 0) return -1;
    const int term = signal_group(p->pidfd, SIGTERM);
    const int graceful = wait_readable_or_revoke(p->pidfd, -1, 400);
    /* Even if the leader exited, possible same-group members still get the signal through
     * the pinned process-group identity. No numeric PID/PGID fallback or session sweep. */
    const int kill_result = signal_group(p->pidfd, SIGKILL);
    if (wait_readable_or_revoke(p->pidfd, -1, 1400) <= 0 || bounded_reap(p->child, 200) != 0)
        return -1;
    p->child = -1;
    close_fd(&p->pidfd);
    return term == 0 && graceful >= 0 && kill_result == 0 ? 0 : -1;
}
