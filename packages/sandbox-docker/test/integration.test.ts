import { it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { describeSandboxContract } from "@af/core/testing/sandbox-contract";
import { createDockerSandboxProvider } from "../src";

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
