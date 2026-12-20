import { randomUUID } from "node:crypto";
import { chmod, symlink } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { loadEnv, type Sandbox } from "@af/core";
import { afterEach, it, expect, vi } from "vitest";
import { createPnpmMirror } from "../src/pnpm-mirror";
import { digest, mirrorFixture, response } from "./pnpm-mirror-fixture";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function setup() {
  const repoId = randomUUID(),
    lock = "lockfile: v9",
    bytes = Buffer.from("verified tar");
  const fixture = await mirrorFixture(repoId, { lock, bytes });
  cleanup.push(() => fixture.cleanup());
  const signal = new AbortController();
  const read = () => createPnpmMirror(fixture.file)(repoId, signal.signal);
  const bundle = (await read())!;
  const ok = { exitCode: 0, stdout: "", stderr: "", timedOut: false };
  const exec = vi.fn<Sandbox["exec"]>().mockResolvedValue({
    ...ok,
    stdout: digest(lock) + "  -\n" + digest(lock) + "  pnpm-lock.yaml\n",
  });
  const prepare = (timeoutMs = 5000) => bundle.prepare({ exec } as unknown as Sandbox, timeoutMs);
  return { ...fixture, signal, read, prepare, exec, ok, bytes, lock };
}

it("allows a pinned HTTPS download for one repository and passes only verified bytes over stdin", async () => {
  const { file, prepare, exec, resolve, request, bytes } = await setup();
  expect(loadEnv({}).AF_PNPM_MIRROR_POLICY).toBeUndefined();
  expect(await createPnpmMirror(file)(randomUUID(), new AbortController().signal)).toBeUndefined();
  expect(await prepare()).toBe("ready");
  expect(resolve.mock.calls.map(([host]) => host)).toEqual(["mirror.example.org"]);
  expect(request).toHaveBeenCalledTimes(1);
  const [options] = request.mock.calls[0]!;
  expect(options).toMatchObject({
    method: "GET",
    port: 443,
    family: 4,
    hostname: "93.184.216.34",
    servername: "mirror.example.org",
    path: "/bundles/pnpm.tar.gz",
    agent: false,
    rejectUnauthorized: true,
  });
  expect(options.headers).toEqual({ Host: "mirror.example.org" });
  expect(options.auth).toBeUndefined();
  expect(exec).toHaveBeenCalledTimes(2);
  const [script, importOptions] = exec.mock.calls[1]!;
  expect(script).toContain("tar --no-same-owner");
  expect(importOptions?.stdin).toEqual(bytes);
  expect(importOptions?.env).toBeUndefined();
  expect(JSON.stringify(exec.mock.calls)).not.toContain("mirror.example.org");
});

it("rejects malformed, ambiguous or unsafe operator files before DNS", async () => {
  const { read, entry, write, file, resolve } = await setup();
  for (const url of [
    "http://mirror.example.org/download",
    "https://user:pass@mirror.example.org/pnpm",
    "https://mirror.example.org/pnpm?token=secret",
    "https://mirror.example.org/pnpm#hash",
    "https://mirror.example.org:8443/pnpm",
    "https://127.0.0.1/download",
    "https://[::1]/download",
    "https://metadata/download",
    "https://mirror.example.org/../other",
  ]) {
    await write([{ ...entry, url }]);
    await expect(read()).rejects.toThrow();
  }
  await write([entry, entry]);
  await expect(read()).rejects.toThrow();
  await write([{ ...entry, headers: { Authorization: "token" } }]);
  await expect(read()).rejects.toThrow();
  await write([entry]);
  await chmod(file, 0o666);
  await expect(read()).rejects.toThrow();
  await chmod(file, 0o600);
  await symlink(file, file + ".link");
  await expect(
    createPnpmMirror(file + ".link")(entry.repositoryId, new AbortController().signal),
  ).rejects.toThrow();
  expect(resolve).not.toHaveBeenCalled();
});

it("blocks internal IPs, host addresses, cross-family and mixed DNS results", async () => {
  const { resolve, prepare, request } = await setup();
  const local = Object.values(networkInterfaces()).flatMap(
    (list) => list?.map((n) => n.address) ?? [],
  );
  for (const ip of [
    "0.0.0.0",
    "10.1.2.3",
    "100.100.100.200",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.0.1",
    "198.18.1.1",
    "168.63.129.16",
    "224.0.0.1",
    "::ffff:127.0.0.1",
    "::1",
    "malformed",
    ...local,
  ]) {
    resolve.mockResolvedValueOnce(["93.184.216.34", ip]);
    expect(await prepare()).toBe("failed");
  }
  expect(request).not.toHaveBeenCalled();
});

it("does not follow redirects or import oversized, interrupted or changed data", async () => {
  const { request, prepare, exec, bytes } = await setup();
  request.mockResolvedValueOnce(response(bytes, 302, { location: "http://169.254.169.254/" }));
  expect(await prepare()).toBe("failed");
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce(
    response(bytes, 200, { "content-length": String(128 * 1024 * 1024 + 1) }),
  );
  expect(await prepare()).toBe("failed");
  request.mockResolvedValueOnce(response(Buffer.from("changed")));
  expect(await prepare()).toBe("failed");
  request.mockRejectedValueOnce(new Error("lost connection"));
  expect(await prepare()).toBe("failed");
  expect(exec.mock.calls.every(([, options]) => !options?.stdin)).toBe(true);
});

it("never fetches on an unapproved or changed lock, failed preflight, revocation or cancellation", async () => {
  const { write, signal, request, prepare, exec, ok, entry } = await setup();
  for (const stdout of [
    "",
    digest("other") + "  -\n" + digest("other") + "  pnpm-lock.yaml",
    digest("other") + "  -\n" + entry.lockSha256 + "  pnpm-lock.yaml",
    entry.lockSha256 + "  -\n" + digest("changed") + "  pnpm-lock.yaml",
  ]) {
    exec.mockResolvedValueOnce({ ...ok, stdout });
    expect(await prepare()).toBe("ready");
  }
  exec.mockResolvedValueOnce({ ...ok, timedOut: true });
  expect(await prepare()).toBe("timeout");
  exec.mockResolvedValueOnce({ ...ok, exitCode: 1 });
  expect(await prepare()).toBe("failed");
  await write([]);
  expect(await prepare()).toBe("failed");
  await write([entry]);
  signal.abort();
  expect(await prepare()).toBe("failed");
  expect(request).not.toHaveBeenCalled();
});

it("rechecks policy after download and distinguishes extraction failures from timeouts", async () => {
  const { write, entry, request, bytes, prepare, exec, ok } = await setup();
  request.mockImplementationOnce(async () => {
    await write([]);
    return response(bytes);
  });
  expect(await prepare()).toBe("failed");
  expect(exec).toHaveBeenCalledTimes(1);
  await write([entry]);
  const valid = {
    ...ok,
    stdout: entry.lockSha256 + "  -\n" + entry.lockSha256 + "  pnpm-lock.yaml",
  };
  exec.mockResolvedValueOnce(valid).mockResolvedValueOnce({ ...ok, exitCode: 2 });
  expect(await prepare()).toBe("failed");
  exec.mockResolvedValueOnce(valid).mockResolvedValueOnce({ ...ok, timedOut: true });
  expect(await prepare()).toBe("timeout");
});
