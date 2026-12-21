import { createHash } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { get, type RequestOptions } from "node:https";
import { BlockList, isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { isAbsolute } from "node:path";
import { pnpmMirrorPolicySchema, type PnpmMirror } from "@af/core";

const timeoutMs = 60000;
const maxBytes = 128 * 1024 * 1024;
const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
function requireSafe(condition: unknown): asserts condition {
  if (!condition) throw Error("Unavailable dependency bundle");
}

// IPv4 only. Reject non-public ranges, special-purpose allocations, multicast
// and Azure's platform virtual IP, even when mixed with a public DNS answer.
const blocked = new BlockList();
for (const [ip, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.31.196.0", 24],
  ["192.52.193.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["192.175.48.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
  ["168.63.129.16", 32],
] as const)
  blocked.addSubnet(ip, prefix);

function approvedUrl(raw: string) {
  const url = new URL(raw);
  requireSafe(
    raw === url.href &&
      /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\/[\w./-]+$/.test(raw),
  );
  return url;
}

// Narrow seam for fixture transports. The requester never receives policy,
// project or lockfile data, just a fixed request pinned to a validated IP.
export const mirrorNetwork = {
  async resolve(host: string, signal: AbortSignal) {
    const resolver = new Resolver({ timeout: 4000, tries: 1 });
    const cancel = () => resolver.cancel();
    signal.throwIfAborted();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await resolver.resolve4(host);
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  },
  request(options: RequestOptions) {
    return new Promise<IncomingMessage>((resolve, reject) => {
      get(options, resolve).on("error", reject);
    });
  },
};

export async function publicAddress(host: string, signal: AbortSignal) {
  const addresses = await mirrorNetwork.resolve(host, signal);
  const local = new Set(
    Object.values(networkInterfaces()).flatMap((list) => list?.map((n) => n.address) ?? []),
  );
  requireSafe(
    addresses.length && addresses.every((ip) => isIPv4(ip) && !blocked.check(ip) && !local.has(ip)),
  );
  signal.throwIfAborted();
  return addresses[0]!;
}

async function download(raw: string, expected: string, signal: AbortSignal) {
  const url = approvedUrl(raw);
  const address = await publicAddress(url.hostname, signal);
  // No second DNS lookup, shared agents, environment proxies, cookies or
  // redirects. TLS SNI and certificate verification use the original host.
  const response = await mirrorNetwork.request({
    hostname: address,
    family: 4,
    port: 443,
    servername: url.hostname,
    path: url.pathname,
    method: "GET",
    headers: { Host: url.hostname },
    rejectUnauthorized: true,
    agent: false,
    signal,
  });
  try {
    requireSafe(
      response.statusCode === 200 &&
        !response.headers["content-encoding"] &&
        Number(response.headers["content-length"] ?? 0) <= maxBytes,
    );
    const data: Buffer[] = [];
    let size = 0;
    for await (const chunk of response) {
      signal.throwIfAborted();
      requireSafe(Buffer.isBuffer(chunk) && (size += chunk.length) <= maxBytes);
      data.push(chunk);
    }
    const bytes = Buffer.concat(data, size);
    requireSafe(size > 0 && sha(bytes) === expected);
    return bytes;
  } finally {
    response.destroy();
  }
}

async function entries(file: string, repoId: string, signal: AbortSignal) {
  signal.throwIfAborted();
  requireSafe(isAbsolute(file));
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await fd.stat();
    requireSafe(
      info.isFile() &&
        info.size <= 128 * 1024 &&
        !(info.mode & 0o022) &&
        (info.uid === 0 || info.uid === process.getuid?.()),
    );
    const data = Buffer.alloc(info.size + 1);
    requireSafe((await fd.read(data)).bytesRead === info.size);
    const policy = pnpmMirrorPolicySchema.parse(JSON.parse(data.toString("utf8", 0, info.size)));
    for (const entry of policy.bundles) approvedUrl(entry.url);
    return policy.bundles.filter((e) => e.repositoryId === repoId);
  } finally {
    await fd.close();
  }
}

const checkLock = [
  "set -eo pipefail",
  "test -f pnpm-lock.yaml && ! test -L pnpm-lock.yaml || exit 0",
  "git cat-file -e HEAD:pnpm-lock.yaml 2>/dev/null || exit 0",
  "git cat-file blob HEAD:pnpm-lock.yaml | sha256sum",
  "sha256sum -- pnpm-lock.yaml",
].join("\n");

// Accept only the trusted toolchain layout. Extraction happens in a fresh
// networkless container, outside the checkout, before any setup scripts.
const restore = [
  "set -eu",
  'test "$PNPM_CONFIG_STORE_DIR" = /home/node/pnpm-store',
  'test "$PNPM_CONFIG_CACHE_DIR" = /home/node/pnpm-cache',
  "cd /home/node",
  "! test -L pnpm-store && ! test -L pnpm-cache || exit 1",
  "tar --no-same-owner --no-same-permissions -xzf - pnpm-store pnpm-cache",
].join("\n");

export function createPnpmMirror(file: string): PnpmMirror {
  return async (repoId, signal) => {
    const bundles = await entries(file, repoId, signal);
    if (!bundles.length) return;
    const key = sha(JSON.stringify(bundles));
    const current = async (abort: AbortSignal) =>
      requireSafe(sha(JSON.stringify(await entries(file, repoId, abort))) === key);
    return {
      key,
      timeoutMs,
      async prepare(box, limitMs) {
        const deadline = Date.now() + Math.min(timeoutMs, limitMs);
        const abort = AbortSignal.any([signal, AbortSignal.timeout(Math.min(timeoutMs, limitMs))]);
        try {
          const lock = await box.exec(checkLock, { timeoutMs: Math.min(5000, limitMs) });
          if (lock.timedOut) return "timeout";
          requireSafe(lock.exitCode === 0);
          const [base, actual] = lock.stdout
            .trim()
            .split("\n")
            .map((line) => line.split(" ")[0]);
          if (!base || base !== actual) return "ready";
          const entry = bundles.find((e) => e.lockSha256 === base);
          if (!entry) return "ready";
          await current(abort);
          const data = await download(entry.url, entry.sha256, abort);
          await current(abort);
          abort.throwIfAborted();
          const remaining = deadline - Date.now();
          if (remaining <= 0) return "timeout";
          const result = await box.exec(restore, { stdin: data, timeoutMs: remaining });
          if (result.timedOut) return "timeout";
          requireSafe(result.exitCode === 0);
          return "ready";
        } catch {
          return abort.aborted && !signal.aborted ? "timeout" : "failed";
        }
      },
    };
  };
}
