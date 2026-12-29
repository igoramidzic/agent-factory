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
  AF_ENVIRONMENT_RUST_IMAGE: "cargo",
  AF_ENVIRONMENT_GO_IMAGE: "golang",
});
const snapshot = (paths: string[], truncated = false) => ({
  revision: { provider: "git" as const, sha: "f".repeat(40), ref: "main" },
  tree: async () => ({
    truncated,
    entries: paths.map((path) => ({ path, id: "a".repeat(40), mode: "100644" })),
  }),
  blob: async () => Buffer.alloc(0),
});
const open = (paths: string[], truncated = false) =>
  vi.fn(async () => [snapshot(paths, truncated)]);
it.each([
  ["node", ["package.json"]],
  ["python", ["uv.lock"]],
  ["sdk", ["demo.csproj"]],
  ["cargo", ["Cargo.toml"]],
  ["golang", ["go.mod", "go.sum"]],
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
it("gives several repositories one image: their own when they agree, else the general one", async () => {
  const all =
    (...repositories: string[][]) =>
    () =>
      Promise.resolve(repositories.map((paths) => snapshot(paths)));
  const image = (...repositories: string[][]) =>
    environmentImage(env, "auto", all(...repositories));
  expect(await image(["package.json"], ["package.json", "README.md"])).toBe("node");
  expect(await image(["package.json"], ["demo.csproj"])).toBe("all");
  // Nothing says what the second one needs.
  expect(await image(["package.json"], ["README.md"])).toBe("all");
  const without = { ...env, AF_ENVIRONMENT_UNIVERSAL_IMAGE: undefined };
  expect(await environmentImage(without, "auto", all(["package.json"], ["uv.lock"]))).toBe(
    "default",
  );
});
it("names a Cloud Run template per toolchain, whatever images are configured", async () => {
  const cloudRun = loadEnv({ AF_SANDBOX_PROVIDER: "cloud-run", AF_ENVIRONMENT_NODE_IMAGE: "img" });
  expect(await environmentImage(cloudRun, "auto", open(["package.json"]))).toBe("node");
  expect(await environmentImage(cloudRun, "auto", open(["uv.lock"]))).toBe("python");
  expect(await environmentImage(cloudRun, "auto", open(["a.csproj", "uv.lock"]))).toBe("universal");
  expect(await environmentImage(cloudRun, "auto", open(["Cargo.toml", "Cargo.lock"]))).toBe("rust");
  expect(await environmentImage(cloudRun, "auto", open(["go.work"]))).toBe("go");
  expect(await environmentImage(cloudRun, "auto", open(["go.mod", "package.json"]))).toBe(
    "universal",
  );
  expect(await environmentImage(cloudRun, "go", open([]))).toBe("go");
  expect(await environmentImage(cloudRun, "dotnet", open([]))).toBe("dotnet");
  expect(await environmentImage(cloudRun, "universal", open([]))).toBe("universal");
});
it("discovers local installed images only, leaving explicit choices intact", () => {
  const inspect = vi.fn((tag: string) => (tag.includes("python") ? "b".repeat(64) : "unknown"));
  const local = loadEnv({ AF_PROFILE: "local", AF_ENVIRONMENT_NODE_IMAGE: "custom" });
  discoverLocalImages(local, inspect);
  expect(local.AF_ENVIRONMENT_NODE_IMAGE).toBe("custom");
  expect(local.AF_ENVIRONMENT_PYTHON_IMAGE).toBe("b".repeat(64));
  expect(local.AF_ENVIRONMENT_DOTNET_IMAGE).toBeUndefined();
  discoverLocalImages(loadEnv({}), inspect);
  expect(inspect).toHaveBeenCalledTimes(4);
});
