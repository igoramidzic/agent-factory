import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

it("exits with 0, 1 or 2, and says on one line of stderr what went wrong", async ({
  onTestFinished,
}) => {
  const home = await mkdtemp(join(tmpdir(), "af-cli-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  /** The program as a shell runs it, with nothing saved and no factory to answer it. */
  const af = (...args: string[]) =>
    new Promise<{ code: unknown; stdout: string; stderr: string }>((resolve) => {
      const env = { PATH: process.env["PATH"], HOME: home, USERPROFILE: home };
      execFile(
        process.execPath,
        ["--import", tsx, main, ...args],
        { env: { ...env, AF_API_URL: "http://127.0.0.1:1" } },
        (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }),
      ).stdin?.end();
    });
  const [help, offline, unknown, misused] = await Promise.all([
    af("--help"),
    af("list"),
    af("frobnicate"),
    af("list", "--limit", "0"),
  ]);
  expect(help).toMatchObject({ code: 0, stderr: "" });
  expect(help.stdout).toContain("Usage: af");
  expect(offline).toMatchObject({ code: 1, stdout: "" });
  expect(offline.stderr).toMatch(/^af: Not signed in, and nothing answers at .*\n$/);
  expect(unknown).toEqual({
    code: 2,
    stdout: "",
    stderr: 'af: Unknown command "frobnicate". See af --help.\n',
  });
  expect(misused).toMatchObject({ code: 2, stdout: "" });
  expect(misused.stderr).toContain("must be an integer from 1 to 200");
}, 30_000);
