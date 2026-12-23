#define _GNU_SOURCE
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <unistd.h>

static void interrupted(int signo) {
    (void)signo;
    const int old_errno = errno;
    static const char ok[] = "\nBK_INT_OK\n";
    if (write(STDOUT_FILENO, ok, sizeof ok - 1) != (ssize_t)(sizeof ok - 1)) _exit(22);
    errno = old_errno;
}

int main(int argc, char **argv) {
    if (argc != 2 || strcmp(argv[1], "io") || !getuid() || geteuid() != getuid() ||
            !isatty(0) || !isatty(1) || !isatty(2) || tcgetpgrp(0) != getpgrp())
        return 21;
    struct sigaction sa = { .sa_handler = interrupted, .sa_flags = SA_RESTART };
    if (sigemptyset(&sa.sa_mask) || sigaction(SIGINT, &sa, NULL)) return 22;
    alarm(45);
    puts("BRASKIT_FIXTURE_READY \x1b[31mCOLOR_CELL\x1b[0m");
    puts("\x1b]0;BRASKIT_SUPPRESSED_TITLE\x07\x1b]52;c;VGVzdA==\x07");
    printf("BK_PID:%ld:END\n", (long)getpid());
    fflush(stdout);
    for (;;) {
        char line[32] = {0};
        if (!fgets(line, sizeof line, stdin)) return ferror(stdin) ? 23 : 0;
        if (!strcmp(line, "PING\n")) puts("BRASKIT_FIXTURE_PONG");
        else if (!strcmp(line, "UTF:\xc3\xa9\xe6\xb0\xb4\n"))
            puts("BK_UTF8_OK:\xc3\xa9\xe6\xb0\xb4");
        else if (!strcmp(line, "SIZE1\n") || !strcmp(line, "SIZE2\n")) {
            struct winsize ws = {0};
            if (ioctl(STDIN_FILENO, TIOCGWINSZ, &ws) || !ws.ws_col || !ws.ws_row) return 24;
            printf("BK_S%c:%u,%u:END\n", line[4], (unsigned)ws.ws_col, (unsigned)ws.ws_row);
        } else puts("BRASKIT_FIXTURE_OTHER_INPUT");
        fflush(stdout);
    }
}
