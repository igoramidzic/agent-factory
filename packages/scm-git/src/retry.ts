import { RepositoryError } from "@af/core";

/** What gh and git print when the host never answered, as opposed to refusing. */
const NETWORK =
  /error connecting to|dial tcp|i\/o timeout|timed? ?out|connection (?:reset|refused)|no such host|could not resolve|failed to connect|network is unreachable|unexpected EOF/i;
const DELAYS_MS = [1000, 2000];

export const hostUnreachable = (stderr: string) => NETWORK.test(stderr);

/** Repeat a read the host never answered. Refusals and writes are never repeated. */
export async function retryRead<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (const delay of DELAYS_MS) {
    try {
      return await read();
    } catch (error) {
      if (!(error instanceof RepositoryError && error.code === "unreachable")) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
      signal?.throwIfAborted();
    }
  }
  return read();
}
