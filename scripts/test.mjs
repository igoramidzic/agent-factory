#!/usr/bin/env node
// `pnpm test`: the Vitest suites, then the Rust backend's tests (crates/).
//
//   pnpm test                                   everything
//   pnpm test packages/core/test/x.test.ts -t y  Vitest only, with those arguments
//
// Arguments select Vitest tests, so a focused run skips cargo; `pnpm test:rust`
// runs the Rust tests alone.
import { spawnSync } from "node:child_process";
import process from "node:process";

const args = process.argv.slice(2);
const steps = [["vitest", ["run", ...args]]];
if (args.length === 0) steps.push(["cargo", ["test", "--workspace", "--locked"]]);

for (const [command, commandArgs] of steps) {
  const result = spawnSync(command, commandArgs, { stdio: "inherit" });
  if (result.error) {
    console.error(`Could not run ${command}: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}
