/**
 * The sandbox contract against real Fly Machines. Needs a token and an app that
 * exists and holds nothing else:
 *
 *   FLY_API_TOKEN=... AF_TEST_FLY_APP=af-sandboxes-test pnpm --filter @af/sandbox-fly test
 */

import { describeSandboxContract } from "@af/core/testing/sandbox-contract";
import { createFlySandboxProvider } from "../src";

const token = process.env.FLY_API_TOKEN;
const app = process.env.AF_TEST_FLY_APP;

describeSandboxContract("Fly Machines", {
  skip: !token || !app,
  provider: () =>
    createFlySandboxProvider({
      token: token ?? "",
      app: app ?? "",
      image: "docker.io/library/node:24-bookworm",
      region: process.env.AF_TEST_FLY_REGION,
      cpus: 1,
      memoryMb: 1024,
    }),
});
