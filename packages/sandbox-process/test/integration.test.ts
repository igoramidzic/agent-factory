import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeSandboxContract } from "@af/core/testing/sandbox-contract";
import { afterAll } from "vitest";
import { createProcessSandboxProvider } from "../src";

// The contract is run against this machine itself, so only where that was asked
// for: it writes under /tmp and clones a repository from the internet.
//
//   AF_TEST_SANDBOX_PROCESS=1 pnpm --filter @af/sandbox-process test
const enabled = process.env.AF_TEST_SANDBOX_PROCESS === "1" && process.platform !== "win32";
const root = mkdtempSync(join(tmpdir(), "af-sbx-contract-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describeSandboxContract("processes on this machine", {
  skip: !enabled,
  provider: () => createProcessSandboxProvider({ root }),
  longCommandSeconds: 5,
});
