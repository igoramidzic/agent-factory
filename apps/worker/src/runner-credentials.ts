import type { Env } from "@af/core";
import { gcpIdentityToken } from "@af/db";
import type { RemoteStoreOptions } from "./remote-store";

/** A Cloud Run task must not silently turn into a direct database worker. */
export function runnerCredentials(
  env: Env,
  source: NodeJS.ProcessEnv,
): Pick<RemoteStoreOptions, "grant" | "invocationToken"> {
  const grant = source.AF_RUNNER_GRANT;
  if (!env.CLOUD_RUN_EXECUTION && !grant) return {};
  if (
    env.AF_WORKER_MODE !== "once" ||
    !env.AF_STORE_URL ||
    new URL(env.AF_STORE_URL).protocol !== "https:"
  ) {
    throw new Error("Cloud Run runners require AF_WORKER_MODE=once and an HTTPS AF_STORE_URL.");
  }
  if (
    source.DATABASE_URL ||
    source.PGPASSWORD ||
    source.PGPASSFILE ||
    source.PGSERVICE ||
    source.PGHOST ||
    env.AF_CLOUD_SQL_INSTANCE ||
    env.AF_DB_HOST ||
    env.AF_DB_USER ||
    env.AF_DB_NAME ||
    env.AF_DB_SCHEMA ||
    source.AF_DB_AUTH ||
    env.AF_SECRET_KEY ||
    env.AF_BOOTSTRAP_TOKEN
  ) {
    throw new Error("Do not supply database settings or service secrets to a Cloud Run runner.");
  }
  if (!grant) return {};
  if (env.GITLAB_TOKEN)
    throw new Error("Do not configure a shared GitLab token on an assigned job.");
  if (
    !/^[A-Za-z0-9_-]{43}$/.test(grant) ||
    env.AF_RUNNER_TOKEN ||
    !env.CLOUD_RUN_EXECUTION ||
    env.AF_RUNNER_ID ||
    !env.AF_RUNNER_AUDIENCE?.startsWith("https://")
  ) {
    throw new Error(
      "Assigned jobs require Google identity, an HTTPS AF_RUNNER_AUDIENCE and the Cloud Run execution name.",
    );
  }
  delete source.AF_RUNNER_GRANT;
  return { grant, invocationToken: gcpIdentityToken(env.AF_RUNNER_AUDIENCE) };
}
