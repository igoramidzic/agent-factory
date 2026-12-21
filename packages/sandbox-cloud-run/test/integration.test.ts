import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeSandboxContract } from "@af/core/testing/sandbox-contract";
import { afterAll } from "vitest";
import { createCloudRunSandboxProvider } from "../src";

// The contract against real Cloud Run sandboxes. It runs only inside a Cloud Run
// container deployed with the sandbox launcher and a sandbox template whose
// image has bash, git and ps. The service image ships without test dependencies,
// so this needs an image built with them:
//
//   AF_TEST_SANDBOX_CLOUD_RUN_TEMPLATE=<template> pnpm --filter @af/sandbox-cloud-run test
const template = process.env.AF_TEST_SANDBOX_CLOUD_RUN_TEMPLATE;
const root = mkdtempSync(join(tmpdir(), "af-cr-contract-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describeSandboxContract("Cloud Run sandboxes", {
  skip: !template,
  provider: () => createCloudRunSandboxProvider({ template: template ?? "", root }),
});
