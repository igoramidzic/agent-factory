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

it.skipIf(!runtime)(
  "keeps files and the same networked checkout across commands",
  async ({ onTestFinished }) => {
    const provider = createDockerSandboxProvider({
      runtime,
      factoryId: randomUUID(),
      image: process.env.AF_TEST_SANDBOX_IMAGE ?? "docker.io/library/node:24-bookworm",
    });
    const box = await provider.create({ labels: { "chat-owner": "test" } });
    onTestFinished(() => box.destroy());
    expect((await box.exec("test -e /sys/class/net/eth0 && echo first > state.txt")).exitCode).toBe(
      0,
    );
    expect((await box.exec("cat state.txt")).stdout).toBe("first\n");
  },
  30000,
);
