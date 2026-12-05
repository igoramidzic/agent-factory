import { describeSandboxContract } from "@af/core/testing/sandbox-contract";
import { createDockerSandboxProvider } from "../src";

const runtime = process.env.AF_TEST_SANDBOX_RUNTIME;

describeSandboxContract("container runtime", {
  skip: !runtime,
  provider: () =>
    createDockerSandboxProvider({
      runtime,
      image: "docker.io/library/node:24-bookworm",
      memory: "1g",
    }),
});
