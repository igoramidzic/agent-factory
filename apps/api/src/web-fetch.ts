/**
 * Reads one public web page for a chat. The model chooses the address, so this
 * is where "public" is enforced: only http and https, never an address on this
 * machine, a private network or a cloud metadata service, and every redirect is
 * checked the same way before it is followed.
 *
 * Through a proxy (AF_CHAT_WEB_PROXY) the proxy resolves the host and decides
 * what is reachable. The checks here still run first, but cannot pin the address.
 */

import { lookup } from "node:dns";
import { lookup as resolveAll } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import type { WebFetch } from "@af/core";

const MAX_BYTES = 1024 * 1024;
const MAX_TEXT = 12_000;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 15_000;
const PROXIED_DNS_TIMEOUT_MS = 2_000;

const blocked = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const)
  blocked.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  blocked.addSubnet(network, prefix, "ipv6");
const unicast = new BlockList();
unicast.addSubnet("2000::", 3, "ipv6");

export function publicAddress(address: string): boolean {
  if (isIP(address) === 4) return !blocked.check(address, "ipv4");
  return (
    isIP(address) === 6 &&
    !address.includes("%") &&
    unicast.check(address, "ipv6") &&
    !blocked.check(address, "ipv6")
  );
}

function publicHost(host: string): boolean {
  const name = host
    .replace(/\.$/, "")
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
  if (isIP(name)) return publicAddress(name);
  return (
    name.includes(".") &&
    !/(^|\.)(localhost|local|internal|intranet|corp|lan|home|test|invalid)$/.test(name)
  );
}

// Connect only to one of the answers already vetted for this hop. Preserve the
// original URL for TLS hostname verification and the HTTP Host header.
function pinnedLookup(answers: string[]): LookupFunction {
  const addresses = answers.map((address) => ({ address, family: isIP(address) }));
  return (_, options, callback) => {
    if (options.all) return callback(null, addresses);
    const first = addresses[0]!;
    callback(null, first.address, first.family);
  };
}

// Only the proxy's own name may be resolved, so a page is never fetched around it.
function proxyLookup(proxy: string): LookupFunction {
  const { hostname } = new URL(proxy);
  return (host, options, callback) => {
    if (host === hostname) return lookup(host, options, callback);
    callback(new Error("Blocked address"), "", 0);
  };
}

async function resolveHost(
  resolve: (host: string) => Promise<string[]>,
  host: string,
  signal: AbortSignal,
) {
  let cancel: () => void;
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(new Error("Web fetch cancelled", { cause: signal.reason }));
    signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([resolve(host), aborted]);
  } finally {
    signal.removeEventListener("abort", cancel!);
  }
}

/** Whether NO_PROXY names this host or a domain above it: such hosts are internal. */
function bypassesProxy(host: string): boolean {
  const name = host.replace(/\.$/, "").toLowerCase();
  return `${process.env.no_proxy ?? ""},${process.env.NO_PROXY ?? ""}`
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean)
    .some((entry) => {
      if (entry === "*") return true;
      const domain = entry.replace(/:\d+$/, "").replace(/^\*?\./, "");
      return name === domain || name.endsWith("." + domain);
    });
}

/** The configured proxy for a page, after the checks that are possible without pinning. */
async function proxyFor(
  url: URL,
  resolve: (host: string) => Promise<string[]>,
  signal: AbortSignal,
): Promise<string> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) || bypassesProxy(host)) throw new Error("Blocked address");
  // Behind a proxy a service often cannot resolve public names, so no answer is
  // fine. An answer that is not public means the name is internal.
  const answers = await resolveHost(
    resolve,
    host,
    AbortSignal.any([signal, AbortSignal.timeout(PROXIED_DNS_TIMEOUT_MS)]),
  ).catch(() => []);
  signal.throwIfAborted();
  if (!answers.every(publicAddress)) throw new Error("Blocked address");
  const env = process.env;
  const proxy =
    url.protocol === "https:"
      ? (env.https_proxy ?? env.HTTPS_PROXY)
      : (env.http_proxy ?? env.HTTP_PROXY);
  if (!proxy) throw new Error("No proxy for this address");
  return proxy;
}

const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** The readable text of a page: no markup, scripts or styling. */
export function pageText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, " ")
    .replace(/<\/(p|div|section|article|li|tr|h[1-6]|pre|table|ul|ol|blockquote)\s*>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^<>]*>/g, " ")
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code: string) => {
      if (code[0] !== "#") return entities[code.toLowerCase()] ?? whole;
      const point = code[1]?.toLowerCase() === "x" ? parseInt(code.slice(2), 16) : +code.slice(1);
      return point > 31 && point < 0x110000 ? String.fromCodePoint(point) : " ";
    })
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

interface Page {
  status: number;
  location?: string;
  type: string;
  body: Buffer;
  truncated: boolean;
}

