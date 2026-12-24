import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createWebFetch } from "../src/web-fetch";

// A real proxy on this machine, so these tests cover what Node actually sends.
const signal = new AbortController().signal;
const seen: string[] = [];
let answer: (path: string, response: http.ServerResponse) => void;
let proxy: http.Server;

beforeEach(async () => {
  seen.length = 0;
  answer = (_, response) => response.setHeader("content-type", "text/plain").end("hello");
  proxy = http.createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`);
    answer(request.url!, response);
  });
  proxy.on("connect", (request, socket) => {
    seen.push(`CONNECT ${request.url}`);
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  });
  await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
  const address = `http://localhost:${(proxy.address() as AddressInfo).port}`;
  for (const name of ["http_proxy", "https_proxy", "no_proxy", "NO_PROXY"])
    vi.stubEnv(name, undefined);
  vi.stubEnv("NODE_USE_ENV_PROXY", "1");
  vi.stubEnv("HTTP_PROXY", address);
  vi.stubEnv("HTTPS_PROXY", address);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  proxy.closeAllConnections();
  await new Promise((done) => proxy.close(done));
});

const unresolved = async (): Promise<string[]> => {
  throw new Error("ENOTFOUND");
};
const read = (url: string, resolve: (host: string) => Promise<string[]> = unresolved) =>
  createWebFetch({ allowProxy: true, resolve })(url, signal);

it("reads a page through the proxy when this service cannot resolve the public host", async () => {
  expect(await read("http://docs.example.com/guide?v=1")).toBe("hello");
  expect(seen).toEqual(["GET http://docs.example.com/guide?v=1"]);
});

it("tunnels https by host name and fails when the proxy refuses the site", async () => {
  await expect(read("https://docs.example.com/guide")).rejects.toThrow();
  expect(seen).toEqual(["CONNECT docs.example.com:443"]);
});

it("sends nothing through a proxy unless that is allowed", async () => {
  await expect(
    createWebFetch({ resolve: unresolved })("http://docs.example.com", signal),
  ).rejects.toThrow("proxy");
  expect(seen).toEqual([]);
});

it("keeps internal names, IP addresses, private answers and NO_PROXY hosts away from the proxy", async () => {
  vi.stubEnv("NO_PROXY", "localhost, .corp.example.com,*.lab.example.com direct.example.com:443");
  for (const url of [
    "http://localhost",
    "http://metadata.google.internal/computeMetadata/v1/",
    "http://169.254.169.254/latest/",
    "http://93.184.216.34",
    "http://[2606:4700:4700::1111]",
    "http://corp.example.com",
    "http://git.CORP.example.com.",
    "http://one.lab.example.com",
    "http://direct.example.com",
  ])
    await expect(read(url), url).rejects.toThrow("Blocked");
  for (const addresses of [["10.0.0.8"], ["93.184.216.34", "10.0.0.8"]])
    await expect(read("http://wiki.example.com", async () => addresses)).rejects.toThrow("Blocked");
  vi.stubEnv("NO_PROXY", "*");
  await expect(read("http://docs.example.com")).rejects.toThrow("Blocked");
  expect(seen).toEqual([]);
});

it("checks each redirect before the proxy sees it", async () => {
  answer = (_, response) =>
    response.writeHead(302, { location: "http://wiki.internal/private" }).end();
  await expect(read("http://docs.example.com")).rejects.toThrow("Blocked");
  expect(seen).toEqual(["GET http://docs.example.com/"]);
});

it("never connects directly when no proxy is set for the page's protocol", async () => {
  vi.stubEnv("HTTP_PROXY", undefined);
  await expect(read("http://docs.example.com")).rejects.toThrow("No proxy");
  expect(seen).toEqual([]);
});
