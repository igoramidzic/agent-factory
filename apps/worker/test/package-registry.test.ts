import type { IncomingMessage } from "node:http";
import { gzipSync } from "node:zlib";
import { Readable, Writable } from "node:stream";
import { setImmediate } from "node:timers/promises";
import type { ExecResult, PackageDownload, Sandbox } from "@af/core";
import { afterEach, expect, it, vi } from "vitest";
import { packageRegistry } from "../src/package-registry";
import { mirrorNetwork } from "../src/pnpm-mirror";
import { response } from "./pnpm-mirror-fixture";

const address = "93.184.216.34";
const host = "registry.npmjs.org";
const pkg = "/a/-/a-1.0.0.tgz";
const bytes = Buffer.from([31, 139, 8, 0, 10, 255]);
const ok = { stdout: "", stderr: "", timedOut: false, exitCode: 0 };

afterEach(() => vi.restoreAllMocks());

// Mimic the preparation box at its stdio boundary. Both network operations
// are stubbed, including DNS, and no install command actually executes.
function fixture() {
  const resolve = vi.spyOn(mirrorNetwork, "resolve").mockResolvedValue([address]);
  const request = vi
    .spyOn(mirrorNetwork, "request")
    .mockImplementation(async () => response(bytes));
  const controller = new AbortController();
  const writes: Buffer[] = [];
  const input = new Writable({
    write(chunk: Buffer, _encoding, done) {
      writes.push(chunk);
      done();
    },
  });
  const exec = vi.fn<Sandbox["exec"]>();
  async function run(
    frames: (string | Buffer)[],
    result: Partial<ExecResult> = {},
    family: PackageDownload["family"] = "npm",
  ) {
    exec.mockImplementationOnce(async (_command, options) => {
      options!.exchange!(input);
      options!.onOutput!("stderr", Buffer.from("1 /do-not-fetch\n"));
      for (const frame of frames) options!.onOutput!("stdout", Buffer.from(frame));
      // Drain the simulated network, stream and write callbacks before exit.
      await setImmediate();
      options!.signal!.throwIfAborted();
      return { ...ok, ...result };
    });
    return packageRegistry.prepare(
      { exec } as unknown as Sandbox,
      {
        family,
        command: "fetch only",
        env: { CACHE: "/scratch" },
      },
      controller.signal,
      5000,
    );
  }
  return { resolve, request, controller, input, exec, run, received: () => Buffer.concat(writes) };
}

it("reassembles split requests, pins one public address and serializes binary replies without forwarding headers", async () => {
  const { resolve, request, input, exec, run, received } = fixture();
  const second = "/@org/b/-/b-1.0.0.tgz";
  expect(await run(["1 /a/-/", "a-1.0.0.tgz\n2 " + second + "\n"])).toBe("ready");
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(resolve.mock.calls[0]![0]).toBe(host);
  expect(request.mock.calls.map(([options]) => options.path)).toEqual([pkg, second]);
  for (const [options] of request.mock.calls) {
    expect(options).toMatchObject({
      hostname: address,
      port: 443,
      family: 4,
      servername: host,
      method: "GET",
      rejectUnauthorized: true,
    });
    expect(options.headers).toEqual({ Host: host, Accept: "*/*" });
    expect(options.auth).toBeUndefined();
  }
  expect(exec.mock.calls[0]![1]?.timeoutMs).toBe(5000);
  expect(exec.mock.calls[0]![1]?.env).toEqual({
    AF_DOWNLOAD: "fetch only",
    CI: "true",
    COREPACK_ENABLE_NETWORK: "0",
  });
  expect(input.writableEnded).toBe(true);
  expect(received()).toEqual(
    Buffer.concat(
      [1, 2].flatMap((id) => [
        Buffer.from(id + " " + bytes.length + " application/octet-stream\n"),
        bytes,
      ]),
    ),
  );
});

it("decodes bounded gzip metadata for large package graphs", async () => {
  const { request, run, received } = fixture();
  const body = Buffer.from(
    JSON.stringify({
      name: "demo",
      versions: {
        "1.0.0": {
          name: "demo",
          version: "1.0.0",
          dist: { tarball: "https://registry.npmjs.org/demo/-/demo-1.0.0.tgz" },
        },
      },
    }),
  );
  request.mockResolvedValueOnce(response(gzipSync(body), 200, { "content-encoding": "gzip" }));
  expect(await run(["1 /demo\n"])).toBe("ready");
  expect(received().toString()).toContain("http://127.0.0.1:4873/demo/-/demo-1.0.0.tgz");
  expect(request.mock.calls[0]?.[0].headers).toMatchObject({ "Accept-Encoding": "gzip" });
});

