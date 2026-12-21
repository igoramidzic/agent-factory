import { it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import type { Writable } from "node:stream";
import { describeSandboxContract } from "@af/core/testing/sandbox-contract";
import { createDockerSandboxProvider } from "../src";
import { planVerification, runChecks, runSetup, type Repo } from "@af/core";

const runtime = process.env.AF_TEST_SANDBOX_RUNTIME;

describeSandboxContract("container runtime", {
  skip: !runtime,
  provider: () =>
    createDockerSandboxProvider({
      runtime,
      // Keep test containers invisible to workers and older tests sharing this daemon.
      factoryId: randomUUID(),
      image: process.env.AF_TEST_SANDBOX_IMAGE ?? "docker.io/library/node:24-bookworm",
      memory: "1g",
    }),
});

it.skipIf(!runtime)(
  "exchanges data only during offline preparation",
  async ({ onTestFinished }) => {
    const provider = createDockerSandboxProvider({
      runtime,
      factoryId: randomUUID(),
      image: process.env.AF_TEST_SANDBOX_IMAGE ?? "docker.io/library/node:24-bookworm",
    });
    const seed = await provider.create({ privateWorkspace: "prepare" });
    onTestFinished(() => seed.destroy());
    let input: Writable;
    let output = "";
    const result = await seed.exec(
      'test ! -e /sys/class/net/eth0 && echo ready && read -r reply && echo "$reply"',
      {
        timeoutMs: 10000,
        exchange(stdin) {
          input = stdin;
        },
        onOutput(stream, bytes) {
          if (stream !== "stdout") return;
          output += Buffer.from(bytes).toString();
          if (output === "ready\n") input.end("answer\n");
        },
      },
    );
    expect(result).toMatchObject({ exitCode: 0, stdout: "ready\nanswer\n" });
    await seed.freeze!();
    const copy = await provider.create({ privateWorkspace: { seed: seed.id } });
    onTestFinished(() => copy.destroy());
    await expect(copy.exec("hello", { exchange: () => {} })).rejects.toThrow(/preparation/);
  },
  30000,
);

it.skipIf(!runtime || !process.env.AF_TEST_PNPM_IMAGE)(
  "finds the image user's offline metadata and contents in both fresh volumes",
  async () => {
    const provider = createDockerSandboxProvider({
      runtime,
      factoryId: randomUUID(),
      image: process.env.AF_TEST_PNPM_IMAGE + ":ready",
    });
    const seed = await provider.create({ privateWorkspace: "prepare" });
    const probe = async (box: typeof seed) => {
      const result = await box.exec(
        'id -un; pnpm -v; pnpm store path; pnpm config get cache-dir; test -d "$PNPM_CONFIG_CACHE_DIR/v11/metadata-full" && test -d "$PNPM_CONFIG_STORE_DIR/v11" && test ! -d /sys/class/net/eth0',
      );
      expect(result.exitCode).toBe(0);
      expect(result.stdout.trim().split("\n")).toEqual([
        "node",
        "12.4.1",
        "/home/node/pnpm-store/v11",
        "/home/node/pnpm-cache",
      ]);
    };
    try {
      await probe(seed);
      await seed.freeze!();
      const copy = await provider.create({ privateWorkspace: { seed: seed.id } });
      try {
        await probe(copy);
      } finally {
        await copy.destroy();
      }
    } finally {
      await seed.destroy();
    }
  },
  30000,
);

it.skipIf(!runtime)(
  "restores a read-only preparation after the preparing worker exits and purges it on opt-out",
  async () => {
    const image = process.env.AF_TEST_SANDBOX_IMAGE ?? "docker.io/library/node:24-bookworm";
    const options = {
      factoryId: randomUUID(),
      runtime,
      image,
      preparedCache: { ttlMs: 48 * 60 * 60_000, maxEntries: 4 },
    };
    const key = randomUUID();
    const seed = await createDockerSandboxProvider(options).create({ privateWorkspace: "prepare" });
    const disabled = createDockerSandboxProvider({
      ...options,
      preparedCache: { ttlMs: 0, maxEntries: 0 },
    });
    try {
      expect(await seed.retainPrepared!(key)).toBe(false);
      await seed.writeFile("prepared", "initial");
      await seed.writeFile("absolute", seed.workdir);
      await seed.writeFile("/tmp/private", "disappears");
      await seed.freeze!();
      expect(await seed.retainPrepared!(key)).toBe(true);
      const restarted = createDockerSandboxProvider(options);
      expect(await restarted.list!()).toEqual([]);
      expect(await restarted.cleanup(0, () => true)).toBe(0);
      const other = createDockerSandboxProvider({ ...options, factoryId: randomUUID() });
      expect(await other.restorePrepared!(key, image)).toBeUndefined();
      expect(await restarted.restorePrepared!(key + "other", image)).toBeUndefined();
      for (let i = 0; i < 2; i++) {
        const found = await restarted.restorePrepared!(key, image);
        expect(found).toBeDefined();
        const command = await restarted.create({ privateWorkspace: { seed: found!.id } });
        try {
          expect("retainPrepared" in command).toBe(false);
          expect(
            (
              await command.exec(
                'test ! -e /tmp/private && test "$(cat absolute)" = "$PWD" && test "$(cat prepared)" = initial && echo changed >prepared && ! touch /af-seed/bad',
              )
            ).exitCode,
          ).toBe(0);
        } finally {
          await command.destroy();
        }
        expect(await found!.retainPrepared!(key)).toBe(true);
      }
      expect(await disabled.cleanup(0)).toBe(1);
      expect(await restarted.restorePrepared!(key, image)).toBeUndefined();
    } finally {
      await seed.destroy();
      await disabled.cleanup(0);
    }
  },
  60000,
);

for (const [language, image] of [
  ["Node", process.env.AF_TEST_NODE_IMAGE],
  ["Python", process.env.AF_TEST_PYTHON_IMAGE],
  [".NET", process.env.AF_TEST_DOTNET_IMAGE],
] as const) {
  it.skipIf(!runtime || !image)(
    "preserves " + language + " absolute install paths in the disposable command copy",
    async () => {
      const provider = createDockerSandboxProvider({
        factoryId: randomUUID(),
        runtime,
        image: image!,
      });
      const seed = await provider.create({ privateWorkspace: "prepare" });
      try {
        if (language === "Node") {
          await seed.writeFile(
            "package.json",
            JSON.stringify({
              name: "offline",
              version: "1.0.0",
              scripts: { postinstall: "exit 91", test: "echo offline-ok" },
            }),
          );
          await seed.writeFile(
            "package-lock.json",
            JSON.stringify({
              name: "offline",
              version: "1.0.0",
              lockfileVersion: 3,
              packages: { "": { name: "offline", version: "1.0.0" } },
            }),
          );
        } else if (language === "Python") {
          await seed.writeFile("requirements-dev.txt", "pytest\n");
          await seed.writeFile("tests/test_answer.py", "def test_answer():\n    assert 42 == 42\n");
        } else {
          const major = (await seed.exec("dotnet --version")).stdout.trim().split(".")[0];
          expect(major).toMatch(/^\d+$/);
          await seed.writeFile(
            "Sample.csproj",
            `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net${major}.0</TargetFramework><OutputType>Exe</OutputType></PropertyGroup></Project>`,
          );
          await seed.writeFile("Program.cs", 'System.Console.WriteLine("sample-ok");');
        }
        const { setup, verify } = await planVerification(seed, {} as Repo, "private");
        const report = await runSetup(seed, setup, 30_000);
        expect(report.every((step) => step.exitCode === 0)).toBe(true);
        await seed.freeze!();
        const box = await provider.create({ privateWorkspace: { seed: seed.id } });
        try {
          const checks = await runChecks(box, verify, null, 30_000);
          expect(checks.length).toBeGreaterThan(0);
          expect(checks.every((check) => check.passed)).toBe(true);
          if (language === "Node") {
            expect(checks[0]?.outputTail).toContain("offline-ok");
          } else if (language === "Python") {
            expect(checks[0]?.outputTail).toContain("1 passed");
            expect((await box.exec(".venv/bin/pip --version")).stdout).toContain(box.workdir);
          } else {
            expect((await box.exec("dotnet run --no-build")).stdout).toContain("sample-ok");
          }
        } finally {
          await box.destroy();
        }
      } finally {
        await seed.destroy();
      }
    },
    120_000,
  );
}

it.skipIf(!runtime)(
  "gives a private command its own PostgreSQL and Redis on loopback and removes them with it",
  async ({ onTestFinished }) => {
    const provider = createDockerSandboxProvider({
      runtime,
      factoryId: randomUUID(),
      image: process.env.AF_TEST_SANDBOX_IMAGE ?? "docker.io/library/node:24-bookworm",
    });
    const seed = await provider.create({ privateWorkspace: "prepare" });
    onTestFinished(() => seed.destroy());
    await seed.freeze!();
    const box = await provider.create({ privateWorkspace: { seed: seed.id } });
    onTestFinished(() => box.destroy());
    const env = await box.startServices!(["postgres", "redis"], new AbortController().signal);
    const result = await box.exec(
      `test ! -e /sys/class/net/eth0 &&
       (exec 3<>/dev/tcp/$PGHOST/$PGPORT) &&
       exec 4<>/dev/tcp/$REDIS_HOST/$REDIS_PORT &&
       printf 'PING\\r\\n' >&4 && read -r response <&4 && echo "$response"`,
      { env, timeoutMs: 5000 },
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe("+PONG");
    expect(
      (await provider.list!()).filter((s) => s.labels["agent-factory.service-parent"] === box.id),
    ).toHaveLength(2);
    await box.destroy();
    expect((await provider.list!()).map((s) => s.id)).toEqual([seed.id]);
  },
  330000,
);
