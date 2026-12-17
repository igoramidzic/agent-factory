/**
 * The behaviour every sandbox adapter must have, as one test suite. Each adapter
 * package calls `describeSandboxContract` from its integration test, against the
 * real runtime or service, so that the pipeline can rely on the same semantics
 * whichever provider is configured.
 */

import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sandbox, SandboxProvider } from "../ports/sandbox";

export interface SandboxContractOptions {
  /** Skip the whole suite, e.g. when the runtime or its credentials are absent. */
  skip?: boolean;
  provider: () => SandboxProvider;
  /** How long creating a sandbox may take, image pull included. */
  createTimeoutMs?: number;
  /**
   * Length of the long-running command. The default is longer than any one request
   * a remote provider allows, so that its waiting path is exercised.
   */
  longCommandSeconds?: number;
}

export function describeSandboxContract(name: string, options: SandboxContractOptions): void {
  const createTimeoutMs = options.createTimeoutMs ?? 10 * 60_000;
  const longSeconds = options.longCommandSeconds ?? 75;

  describe.skipIf(options.skip)(`sandbox contract: ${name}`, () => {
    let provider: SandboxProvider;
    let sandbox: Sandbox;
    // Other worktrees and live workers may be using this same container runtime.
    const labels = { suite: "contract-" + randomBytes(12).toString("hex") };
    const onlyThisSuite = (candidate: Readonly<Record<string, string>>) =>
      candidate.suite === labels.suite ? undefined : false;

    beforeAll(async () => {
      provider = options.provider();
      sandbox = await provider.create({ labels });
    }, createTimeoutMs);

    afterAll(async () => {
      await sandbox?.destroy();
      // Sweep anything this suite leaked.
      await provider?.cleanup(0, onlyThisSuite);
    }, 120_000);

    it("returns stdout, stderr and the exit code without throwing", async () => {
      const result = await sandbox.exec("echo out; echo err >&2; exit 7");
      expect(result).toEqual({ exitCode: 7, stdout: "out\n", stderr: "err\n", timedOut: false });
    });

    it("starts in an empty workdir and honours cwd", async () => {
      expect((await sandbox.exec("pwd; ls -A | wc -l | tr -d ' '")).stdout).toBe(
        `${sandbox.workdir}\n0\n`,
      );
      await sandbox.exec("mkdir -p sub");
      expect((await sandbox.exec("pwd", { cwd: "sub" })).stdout).toBe(`${sandbox.workdir}/sub\n`);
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

    it("stops a command when the signal aborts", async () => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 1000);
      const started = Date.now();
      const result = await sandbox.exec("sleep 300", { signal: controller.signal });
      expect(result.exitCode).not.toBe(0);
      expect(Date.now() - started).toBeLessThan(20_000);
    });

    it(
      "waits for a long-running command",
      async () => {
        const result = await sandbox.exec(`sleep ${longSeconds}; echo done`, {
          timeoutMs: (longSeconds + 60) * 1000,
        });
        expect(result).toMatchObject({ exitCode: 0, stdout: "done\n", timedOut: false });
      },
      (longSeconds + 90) * 1000,
    );

    it("returns large output", async () => {
      const result = await sandbox.exec("head -c 2000000 /dev/zero | tr '\\0' 'a'");
      expect(result.exitCode).toBe(0);
      expect(result.stdout.length).toBe(2_000_000);
    }, 60_000);

    it("round-trips binary bytes and nested paths", async () => {
      const bytes = new Uint8Array(randomBytes(200_000));
      await sandbox.writeFile("deep/er/blob.bin", bytes);
      expect(Buffer.from(await sandbox.readFile("deep/er/blob.bin"))).toEqual(Buffer.from(bytes));
      await sandbox.writeFile("/tmp/abs/text.txt", "héllo");
      expect(Buffer.from(await sandbox.readFile("/tmp/abs/text.txt")).toString()).toBe("héllo");
    });

    it("throws a clear error for a missing file", async () => {
      await expect(sandbox.readFile("nope.txt")).rejects.toThrow(
        new RegExp(`Cannot read ${sandbox.workdir}/nope\\.txt`),
      );
    });

    it("clones a small public repo", async () => {
      const result = await sandbox.exec(
        "git clone --quiet --depth 1 https://gitlab.com/gitlab-examples/docker.git clone-target && ls clone-target",
        { timeoutMs: 120_000, env: { GIT_TERMINAL_PROMPT: "0" } },
      );
      expect(result.stderr).toBe("");
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("README");
    }, 150_000);

    it(
      "destroy is idempotent",
      async () => {
        const extra = await provider.create({ labels });
        await extra.destroy();
        await extra.destroy();
        await expect(extra.destroy()).resolves.toBeUndefined();
      },
      createTimeoutMs,
    );

    it(
      "cleanup removes old sandboxes and leaves young ones",
      async () => {
        const extra = await provider.create({ labels });
        expect(await provider.cleanup(60 * 60_000, onlyThisSuite)).toBe(0);
        expect((await extra.exec("echo alive")).stdout).toBe("alive\n");
        // The suite's own sandbox is swept too, so this runs last.
        expect(await provider.cleanup(0, onlyThisSuite)).toBe(2);
      },
      createTimeoutMs,
    );
  });
}
