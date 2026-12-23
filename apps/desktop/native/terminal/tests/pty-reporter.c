#define _GNU_SOURCE

#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

static void resistant(void) {
    if (signal(SIGHUP, SIG_IGN) == SIG_ERR || signal(SIGTERM, SIG_IGN) == SIG_ERR) _exit(30);
    alarm(3);  /* Only a bounded benign reporter; no persistent test jobs. */
}

int main(int argc, char **argv) {
    struct stat root = {0};
    struct winsize geometry = {0};
    struct sigaction default_hup = {0};
    if (argc != 2 || stat(".", &root) != 0 || !isatty(0) || !isatty(1) || !isatty(2) ||
        getsid(0) != getpid() || getpgrp() != getpid() || tcgetpgrp(0) != getpgrp() ||
        fcntl(42, F_GETFD) != -1 || errno != EBADF || getenv("BRASKIT_SYNTHETIC_APP_SECRET") ||
        ioctl(0, TIOCGWINSZ, &geometry) != 0 || geometry.ws_col != 80 || geometry.ws_row != 24 ||
        sigaction(SIGHUP, NULL, &default_hup) != 0 || default_hup.sa_handler != SIG_DFL)
        return 20;
    if (strcmp(argv[1], "marker") == 0) {
        const int marker = open(".braskit-reporter-exec", O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0600);
        return marker >= 0 && close(marker) == 0 ? 0 : 29;
    }
    resistant();
    printf("ROOT %" PRIuMAX " %" PRIuMAX "\n", (uintmax_t)root.st_dev, (uintmax_t)root.st_ino);
    fflush(stdout);
    if (strcmp(argv[1], "io") == 0) {
        char input[16] = {0};
        if (!fgets(input, sizeof(input), stdin) || strcmp(input, "PING\n") != 0 ||
            ioctl(0, TIOCGWINSZ, &geometry) != 0 || geometry.ws_col != 93 || geometry.ws_row != 29)
            return 21;
        puts("PONG 93x29");
        fflush(stdout);
    } else {
        int sync[2];
        if (pipe2(sync, O_CLOEXEC) != 0) return 22;
        pid_t member = fork();
        if (member < 0) return 23;
        if (!member) {
            (void)close(sync[0]);
            resistant();
            if (strcmp(argv[1], "foreground") == 0 &&
                (setpgid(0, 0) != 0 || signal(SIGTTOU, SIG_IGN) == SIG_ERR ||
                    tcsetpgrp(0, getpgrp()) != 0)) _exit(25);
            if (write(sync[1], "R", 1) != 1) _exit(26);
            (void)close(sync[1]);
            for (;;) pause();
        }
        (void)close(sync[1]);
        char ready = 0;
        if (read(sync[0], &ready, 1) != 1 || ready != 'R') return 24;
        (void)close(sync[0]);
        printf("MEMBER %ld\n", (long)member);
        fflush(stdout);
    }
    for (;;) pause();
}
