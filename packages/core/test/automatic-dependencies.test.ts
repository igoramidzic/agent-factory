import { expect, it, vi } from "vitest";
import { PACKAGE_ORIGIN, type Repo, type PackageDownload, type Sandbox } from "../src";
import { automaticDownloads } from "../src/pipeline/automatic-dependencies";
import { runPrivateSetup } from "../src/pipeline/private-setup";
import { privatePnpmInstall, privateDotnetRestore, planVerification } from "../src/pipeline/verify";
import { LocalSandboxProvider } from "../src/testing";

const ok = { exitCode: 0, timedOut: false, stdout: "", stderr: "" };
const signal = new AbortController().signal;
it("uses the project's private test scripts and the pinned pnpm lock only", async () => {
  const box = await new LocalSandboxProvider().create();
  try {
    await box.writeFile(
      "package.json",
      JSON.stringify({ scripts: { "test:ci": "vitest run", postinstall: "exit 5" } }),
    );
    await box.writeFile("pnpm-lock.yaml", "lockfileVersion: '9.0'");
    const plan = await planVerification(box, {} as Repo, "private");
    expect(plan.verify).toEqual(["pnpm run test:ci"]);
    const downloads = await automaticDownloads(box, plan.setup);
    expect(downloads).toHaveLength(1);
    expect(downloads[0]?.command).toContain("HEAD:pnpm-lock.yaml");
    expect(downloads[0]?.command).toContain("--ignore-pnpmfile --ignore-scripts");
    expect(downloads[0]?.command).toContain("PNPM_CONFIG_NETWORK_CONCURRENCY=2 ");
    expect(downloads[0]?.command).toContain("MALLOC_ARENA_MAX=2 ");
    expect(downloads[0]?.env).not.toHaveProperty("MALLOC_ARENA_MAX");
    expect(downloads[0]?.env.PNPM_CONFIG_REGISTRY).toBe(PACKAGE_ORIGIN);
    expect(downloads[0]?.command).not.toContain("postinstall");
    await box.writeFile("pnpm-workspace.yaml", "registry: https://custom.invalid");
    expect(await automaticDownloads(box, plan.setup)).toEqual([]);
    await box.writeFile("pnpm-workspace.yaml", "packages: ['apps/*']");
    await box.writeFile("pnpm-lock.yaml", "resolution: {tarball: https://private.invalid/pkg.tgz}");
    expect(await automaticDownloads(box, plan.setup)).toEqual([]);
    await box.writeFile("pnpm-lock.yaml", "lockfileVersion: '9.0'");
    await box.writeFile(".npmrc", "@internal:registry=https://private.invalid");
    expect(await automaticDownloads(box, plan.setup)).toEqual([]);
    expect(await automaticDownloads(box, ["npm install", "custom", "pnpm fetch"])).toEqual([]);
    await box.writeFile(
      "package.json",
      JSON.stringify({ scripts: { test: "echo no test specified", check: "pnpm validate" } }),
    );
    expect((await planVerification(box, {} as Repo, "private")).verify).toEqual(["pnpm run check"]);
  } finally {
    await box.destroy();
  }
});

function fixture(result: "ready" | "failed" | "timeout") {
  const exec = vi.fn<Sandbox["exec"]>(async () => ok);
  const box = { exec } as unknown as Sandbox;
  const prepare = vi.fn(async () => result);
  const progress = vi.fn(async () => {});
  const downloads: PackageDownload[] = [
    { family: "dotnet", command: "fetch", env: { CACHE: "path" } },
  ];
  const run = (commands = [privateDotnetRestore()]) =>
    runPrivateSetup(box, commands, 30000, progress, Infinity, undefined, {
      registry: { key: "public", prepare },
      downloads,
      signal,
    });
  return { exec, prepare, run, progress, box };
}

it("prepares the local feed before offline restore and reports both steps", async () => {
  const { exec, prepare, progress, run, box } = fixture("ready");
  expect(await run()).toBeUndefined();
  expect(prepare).toHaveBeenCalledWith(
    box,
    expect.objectContaining({ family: "dotnet" }),
    signal,
    30000,
  );
  expect(progress.mock.calls).toEqual([
    [1, 30000, 2, "dotnet"],
    [2, 30000, 2],
  ]);
  expect(exec.mock.calls[0]?.[0]).toBe(privateDotnetRestore(true));
  expect(exec.mock.calls[0]?.[1]?.env).toMatchObject({ CACHE: "path" });
  expect(privateDotnetRestore(true)).toContain("--source /tmp/af-nuget --source /opt/nuget");
});
it("falls back to an existing offline image and keeps the missing registry distinct from a failed test", async () => {
  const { exec, run } = fixture("failed");
  expect(await run()).toBeUndefined();
  expect(exec.mock.calls[0]![0]).toBe(privateDotnetRestore());
  exec.mockResolvedValueOnce({ ...ok, exitCode: 1, stderr: "secret error" });
  expect(await run([privatePnpmInstall])).toEqual({ reason: "registry" });
});
it("stops before installing after a fetch timeout", async () => {
  const { exec, run } = fixture("timeout");
  expect(await run()).toEqual({ reason: "timeout" });
  expect(exec).not.toHaveBeenCalled();
});
