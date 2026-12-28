/** Which requests are answered at all. */

import type { IncomingHttpHeaders } from "node:http";

/** The names under which a browser on this machine reaches it. */
const OWN_NAMES = ["localhost", "127.0.0.1", "[::1]"];

const ELSEWHERE = "Requests from other websites are refused.";

const hostname = (host: string) => host.replace(/:\d+$/, "").toLowerCase();

/**
 * Tells why a request is refused, or undefined. Every website that is open in a browser can send
 * requests to this machine, and one can even give its own name this machine's address. So the
 * request must name an address of this app, and must not come from another page.
 */
export function refusal(
  { host = "", origin }: IncomingHttpHeaders,
  publicUrl?: string,
): string | undefined {
  const names = [...OWN_NAMES, ...(publicUrl ? [new URL(publicUrl).hostname.toLowerCase()] : [])];
  if (!names.includes(hostname(host)))
    return "This address is not one of the admin app. Set AF_ADMIN_URL to the address that people open.";
  if (origin !== undefined && !sameHost(origin, host)) return ELSEWHERE;
  return undefined;
}

/**
 * The same for what the pages ask for. Another website may have a link to a page, which says nothing
 * about anybody. Browsers say where a request comes from.
 */
export function dataRefusal({ "sec-fetch-site": site }: IncomingHttpHeaders): string | undefined {
  return site === undefined || site === "same-origin" || site === "none" ? undefined : ELSEWHERE;
}

/** `Origin: null` is that of a page that hides where it comes from. */
function sameHost(origin: string, host: string) {
  if (!URL.canParse(origin)) return false;
  // A host without a port and one with the usual port are the same.
  const { protocol, host: from } = new URL(origin);
  return URL.canParse(`${protocol}//${host}`) && new URL(`${protocol}//${host}`).host === from;
}
