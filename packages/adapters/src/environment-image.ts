import { spawnSync } from "node:child_process";
import type { Env, RepositorySnapshot, WorkspaceEnvironment } from "@af/core";

/**
 * Cloud Run starts a sandbox from a template the service declares, not from an
 * image. A deployment declares one template per toolchain under these names.
 */
export const CLOUD_RUN_TEMPLATES = {
  node: "node",
  dotnet: "dotnet",
  python: "python",
  rust: "rust",
  go: "go",
  universal: "universal",
} as const;

/** Chats without a saved profile use the same automatic selection as saved ones.
 * Only pinned root filenames inform detection. Mixed or partial trees use the
 * deployment's general toolchain, as do repositories that need different ones. */
export async function environmentImage(
  env: Env,
  profile: WorkspaceEnvironment["profile"] = "auto",
  open: () => Promise<RepositorySnapshot[]>,
): Promise<string> {
  const cloudRun = env.AF_SANDBOX_PROVIDER === "cloud-run";
  const fallback = cloudRun ? CLOUD_RUN_TEMPLATES.universal : env.AF_SANDBOX_IMAGE;
  const images: Record<keyof typeof CLOUD_RUN_TEMPLATES, string | undefined> = cloudRun
    ? CLOUD_RUN_TEMPLATES
    : {
        node: env.AF_ENVIRONMENT_NODE_IMAGE,
        dotnet: env.AF_ENVIRONMENT_DOTNET_IMAGE,
        python: env.AF_ENVIRONMENT_PYTHON_IMAGE,
        rust: env.AF_ENVIRONMENT_RUST_IMAGE,
        go: env.AF_ENVIRONMENT_GO_IMAGE,
        universal: env.AF_ENVIRONMENT_UNIVERSAL_IMAGE,
      };
  if (profile !== "auto") return images[profile] ?? fallback;
  if (!Object.values(images).some(Boolean)) return fallback;
  const chosen = await Promise.all((await open()).map((snapshot) => choose(images, snapshot)));
  const [image] = chosen;
  return (chosen.every((one) => one === image) ? image : images.universal) ?? fallback;
}

/** The image of the only toolchain that a repository names, or else the general one. */
async function choose(
  images: Record<keyof typeof CLOUD_RUN_TEMPLATES, string | undefined>,
  snapshot: RepositorySnapshot,
) {
  const { entries, truncated } = await snapshot.tree("", false);
  const roots = entries.filter((f) => /^100(644|755)$/.test(f.mode)).map((f) => f.path);
  const matches = (["node", "dotnet", "python", "rust", "go"] as const).filter((family) =>
    roots.some((path) =>
      ({
        node: /^package\.json$/,
        dotnet: /^(?:global\.json|.+\.(?:slnx?|[cf]sproj|vbproj))$/i,
        python:
          /^(?:pyproject\.toml|uv\.lock|setup\.py|requirements(?:-dev)?\.txt|poetry\.lock|Pipfile)$/,
        rust: /^Cargo\.toml$/,
        go: /^go\.(?:mod|work)$/,
      })[family].test(path),
    ),
  );
  if (truncated || matches.length !== 1) return images.universal;
  return images[matches[0]!] ?? images.universal;
}

/** The local build command installs known tags. Resolve once to immutable
 * local IDs at startup, without pulling missing images or changing .env. */
export function discoverLocalImages(
  env: Env,
  inspect = (tag: string) =>
    spawnSync(env.AF_SANDBOX_RUNTIME, ["image", "inspect", "--format", "{{.Id}}", tag], {
      encoding: "utf8",
      timeout: 5000,
    }).stdout?.trim(),
) {
  if (env.AF_PROFILE !== "local" || env.AF_SANDBOX_PROVIDER !== "docker") return;
  for (const profile of ["NODE", "PYTHON", "DOTNET", "RUST", "GO"] as const) {
    const key = `AF_ENVIRONMENT_${profile}_IMAGE` as const;
    if (env[key]) continue;
    const id = inspect(`localhost/af-environment-${profile.toLowerCase()}:v1`);
    if (id && /^(sha256:)?[a-f0-9]{64}$/.test(id)) env[key] = id;
  }
}
