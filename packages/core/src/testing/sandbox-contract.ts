/**
 * The behaviour every sandbox adapter must have, as one test suite. Each adapter
 * package calls `describeSandboxContract` from its integration test, against the
 * real runtime or service, so that the pipeline can rely on the same semantics
 * whichever provider is configured.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ExecResult, Sandbox, SandboxProvider } from "../ports/sandbox";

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
    let initialDirectory: ExecResult;
    // Other worktrees and live workers may be using this same container runtime.
    const labels = { suite: "contract-" + randomBytes(12).toString("hex") };
    const onlyThisSuite = (candidate: Readonly<Record<string, string>>) =>
      candidate.suite === labels.suite ? undefined : false;

    beforeAll(async () => {
      provider = options.provider();
      sandbox = await provider.create({ labels });
      initialDirectory = await sandbox.exec("pwd && ls -A");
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
      expect(initialDirectory).toMatchObject({ exitCode: 0, stdout: `${sandbox.workdir}\n` });
      await sandbox.exec("mkdir -p sub");
      expect((await sandbox.exec("pwd", { cwd: "sub" })).stdout).toBe(`${sandbox.workdir}/sub\n`);
    });

    it("exposes env to that command only", async () => {
      const withEnv = await sandbox.exec('echo "$AF_SECRET"', { env: { AF_SECRET: "hunter2" } });
      expect(withEnv.stdout).toBe("hunter2\n");
      expect((await sandbox.exec('echo "[$AF_SECRET]"')).stdout).toBe("[]\n");
      expect((await sandbox.exec('test -n "$HOME"')).exitCode).toBe(0);
    });

    it("does not inherit host environment", async ({ onTestFinished }) => {
      vi.stubEnv("AF_HOST_ONLY", "leak");
      onTestFinished(() => {
        vi.unstubAllEnvs();
      });
      const result = await sandbox.exec('echo "[$AF_HOST_ONLY]"');
      expect(result.stdout).toBe("[]\n");
    });

    it("passes stdin", async () => {
      expect((await sandbox.exec("cat", { stdin: "hello stdin" })).stdout).toBe("hello stdin");
    });

    it("times out and kills the process tree", async () => {
      const started = Date.now();
      const result = await sandbox.exec(
        "(sleep 300 & echo $! > child.pid); echo started; sleep 300",
        {
          timeoutMs: 1500,
        },
      );
      expect(result.timedOut).toBe(true);
      expect(result.exitCode).toBe(124);
      expect(result.stdout).toContain("started");
      expect(Date.now() - started).toBeLessThan(20_000);
      // Only look for the child this test started. Other suites can share the host.
      const left = await sandbox.exec('ps -p "$(cat child.pid)" -o stat=');
      expect(left.stderr).toBe("");
      // A zombie has exited and is waiting to be reaped by the container's init.
      expect(left.stdout.trim()).toMatch(/^$|^Z/);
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
      const absolute = `${sandbox.workdir}/abs/text.txt`;
      await sandbox.writeFile(absolute, "héllo");
      expect(Buffer.from(await sandbox.readFile("abs/text.txt")).toString()).toBe("héllo");
    });

    it("throws a clear error for a missing file", async () => {
      await expect(sandbox.readFile("nope.txt")).rejects.toThrow(
        new RegExp(`Cannot read ${sandbox.workdir}/nope\\.txt`),
      );
    });

    it("clones the repository from a git bundle without remote access", async () => {
      const result = await sandbox.exec(
        `
        set -e
        git init -q -b main source
        echo fixture > source/README
        git -C source add README
        git -C source -c user.name=Fixture -c user.email=fixture@example.test commit -qm initial
        git -C source bundle create ../repo.bundle --all
        git clone -q repo.bundle clone-target
        cat clone-target/README
      `,
        { env: { GIT_CONFIG_GLOBAL: "/dev/null" } },
      );
      expect(result).toMatchObject({ exitCode: 0, stdout: "fixture\n" });
    });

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
        // A local runtime can also host real tasks or another test run. Only this
        // fixture is eligible for age-based cleanup, even with a zero threshold.
        const suite = randomUUID();
        const extra = await provider.create({ labels: { suite } });
        const cleanup = (age: number) =>
          provider.cleanup(age, (labels) => (labels.suite === suite ? undefined : false));
        try {
          expect(await cleanup(60 * 60_000)).toBe(0);
          expect((await extra.exec("echo alive")).stdout).toBe("alive\n");
          expect(await cleanup(0)).toBe(1);
          expect((await sandbox.exec("echo kept")).stdout).toBe("kept\n");
        } finally {
          await extra.destroy();
        }
      },
      createTimeoutMs,
    );
  });
}
