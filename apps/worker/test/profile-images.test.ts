import { randomUUID } from "node:crypto";
import { it, expect } from "vitest";
import { loadEnv, planVerification, type Repo } from "@af/core";
import { createSandboxProvider } from "../src/providers";
import { discoverLocalImages } from "../src/environment-image";
const profiles: { name: string; files: Record<string, string>; command: string }[] = [
  {
    name: "node",
    files: {
      "package.json": JSON.stringify({
        name: "fixture",
        version: "1.0.0",
        scripts: { test: "node --test basic.test.js" },
      }),
      "basic.test.js": "require('node:test')('works',()=>{})",
    },
    command: "npm run test",
  },
  {
    name: "python",
    files: { "requirements.txt": "", "tests/test_ok.py": "def test_ok():\n    assert True\n" },
    command: ".venv/bin/python -m pytest -q",
  },
  {
    name: "dotnet",
    files: {
      "Demo.csproj":
        '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>',
      "Demo.cs": "public class Demo {}",
    },
    command: "dotnet build --no-restore",
  },
];
it.skipIf(!process.env.AF_TEST_ENVIRONMENT_IMAGES).each(profiles)(
  "prepares an offline $name project and runs it in a disposable copy",
  async ({ name, files, command }) => {
    const env = loadEnv({
      AF_PROFILE: "local",
      AF_SANDBOX_RUNTIME: process.env.AF_TEST_SANDBOX_RUNTIME ?? "podman",
      AF_DB_SCHEMA: "test" + randomUUID().replaceAll("-", ""),
    });
    discoverLocalImages(env);
    const image = {
      node: env.AF_ENVIRONMENT_NODE_IMAGE,
      python: env.AF_ENVIRONMENT_PYTHON_IMAGE,
      dotnet: env.AF_ENVIRONMENT_DOTNET_IMAGE,
    }[name];
    expect(image).toBeTruthy();
    const provider = createSandboxProvider(env);
    const seed = await provider.create({ image, privateWorkspace: "prepare" });
    try {
      for (const [path, bytes] of Object.entries(files)) await seed.writeFile(path, bytes);
      const plan = await planVerification(seed, {} as Repo, "private");
      expect(plan.verify).toContain(command);
      for (const step of plan.setup) {
        const result = await seed.exec(step, { timeoutMs: 30000 });
        expect(result.exitCode, result.stderr + result.stdout).toBe(0);
      }
      await seed.freeze!();
      const box = await provider.create({ image, privateWorkspace: { seed: seed.id } });
      try {
        const result = await box.exec(command, { timeoutMs: 30000 });
        expect(result.exitCode, result.stderr + result.stdout).toBe(0);
      } finally {
        await box.destroy();
      }
    } finally {
      await seed.destroy();
    }
  },
  90000,
);
