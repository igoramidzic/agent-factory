/** Work that the database gives to one service at a time, for as long as that shows it is there. */

/** Without a sign of life for this long, it goes to someone else. */
export const LEASE_SECONDS = 120;
/** Well within that time. */
const HEARTBEAT_MS = 20_000;

/** Renews a lease until `end`. `lost` ends once someone else has the work. */
export function keepLease(renew: () => Promise<boolean>): { lost: AbortSignal; end(): void } {
  const lost = new AbortController();
  const heartbeat = setInterval(() => {
    renew().then(
      (held) => held || lost.abort(),
      // The lease outlasts a short outage of the database.
      () => undefined,
    );
  }, HEARTBEAT_MS);
  return { lost: lost.signal, end: () => clearInterval(heartbeat) };
}
