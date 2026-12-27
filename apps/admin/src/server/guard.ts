/** Which requests are answered at all. */

import type { IncomingHttpHeaders } from "node:http";

/** The names under which a browser on this machine reaches it. */
const OWN_NAMES = ["localhost", "127.0.0.1", "[::1]"];

/** Pages and their files, which say nothing about anybody. Everything else is under this path. */
export const isApi = (url: string) => /^\/api(?:[/?]|$)/.test(url);

const hostname = (host: string) => host.replace(/:\d+$/, "").toLowerCase();

/**
 * Tells why a request is refused, or undefined. Every website that is open in a browser can send
 * requests to this machine, and one can even give its own name this machine's address. So the
 * request must name an address of this app, and must not come from another page.
 */
export function refusal(
  { url, headers }: { url: string; headers: IncomingHttpHeaders },
  publicUrl?: string,
): string | undefined {
  const { host = "", origin } = headers;
  const names = [...OWN_NAMES, ...(publicUrl ? [new URL(publicUrl).hostname.toLowerCase()] : [])];
  if (!names.includes(hostname(host)))
    return "This address is not one of the admin app. Set AF_ADMIN_URL to the address that people open.";
  if (origin !== undefined && !sameHost(origin, host))
    return "Requests from other websites are refused.";
  // Browsers say where a request comes from. Only a link to a page may come from elsewhere.
  const site = headers["sec-fetch-site"];
  if (isApi(url) && typeof site === "string" && site !== "same-origin" && site !== "none")
    return "Requests from other websites are refused.";
  return undefined;
}

/** `Origin: null` is that of a page that hides where it comes from. */
function sameHost(origin: string, host: string) {
  if (!URL.canParse(origin)) return false;
  // A host without a port and one with the usual port are the same.
  const { protocol, host: from } = new URL(origin);
  return URL.canParse(`${protocol}//${host}`) && new URL(`${protocol}//${host}`).host === from;
}
