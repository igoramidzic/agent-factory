// Build trusted toolchains, never the user's repository or its Dockerfile.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const runtime = process.env.AF_SANDBOX_RUNTIME || "podman";
if (!["docker", "podman"].includes(runtime)) throw Error("Use docker or podman.");
const all = ["node", "python", "dotnet", "rust", "go"];
const profiles = process.argv.length > 2 ? [...new Set(process.argv.slice(2))] : all;
if (profiles.some((p) => !all.includes(p))) throw Error("Choose node, python, dotnet, rust or go.");
const cwd = fileURLToPath(new URL("../deploy/profiles/", import.meta.url));
for (const profile of profiles) {
  const tag = "localhost/af-environment-" + profile + ":v1";
  const args = ["build", "-f", "Containerfile", "--target", profile, "-t", tag];
  for (const name of ["NODE_BASE", "DOTNET_BASE", "RUST_BASE", "GO_BASE", "PNPM_VERSION"]) {
    const value = process.env["AF_BUILD_" + name];
    if (value) args.push("--build-arg", name + "=" + value);
  }
  execFileSync(runtime, [...args, "."], { cwd, stdio: "inherit" });
  const check = {
    node: "pnpm --version",
    python: "python3 -m pytest --version",
    dotnet: "dotnet --version",
    rust: "cargo --version && cargo fmt --version && cargo clippy --version",
    go: "go version",
  }[profile];
  execFileSync(
    runtime,
    [
      "run",
      "--rm",
      "--network",
      "none",
      "--entrypoint",
      "/bin/bash",
      tag,
      "-lc",
      "set -e; git --version; node --version; " + check,
    ],
    { cwd, stdio: "inherit" },
  );
  console.log("AF_ENVIRONMENT_" + profile.toUpperCase() + "_IMAGE=" + tag);
}
