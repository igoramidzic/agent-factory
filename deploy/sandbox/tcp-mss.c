/*
 * Keeps a Cloud Run sandbox's TCP packets small enough for the way out.
 *
 * A sandbox's network interface takes 1500 byte packets, but Cloud Run's route
 * out carries 1280. Larger ones are lost, so TLS connections hang and are then
 * reset. Google's workaround is to cap the segment size before each connect():
 * https://docs.cloud.google.com/run/docs/known-issues
 *
 * Built without the C library, so that one copy loads in any image. It has no
 * effect on statically linked programs, Go programs or UDP.
 */
#include <errno.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <unistd.h>

int connect(int fd, const struct sockaddr *address, socklen_t length) {
  if (address && length >= sizeof(sa_family_t) &&
      (address->sa_family == AF_INET || address->sa_family == AF_INET6)) {
    int saved = errno, size = 1240;
    setsockopt(fd, IPPROTO_TCP, TCP_MAXSEG, &size, sizeof size);
    errno = saved;
  }
  return syscall(SYS_connect, fd, address, length);
}
