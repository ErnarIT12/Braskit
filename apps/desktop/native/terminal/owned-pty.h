#ifndef BRASKIT_OWNED_PTY_H
#define BRASKIT_OWNED_PTY_H

#include <stdint.h>
#include <sys/types.h>

struct project_identity { dev_t device; ino_t inode; };
struct owned_pty {
    pid_t child;  /* Direct child, only this supervisor may wait for it. */
    int pidfd;    /* Stable process and initial process group identity. */
    int master;   /* Only the supervisor owns the master, never the shell. */
};

#define OWNED_PTY_EMPTY ((struct owned_pty){ .child = -1, .pidfd = -1, .master = -1 })

/* Called by a dedicated single-threaded supervisor with all signals at default except SIGPIPE
 * ignored. The caller owns directory and image descriptors and argv/env are fixed by this
 * executable's policy, never supplied by IPC. dirfd is from trusted project selection. */
int open_owned_pty(struct owned_pty *p, int dirfd, struct project_identity project,
                   int executable, int lifeline, char *const argv[], char *const env[]);

/* Best effort hangup + forced termination request to the exact initial group. Successful
 * return proves only that the master is closed and the direct child was reaped. Distinct
 * foreground/background groups may outlive. Failure must poison the higher-level lease. */
int stop_owned_pty(struct owned_pty *p);

#endif
