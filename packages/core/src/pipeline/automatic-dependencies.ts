import type { WorkspaceEnvironment } from "../api-contract";
import type { Repo } from "../domain";
import { PACKAGE_ORIGIN, type Sandbox, type PackageDownload } from "../ports/sandbox";
import { privatePnpmInstall } from "./verify";
import { extraDownloads } from "./python-dotnet";

// Missing access on a saved snapshot means legacy mirror-only access.
// An explicit catalog setup (even an empty list) owns dependency preparation.
export function allowsPublicDependencies(repo: Repo, environment?: WorkspaceEnvironment) {
  return (!environment || environment.dependencyAccess === "public") && !repo.setup;
}

// Only the pinned checkout can seed public package requests. Prepare recipes
// before edits are restored, and read the commit (not the overlay) when running
// the fetch. Scratch directories never include user config or project hooks.
const scratch = 'source_dir=$PWD; work=$(mktemp -d /tmp/af-node.XXXXXXXX) && cd "$work"';
const manifest = (file: string) => 'git -C "$source_dir" show HEAD:' + file + " > " + file;

export async function automaticDownloads(box: Sandbox, setup: readonly string[]) {
  const downloads: PackageDownload[] = [];
  const npm = setup.find((c) =>
    /^npm (ci|install) --offline --ignore-scripts --no-audit --no-fund( --package-lock=false)?$/.test(
      c,
    ),
  );
  const pnpm = setup.includes(privatePnpmInstall);
  if (npm || pnpm) {
    // Never silently substitute a public registry for a private one.
    const eligible = await box.exec(
      [
        "test ! -e .npmrc && test ! -L .npmrc && test ! -e npm-shrinkwrap.json",
        "test -f package.json && test ! -L package.json",
        "test ! -L pnpm-workspace.yaml && test ! -L pnpm-lock.yaml && test ! -L package-lock.json",
        "! grep -Eiq 'registry|_auth|token' pnpm-workspace.yaml 2>/dev/null",
        "! grep -Ei 'tarball:|\"resolved\"[[:space:]]*:' pnpm-lock.yaml package-lock.json 2>/dev/null | grep -E 'https?://' | grep -Ev 'https://registry\\.npmjs\\.org/'",
      ].join(" && "),
    );
    if (eligible.exitCode === 0) {
      const flags = " --ignore-scripts --registry=" + PACKAGE_ORIGIN;
      if (pnpm)
        downloads.push({
          family: "npm",
          command: [
            scratch,
            manifest("pnpm-lock.yaml"),
            // Large metadata responses can exhaust small VMs. Limit concurrent
            // requests and let glibc return large temporary allocations promptly.
            "MALLOC_ARENA_MAX=2 MALLOC_MMAP_THRESHOLD_=131072 " +
              "PNPM_CONFIG_STORE_DIR=/tmp/af-pnpm-store PNPM_CONFIG_OFFLINE=false " +
              "PNPM_CONFIG_FETCH_RETRIES=0 PNPM_CONFIG_NETWORK_CONCURRENCY=2 pnpm fetch --ignore-pnpmfile" +
              flags,
          ].join(" && "),
          env: {
            PNPM_CONFIG_STORE_DIR: "/tmp/af-pnpm-store",
            PNPM_CONFIG_REGISTRY: PACKAGE_ORIGIN,
            npm_config_registry: PACKAGE_ORIGIN,
          },
        });
      else if (npm) {
        const locked = npm.startsWith("npm ci");
        downloads.push({
          family: "npm",
          command: [
            scratch,
            manifest("package.json"),
            ...(locked ? [manifest("package-lock.json")] : []),
            (locked ? "npm ci" : "npm install --package-lock=false") +
              flags +
              " --no-audit --no-fund --fetch-retries=0 --replace-registry-host=npmjs",
          ].join(" && "),
          env: { npm_config_registry: PACKAGE_ORIGIN },
        });
      }
    }
  }
  return [...downloads, ...(await extraDownloads(box, setup, PACKAGE_ORIGIN))];
}
