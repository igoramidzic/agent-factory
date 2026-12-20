import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { loadEnv, privateIsolation } from "@af/core";
import type { RunOptions } from "@af/sandbox-docker";
import { cloudSandboxProvider } from "../src/cloud-sandbox";
import { preparedArchives } from "../src/prepared-archives";
import { createSandboxProvider } from "../src/providers";

const image = "node-v1@sha256:" + "a".repeat(64);
const python = "python-v1@sha256:" + "b".repeat(64);
const settings = loadEnv({
  AF_SANDBOX_PROVIDER: "cloud-run",
  AF_SANDBOX_IMAGE: image,
  AF_ENVIRONMENT_PYTHON_IMAGE: python,
});
const ok = {
  stdout: Buffer.from("ok"),
  stderr: Buffer.alloc(0),
  exitCode: 0,
  timedOut: false,
  aborted: false,
};

it("accepts only registered templates with distinct pins and never inherits host setup", async () => {
  expect(privateIsolation(createSandboxProvider(settings))).toBe(true);
  expect(
    privateIsolation(createSandboxProvider({ ...settings, AF_SANDBOX_PROVIDER: "process" })),
  ).toBe(false);
  for (const overrides of [
    { AF_SANDBOX_IMAGE: "node:latest" },
    { AF_ENVIRONMENT_NODE_IMAGE: image.replace(/a{64}/, "c".repeat(64)) },
    { AF_SANDBOX_VOLUMES: "cache:/data" },
    { AF_SANDBOX_ENV: "TEST=a" },
  ])
    expect(() => createSandboxProvider({ ...settings, ...overrides })).toThrow();
  const cli = vi.fn(async () => ok);
  const provider = cloudSandboxProvider(settings, cli);
  await expect(provider.create({ image: "other" })).rejects.toThrow(/approved/);
  await expect(provider.create({ privateWorkspace: { seed: "other" } })).rejects.toThrow();
  expect(cli).not.toHaveBeenCalled();
});
it("keeps template execution offline, saves only the frozen overlay and restores across jobs", async () => {
  const cli = vi.fn(async (args: string[], opts: RunOptions) => {
    if (args[0] === "tar") await writeFile(args[1]!.slice("--file=".length), "pristine");
    if (args[0] === "exec" && args.at(-1) === "timeout") await opts.onInterrupt!();
    return ok;
  });
  const cache = {
    read: vi.fn(async (_key: string, path: string) => {
      await writeFile(path, "pristine");
      return true;
    }),
    write: vi.fn(async (_key: string, path: string) => {
      expect(await readFile(path, "utf8")).toBe("pristine");
    }),
  };
  const provider = cloudSandboxProvider(settings, cli, cache);
  const seed = await provider.create({ privateWorkspace: "prepare" });
  await seed.exec("setup", { stdin: "test", env: { CI: "true" } });
  expect(cli.mock.calls[1]![0]).toContain("--env=CI=true");
  expect(cli.mock.calls[1]![1].stdin).toBe("test");
  expect(cli.mock.calls[0]![0]).toContain("--template=node-v1");
  await seed.freeze!();
  await expect(seed.exec("bad")).rejects.toThrow();
  await expect(
    provider.create({ image: python, privateWorkspace: { seed: seed.id } }),
  ).rejects.toThrow();
  const copy = await provider.create({ privateWorkspace: { seed: seed.id } });
  expect(cli.mock.calls.at(-1)![0].some((v) => v.startsWith("--import-tar="))).toBe(true);
  await copy.writeFile("nested/file", new Uint8Array([1, 2]));
  expect(await copy.readFile("file")).toEqual(ok.stdout);
  await expect(copy.exec("echo", { env: { GITLAB_TOKEN: "never" } })).rejects.toThrow();
  expect(await copy.retainPrepared!("unsafe")).toBe(false);
  await copy.destroy();
  await copy.destroy();
  expect(await seed.retainPrepared!("scope")).toBe(true);
  const other = cloudSandboxProvider(settings, cli, cache);
  const restored = await other.restorePrepared!("scope", image);
  const next = await other.create({ privateWorkspace: { seed: restored!.id } });
  await next.exec("timeout");
  await next.destroy();
  await restored!.retainPrepared!("scope");
  expect(cache.write).toHaveBeenCalledTimes(1);
  expect(cli.mock.calls.flatMap(([args]) => args).join(" ")).not.toMatch(
    /--allow-egress|--mount|--rootfs|never/,
  );
  expect(cli.mock.calls.filter(([args]) => args[0] === "delete")).toHaveLength(3);
});

it("treats unavailable cache as a miss and tears down failed starts", async () => {
  const cli = vi.fn(async () => ({ ...ok, exitCode: 1 }));
  const p = cloudSandboxProvider(settings, cli, {
    read: async () => {
      throw Error();
    },
    write: async () => {},
  });
  expect(await p.restorePrepared!("scope", image)).toBeUndefined();
  await expect(p.create({})).rejects.toThrow(/startup/);
  expect(cli).toHaveBeenCalledTimes(2);
});

it("enforces the 48-hour limit, immutable generations and namespace isolation on Cloud Storage", async ({
  onTestFinished,
}) => {
  const dir = await mkdtemp(join(tmpdir(), "af-cache-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "archive");
  const now = Date.now();
  const ttl = 48 * 3600000;
  const metadata = (age: number) =>
    Response.json({ generation: "341", timeCreated: new Date(now - age).toISOString(), size: "4" });
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(metadata(ttl))
    .mockResolvedValueOnce(metadata(3000))
    .mockResolvedValueOnce(new Response("test", { headers: { "content-length": "4" } }))
    .mockResolvedValueOnce(new Response(null, { status: 412 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  const factory = (ns: string) =>
    preparedArchives("test-cache", ns, ttl, async () => "identity", request);
  const cache = factory("one");
  expect(await cache.read("private", file)).toBe(false);
  expect(await cache.read("private", file)).toBe(true);
  expect(await readFile(file, "utf8")).toBe("test");
  await cache.write("private", file);
  expect(await factory("two").read("private", file)).toBe(false);
  const urls = request.mock.calls.map(([url]) => (typeof url === "string" ? url : ""));
  expect(urls[2]).toContain("generation=341");
  expect(urls[3]).toContain("ifGenerationMatch=0");
  expect(urls[0]).not.toEqual(urls.at(-1));
  expect(urls.join(" ")).not.toMatch(/private|identity/);
  expect(request.mock.calls[0]![1]?.redirect).toBe("error");
});