it("requests Python metadata as JSON and returns a framed index", async () => {
  const { request, run, received } = fixture();
  request.mockResolvedValueOnce(response(Buffer.from('{"name":"demo","files":[]}')));
  expect(await run(["1 /simple/demo/\n"], {}, "python")).toBe("ready");
  expect(request.mock.calls[0]![0].headers).toEqual({
    Host: "pypi.org",
    Accept: "application/vnd.pypi.simple.v1+json",
  });
  const [header, body] = received().toString().split("\n");
  expect(header).toBe("1 " + Buffer.byteLength(body!) + " application/vnd.pypi.simple.v1+json");
  expect(JSON.parse(body!)).toMatchObject({ name: "demo", files: [] });
});

it("rejects mixed private DNS answers and maps package failures to opaque frames", async () => {
  const { resolve, request, run, received } = fixture();
  resolve.mockResolvedValueOnce([address, "127.0.0.1"]);
  expect(await run(["1 " + pkg + "\n"], { exitCode: 1 })).toBe("failed");
  expect(request).not.toHaveBeenCalled();
  expect(received().toString()).toBe("1 0 error\n");
});

it("does not fetch a caller-supplied host or query string", async () => {
  const { resolve, run, received } = fixture();
  expect(await run(["1 //other.invalid/a\n2 /a?token=private\n"], { exitCode: 1 })).toBe("failed");
  expect(resolve).not.toHaveBeenCalled();
  expect(received().toString()).toBe("1 0 error\n2 0 error\n");
});

it("rejects redirects, upstream errors, compressed, oversized and empty responses without leaking their bodies", async () => {
  const { request, run, received } = fixture();
  const secret = Buffer.from("sensitive");
  request
    .mockResolvedValueOnce(response(secret, 302, { location: "https://other.invalid" }))
    .mockResolvedValueOnce(response(secret, 403))
    .mockResolvedValueOnce(response(secret, 200, { "content-encoding": "gzip" }))
    .mockResolvedValueOnce(response(secret, 200, { "content-length": String(97 * 1024 * 1024) }))
    .mockResolvedValueOnce(response(Buffer.alloc(0)))
    .mockRejectedValueOnce(Error("sensitive"));
  const ids = [1, 2, 3, 4, 5, 6];
  expect(
    await run(
      ids.map((id) => id + " " + pkg + "\n"),
      { exitCode: 1 },
    ),
  ).toBe("failed");
  expect(request).toHaveBeenCalledTimes(ids.length);
  expect(received().toString().trim().split("\n").sort()).toEqual(ids.map((id) => id + " 0 error"));
});

it("counts streamed bytes even without a Content-Length and rejects the first chunk over the cap", async () => {
  const { request, run, received } = fixture();
  // Reuse one page of memory. The registry should reject before concatenation.
  const chunk = Buffer.alloc(1024 * 1024);
  const stream = Readable.from(Array.from({ length: 97 }, () => chunk));
  request.mockResolvedValueOnce(
    Object.assign(stream, { statusCode: 200, headers: {} }) as unknown as IncomingMessage,
  );
  expect(await run(["1 " + pkg + "\n"], { exitCode: 1 })).toBe("failed");
  expect(stream.destroyed).toBe(true);
  expect(received().toString()).toBe("1 0 error\n");
});

it.each([
  ["missing ID", "/abc\n"],
  ["out-of-order ID", "2 /abc\n"],
  ["extra token", "1 /abc secret\n"],
  ["oversized line", "1 /" + "a".repeat(1024) + "\n"],
  ["oversized fragment", "1 /" + "a".repeat(1041)],
  ["incomplete frame", "1 /abc"],
  ["non-ASCII byte", Buffer.from([49, 32, 47, 225, 10])],
] as const)(
  "rejects an invalid bridge frame (%s) even if the command exits successfully",
  async (_label, line) => {
    const { resolve, input, run, received } = fixture();
    expect(await run([line])).toBe("failed");
    expect(resolve).not.toHaveBeenCalled();
    expect(input.writableEnded).toBe(true);
    expect(received()).toHaveLength(0);
  },
);

it("stops an excessive burst before beginning downloads", async () => {
  const { run, request, received } = fixture();
  expect(await run([Array.from({ length: 65 }, (_, i) => i + 1 + " " + pkg + "\n").join("")])).toBe(
    "failed",
  );
  expect(request).not.toHaveBeenCalled();
  expect(received()).toHaveLength(0);
});

it("propagates an owner cancellation, aborts the download and closes the exchange", async () => {
  const { controller, request, input, run, received } = fixture();
  const reason = Error("Cancelled");
  request.mockImplementationOnce(async () => {
    controller.abort(reason);
    throw reason;
  });
  await expect(run(["1 " + pkg + "\n"])).rejects.toBe(reason);
  expect(request.mock.calls[0]![0].signal?.aborted).toBe(true);
  expect(input.writableEnded).toBe(true);
  expect(received()).toHaveLength(0);
});

it("distinguishes a box timeout from missing or failed exchanges", async () => {
  const { exec, run, input } = fixture();
  expect(await run([], { timedOut: true, exitCode: 1 })).toBe("timeout");
  expect(input.writableEnded).toBe(true);
  exec.mockResolvedValueOnce(ok);
  expect(await run([])).toBe("failed");
});
