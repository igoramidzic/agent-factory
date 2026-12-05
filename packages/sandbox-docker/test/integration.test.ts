import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cleanupOrphans, createDockerSandboxProvider } from "../src";
import type { Sandbox } from "@af/core";

const runtime = process.env.AF_TEST_SANDBOX_RUNTIME;
const IMAGE = "docker.io/library/node:24-bookworm";

describe.skipIf(!runtime)("container runtime integration", () => {
  const provider = createDockerSandboxProvider({ runtime, image: IMAGE, memory: "1g" });
  let sandbox: Sandbox;

  beforeAll(async () => {
    sandbox = await provider.create({ labels: { suite: "integration" } });
  }, 10 * 60_000);

  afterAll(async () => {
    await sandbox?.destroy();
    // Sweep anything this suite leaked.
    await cleanupOrphans({ runtime, olderThanMs: 0 });
  }, 60_000);

  it("returns stdout, stderr and the exit code without throwing", async () => {
    const result = await sandbox.exec("echo out; echo err >&2; exit 7");
    expect(result).toEqual({ exitCode: 7, stdout: "out\n", stderr: "err\n", timedOut: false });
  });

  it("starts in an empty workdir and honours cwd", async () => {
    expect((await sandbox.exec("pwd; ls -A | wc -l")).stdout).toBe("/workspace\n0\n");
    await sandbox.exec("mkdir -p sub");
    expect((await sandbox.exec("pwd", { cwd: "sub" })).stdout).toBe("/workspace/sub\n");
  });

  it("exposes env to that command only", async () => {
    const withEnv = await sandbox.exec('echo "$AF_SECRET"', { env: { AF_SECRET: "hunter2" } });
    expect(withEnv.stdout).toBe("hunter2\n");
    expect((await sandbox.exec('echo "[$AF_SECRET]"')).stdout).toBe("[]\n");
    expect((await sandbox.exec("env | grep -c HOME || true")).stdout.trim()).not.toBe("");
  });

  it("does not inherit host environment", async () => {
    process.env.AF_HOST_ONLY = "leak";
    const result = await sandbox.exec('echo "[$AF_HOST_ONLY]"');
    delete process.env.AF_HOST_ONLY;
    expect(result.stdout).toBe("[]\n");
  });

  it("passes stdin", async () => {
    expect((await sandbox.exec("cat", { stdin: "hello stdin" })).stdout).toBe("hello stdin");
  });

  it("times out and kills the process tree", async () => {
    const started = Date.now();
    const result = await sandbox.exec("(sleep 300 &) ; echo started; sleep 300", {
      timeoutMs: 1500,
    });
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBe(124);
    expect(result.stdout).toContain("started");
    expect(Date.now() - started).toBeLessThan(20_000);
    const left = await sandbox.exec("ps -eo args | grep -c '^sleep 300'");
    expect(left.stdout.trim()).toBe("0");
  });

  it("round-trips binary bytes and nested paths", async () => {
    const bytes = new Uint8Array(randomBytes(200_000));
    await sandbox.writeFile("deep/er/blob.bin", bytes);
    expect(Buffer.from(await sandbox.readFile("deep/er/blob.bin"))).toEqual(Buffer.from(bytes));
    await sandbox.writeFile("/tmp/abs/text.txt", "héllo");
    expect(Buffer.from(await sandbox.readFile("/tmp/abs/text.txt")).toString()).toBe("héllo");
  });

  it("throws a clear error for a missing file", async () => {
    await expect(sandbox.readFile("nope.txt")).rejects.toThrow(
      /Cannot read \/workspace\/nope\.txt/,
    );
  });

  it("clones a small public repo", async () => {
    const result = await sandbox.exec(
      "git clone --quiet --depth 1 https://github.com/octocat/Hello-World.git clone-target && ls clone-target",
      { timeoutMs: 120_000, env: { GIT_TERMINAL_PROMPT: "0" } },
    );
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("README");
  }, 150_000);

  it("destroy is idempotent", async () => {
    const extra = await provider.create({});
    await extra.destroy();
    await extra.destroy();
    const gone = await createDockerSandboxProvider({ runtime, image: IMAGE })
      .create({})
      .then(async (s) => {
        await s.destroy();
        return s;
      });
    await expect(gone.destroy()).resolves.toBeUndefined();
  }, 120_000);
});
