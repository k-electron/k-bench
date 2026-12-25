// The Helper: starts the Installed instance's tmux server and stays running, so that macOS
// holds this app responsible for every Session (ADR-0012). Run by its own LaunchAgent as
//
//   k-bench <tmux> <socket name> <state folder>
//
// The owner's access to protected folders belongs to this exact build. An install replaces
// their Helper only when CFBundleVersion in Info.plist differs, so:
// - a change here reaches owners only once that number is raised;
// - raising it makes every owner allow the folders again.
// Keep it small, and put anything that can live in the server there instead.
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/event.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

static const char *tmux, *socket_name, *state_dir;

/** The folders macOS protects one by one, under the owner's home folder. */
static const struct {
  const char *name, *path;
} folders[] = {
    {"Documents", "Documents"},
    {"Desktop", "Desktop"},
    {"Downloads", "Downloads"},
    {"iCloud Drive", "Library/Mobile Documents/com~apple~CloudDocs"},
};
enum { FOLDER_COUNT = sizeof folders / sizeof *folders };

/** Replaces `name` in the state folder in one step, so a reader never sees half of it. */
static void write_state(const char *name, const char *text) {
  char path[PATH_MAX], temporary[PATH_MAX];
  snprintf(path, sizeof path, "%s/%s", state_dir, name);
  snprintf(temporary, sizeof temporary, "%s/%s.tmp", state_dir, name);
  FILE *file = fopen(temporary, "w");
  if (!file) return;
  int written = fputs(text, file) >= 0;
  if (fclose(file) == 0 && written) rename(temporary, path);
}

/**
 * Opens each protected folder and records in access.json whether macOS let it. The first
 * time, macOS asks the owner, and the open waits for their answer; after that it doesn't ask.
 */
static void check_access(void) {
  const char *home = getenv("HOME");
  if (!home) return;
  char answers[512] = "", json[600];
  write_state("access.json", "{\"done\":false,\"folders\":{}}\n");
  for (int i = 0; i < FOLDER_COUNT; i++) {
    char path[PATH_MAX];
    struct stat info;
    snprintf(path, sizeof path, "%s/%s", home, folders[i].path);
    if (stat(path, &info) != 0) continue; // Not every Mac has iCloud Drive.
    DIR *folder = opendir(path);
    if (folder) closedir(folder);
    size_t length = strlen(answers);
    snprintf(answers + length, sizeof answers - length, "%s\"%s\":\"%s\"",
             length ? "," : "", folders[i].name, folder ? "allowed" : "denied");
    snprintf(json, sizeof json, "{\"done\":false,\"folders\":{%s}}\n", answers);
    write_state("access.json", json);
  }
  snprintf(json, sizeof json, "{\"done\":true,\"folders\":{%s}}\n", answers);
  write_state("access.json", json);
}

/** Checks the folders at the start, then again on every SIGUSR1, which an install sends. */
static void *watch_access(void *signals) {
  int received;
  do check_access();
  while (sigwait(signals, &received) == 0);
  return NULL;
}

/** Starts tmux with `arguments`, its output going to `output` unless that is negative. */
static pid_t start_tmux(char *const arguments[], int output) {
  posix_spawnattr_t attributes;
  posix_spawn_file_actions_t actions;
  sigset_t none;
  pid_t pid;
  sigemptyset(&none);
  posix_spawnattr_init(&attributes);
  // The signals this app blocks for itself must reach tmux and the Sessions.
  posix_spawnattr_setsigmask(&attributes, &none);
  posix_spawnattr_setflags(&attributes, POSIX_SPAWN_SETSIGMASK);
  posix_spawn_file_actions_init(&actions);
  if (output >= 0) {
    posix_spawn_file_actions_adddup2(&actions, output, STDOUT_FILENO);
    posix_spawn_file_actions_addopen(&actions, STDERR_FILENO, "/dev/null", O_WRONLY, 0);
  }
  int error = posix_spawnp(&pid, tmux, &actions, &attributes, arguments, environ);
  posix_spawn_file_actions_destroy(&actions);
  posix_spawnattr_destroy(&attributes);
  return error ? -1 : pid;
}

static void wait_for_exit(pid_t pid) {
  while (waitpid(pid, NULL, 0) < 0 && errno == EINTR) continue;
}

/** The process ID of the tmux server on the socket, whoever started it, or 0 for none. */
static pid_t running_server(void) {
  char *const arguments[] = {"tmux", "-N", "-L", (char *)socket_name,
                             "display-message", "-p", "#{pid}", NULL};
  int ends[2];
  char text[32] = "";
  if (pipe(ends) != 0) return 0;
  fcntl(ends[0], F_SETFD, FD_CLOEXEC);
  fcntl(ends[1], F_SETFD, FD_CLOEXEC);
  pid_t pid = start_tmux(arguments, ends[1]);
  close(ends[1]);
  if (pid > 0) {
    FILE *output = fdopen(ends[0], "r");
    if (output) {
      if (!fgets(text, sizeof text, output)) text[0] = '\0';
      fclose(output);
    }
    wait_for_exit(pid);
  } else {
    close(ends[0]);
  }
  return (pid_t)strtol(text, NULL, 10);
}

/** Waits for a process that isn't this one's child to exit. */
static void wait_for_other(pid_t pid) {
  int queue = kqueue();
  struct kevent event;
  EV_SET(&event, pid, EVFILT_PROC, EV_ADD | EV_ONESHOT, NOTE_EXIT, 0, NULL);
  // Registering fails when the process has already gone.
  if (queue >= 0 && kevent(queue, &event, 1, NULL, 0, NULL) == 0) {
    while (kevent(queue, NULL, 0, &event, 1, NULL) < 0 && errno == EINTR) continue;
  }
  if (queue >= 0) close(queue);
}

/** Runs the tmux server until it ends. `-D` keeps it a child, and running with no Sessions. */
static void run_server(void) {
  char *const arguments[] = {"tmux", "-u", "-L", (char *)socket_name, "-D", NULL};
  pid_t pid = start_tmux(arguments, -1);
  if (pid < 0) return;
  // Said only once it answers, so tmux.pid never names one that lost the socket to another.
  for (int attempt = 0; attempt < 50; attempt++) {
    pid_t running = running_server();
    if (running == pid) {
      char text[32];
      snprintf(text, sizeof text, "%d\n", pid);
      write_state("tmux.pid", text);
      break;
    }
    if (running > 0) break;
    usleep(100 * 1000);
  }
  wait_for_exit(pid);
}

int main(int count, char *arguments[]) {
  if (count != 4) {
    fprintf(stderr, "usage: k-bench <tmux> <socket name> <state folder>\n");
    return 2;
  }
  tmux = arguments[1];
  socket_name = arguments[2];
  state_dir = arguments[3];
  // Started from inside tmux, as in the tests, it must not think it is nested.
  unsetenv("TMUX");
  unsetenv("TMUX_PANE");

  static sigset_t check_again;
  sigemptyset(&check_again);
  sigaddset(&check_again, SIGUSR1);
  pthread_sigmask(SIG_BLOCK, &check_again, NULL);
  pthread_t thread;
  pthread_create(&thread, NULL, watch_access, &check_again);

  for (;;) {
    // One already running is an earlier k-bench's, or outlived an earlier run of this app.
    // It holds Sessions, so it is left alone until it ends.
    pid_t running = running_server();
    if (running > 0) wait_for_other(running);
    else run_server();
    sleep(1);
  }
}
