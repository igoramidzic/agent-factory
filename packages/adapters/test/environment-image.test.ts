import { expect, it, vi } from "vitest";
import { loadEnv } from "@af/core";
import { discoverLocalImages, environmentImage } from "../src/environment-image";

const env = loadEnv({
  AF_PROFILE: "local",
  AF_SANDBOX_IMAGE: "default",
  AF_ENVIRONMENT_UNIVERSAL_IMAGE: "all",
  AF_ENVIRONMENT_NODE_IMAGE: "node",
  AF_ENVIRONMENT_PYTHON_IMAGE: "python",
  AF_ENVIRONMENT_DOTNET_IMAGE: "sdk",
});
const open = (paths: string[], truncated = false) =>
  vi.fn(async () => ({
    revision: { provider: "git" as const, sha: "f".repeat(40), ref: "main" },
    tree: async () => ({
      truncated,
      entries: paths.map((path) => ({ path, id: "a".repeat(40), mode: "100644" })),
    }),
    blob: async () => Buffer.alloc(0),
  }));
it.each([
  ["node", ["package.json"]],
  ["python", ["uv.lock"]],
  ["sdk", ["demo.csproj"]],
  ["all", ["uv.lock", "package.json"]],
  ["all", ["README.md"]],
] as const)("selects %s from pinned root names", async (expected, files) => {
  expect(await environmentImage(env, "auto", open([...files]))).toBe(expected);
});
it("handles partial trees and explicit profiles", async () => {
  const read = open(["package.json"], true);
  expect(await environmentImage(env, "auto", read)).toBe("all");
  expect(await environmentImage(env, "dotnet", read)).toBe("sdk");
  expect(await environmentImage(loadEnv({}), "auto", read)).toBe(loadEnv({}).AF_SANDBOX_IMAGE);
  expect(read).toHaveBeenCalledOnce();
});
it("discovers local installed images only, leaving explicit choices intact", () => {
  const inspect = vi.fn((tag: string) => (tag.includes("python") ? "b".repeat(64) : "unknown"));
  const local = loadEnv({ AF_PROFILE: "local", AF_ENVIRONMENT_NODE_IMAGE: "custom" });
  discoverLocalImages(local, inspect);
  expect(local.AF_ENVIRONMENT_NODE_IMAGE).toBe("custom");
  expect(local.AF_ENVIRONMENT_PYTHON_IMAGE).toBe("b".repeat(64));
  expect(local.AF_ENVIRONMENT_DOTNET_IMAGE).toBeUndefined();
  discoverLocalImages(loadEnv({}), inspect);
  expect(inspect).toHaveBeenCalledTimes(2);
});
