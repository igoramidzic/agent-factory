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