export interface WebFetchOptions {
  /** A proxy could resolve the host again to a different address. */
  proxied?: boolean;
  /** Send pages through that proxy anyway and leave the final decision to it. */
  allowProxy?: boolean;
  /** Test seams. */
  resolve?: (host: string) => Promise<string[]>;
  request?: (
    url: URL,
    signal: AbortSignal,
    lookup: LookupFunction,
    proxy?: string,
  ) => Promise<Page>;
}

/**
 * Whether this process sends its requests through a proxy. A proxy resolves the
 * host again itself, so the address that was checked cannot be the one it reaches.
 */
export function webProxied(): boolean {
  return Boolean(
    (process.env.NODE_USE_ENV_PROXY === "1" ||
      process.execArgv.includes("--use-env-proxy") ||
      process.env.NODE_OPTIONS?.includes("--use-env-proxy")) &&
    (process.env.HTTPS_PROXY ??
      process.env.https_proxy ??
      process.env.HTTP_PROXY ??
      process.env.http_proxy),
  );
}

export function createWebFetch(options: WebFetchOptions = {}): WebFetch {
  const proxied = options.proxied ?? webProxied();
  const resolve =
    options.resolve ??
    (async (host: string) => (await resolveAll(host, { all: true })).map((entry) => entry.address));

  function send(
    url: URL,
    signal: AbortSignal,
    lookup: LookupFunction,
    proxy?: string,
  ): Promise<Page> {
    return new Promise((done, fail) => {
      const client = url.protocol === "https:" ? https : http;
      const request = client.request(
        url,
        {
          method: "GET",
          signal,
          headers: {
            accept: "text/html,text/plain,application/json;q=0.9,*/*;q=0.5",
            "accept-encoding": "identity",
            "user-agent": "agent-factory-chat/1.0",
          },
          agent: proxy
            ? new client.Agent({ proxyEnv: { HTTP_PROXY: proxy, HTTPS_PROXY: proxy } })
            : false,
          lookup,
        },
        (response) => {
          const chunks: Buffer[] = [];
          let size = 0;
          let truncated = false;
          const finish = () =>
            done({
              status: response.statusCode ?? 0,
              location: response.headers.location,
              type: String(response.headers["content-type"] ?? ""),
              body: Buffer.concat(chunks),
              truncated,
            });
          response.on("data", (chunk: Buffer) => {
            if (truncated) return;
            const room = MAX_BYTES - size;
            chunks.push(chunk.subarray(0, room));
            size += Math.min(room, chunk.length);
            if (chunk.length >= room) {
              truncated = true;
              finish();
              response.destroy();
            }
          });
          response.on("end", () => {
            if (!truncated) finish();
          });
          response.on("error", fail);
        },
      );
      request.on("error", fail);
      request.end();
    });
  }
  const request = options.request ?? send;

  return async (address, stop) => {
    const signal = AbortSignal.any([stop, AbortSignal.timeout(TIMEOUT_MS)]);
    let url = new URL(address);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!/^https?:$/.test(url.protocol) || url.username || url.password)
        throw new Error("Unsupported address");
      if (!publicHost(url.hostname)) throw new Error("Blocked address");
      signal.throwIfAborted();
      if (proxied && !options.allowProxy)
        throw new Error("Cannot pin a web address through a proxy");
      let page: Page;
      if (proxied) {
        const proxy = await proxyFor(url, resolve, signal);
        page = await request(url, signal, proxyLookup(proxy), proxy);
      } else {
        const host = url.hostname.replace(/^\[|\]$/g, "");
        const answers = isIP(host) ? [host] : await resolveHost(resolve, host, signal);
        if (!answers.length || !answers.every(publicAddress)) throw new Error("Blocked address");
        signal.throwIfAborted();
        page = await request(url, signal, pinnedLookup(answers));
      }
      signal.throwIfAborted();
      if (page.status >= 300 && page.status < 400 && page.location) {
        url = new URL(page.location, url);
        continue;
      }
      if (page.status < 200 || page.status >= 300) throw new Error("HTTP " + page.status);
      const type = page.type.toLowerCase();
      if (!/^(text\/|application\/(json|xml|xhtml\+xml|[\w.+-]+\+(json|xml)))/.test(type))
        throw new Error("Not a text page");
      const raw = new TextDecoder("utf-8").decode(page.body);
      const text = /html/.test(type) ? pageText(raw) : raw.trim();
      // Control characters and invisible formatting never reach the model.
      const clean = text.replace(/[^\P{Cc}\n\t]|\p{Cf}|\p{Cs}/gu, "");
      return (
        clean.slice(0, MAX_TEXT) +
        (page.truncated || clean.length > MAX_TEXT ? "\n[Page cut short here]" : "")
      );
    }
    throw new Error("Too many redirects");
  };
}
