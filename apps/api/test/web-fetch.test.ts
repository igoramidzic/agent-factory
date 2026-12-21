import { afterEach, it, expect, vi } from "vitest";
import { createWebFetch, pageText, publicAddress, webProxied } from "../src/web-fetch";

afterEach(() => vi.unstubAllEnvs());

it("reports a proxy only when Node is told to use the configured one", () => {
  for (const name of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NODE_OPTIONS"])
    vi.stubEnv(name, undefined);
  vi.stubEnv("NODE_USE_ENV_PROXY", "1");
  expect(webProxied()).toBe(false);
  vi.stubEnv("HTTPS_PROXY", "http://proxy.example.com:80");
  expect(webProxied()).toBe(true);
  vi.stubEnv("NODE_USE_ENV_PROXY", undefined);
  expect(webProxied()).toBe(false);
});

const signal = new AbortController().signal;
const url = "https://docs.example.com/start";
const resolve = async () => ["93.184.216.34"];
const page = {
  status: 200,
  type: "text/html; charset=utf-8",
  body: Buffer.from("<p>Read &amp; learn</p>"),
  truncated: false,
};

it("accepts public addresses and rejects reserved and local ranges", () => {
  for (const value of ["93.184.216.34", "2606:4700:4700::1111"])
    expect(publicAddress(value), value).toBe(true);
  for (const value of [
    "x",
    "::1",
    "0:0:0:0:0:ffff:7f00:1",
    "::ffff:127.0.0.1",
    "::10.0.0.1",
    "169.254.169.254",
    "100.97.0.5",
    "10.1.1.1",
    "192.0.2.1",
    "198.18.0.1",
    "fc00::1",
    "64:ff9b::a00:1",
    "2002:7f00:1::",
    "2001:db8::1",
    "fe80::1",
  ])
    expect(publicAddress(value), value).toBe(false);
});
it("omits scripts, comments and markup, decodes entities and keeps paragraphs", () => {
  expect(
    pageText(
      "<style>hidden</style><!-- comment --><p>&#65; &#x1f337; &amp; &#8;</p><script>ignore me</script><div>B<br>C &unknown;</div>",
    ),
  ).toBe("A 🌷 &\nB\nC &unknown;");
});
it("rejects credentials, non-public origins, unresolved and mixed DNS answers, and unpinned proxy requests before sending", async () => {
  const request = vi.fn(async () => page);
  const fetch = createWebFetch({ resolve, request, proxied: false });
  for (const address of [
    "ftp://example.com",
    "https://me:pass@example.com",
    "http://localhost",
    "http://db.local.",
    "http://[::1]",
    "http://2130706433",
    "http://169.254.169.254/latest/",
  ])
    await expect(fetch(address, signal)).rejects.toThrow();
  for (const answer of [[], ["1.1.1.1", "127.0.0.1"], ["::1"]])
    await expect(
      createWebFetch({ resolve: async () => answer, request, proxied: false })(url, signal),
    ).rejects.toThrow("Blocked");
  await expect(
    createWebFetch({
      resolve: async () => {
        throw Error();
      },
      request,
      proxied: true,
    })(url, signal),
  ).rejects.toThrow();
  await expect(createWebFetch({ resolve, request, proxied: true })(url, signal)).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});
it("rechecks every redirect and bounds the chain", async () => {
  const request = vi.fn(async () => ({ ...page, status: 302, location: "/next" }));
  const fetch = createWebFetch({ resolve, request, proxied: false });
  await expect(fetch(url, signal)).rejects.toThrow("redirects");
  expect(request).toHaveBeenCalledTimes(6);
  request.mockResolvedValueOnce({ ...page, status: 301, location: "http://127.0.0.1/private" });
  await expect(fetch(url, signal)).rejects.toThrow("Blocked");
  expect(request).toHaveBeenCalledTimes(7);
});
it("follows relative links, filters unsafe characters and caps output", async () => {
  const request = vi.fn(async (target: URL) =>
    target.pathname === "/start" ? { ...page, status: 301, location: "/final" } : page,
  );
  const fetch = createWebFetch({ resolve, request, proxied: false });
  expect(await fetch(url, signal)).toBe("Read & learn");
  request.mockResolvedValueOnce({
    ...page,
    type: "application/json",
    body: Buffer.from("a\u200bb\x00\nc"),
    truncated: true,
  });
  expect(await fetch(url, signal)).toBe("ab\nc\n[Page cut short here]");
  request.mockResolvedValueOnce({ ...page, type: "text/plain", body: Buffer.alloc(15000, 65) });
  expect(await fetch(url, signal)).toBe("A".repeat(12000) + "\n[Page cut short here]");
  request.mockResolvedValueOnce({ ...page, status: 404 });
  await expect(fetch(url, signal)).rejects.toThrow("404");
  request.mockResolvedValueOnce({ ...page, type: "image/png" });
  await expect(fetch(url, signal)).rejects.toThrow("text page");
  await expect(fetch(url, AbortSignal.abort())).rejects.toThrow();
});
