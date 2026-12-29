import { loadFactoryConfig, resolveConfigPath, type Env, type ModelRegistry } from "@af/core";
import { syncCatalog, type PgStore, type SyncResult } from "@af/db";
import { createTranscriber } from "@af/models/transcription";
import type pg from "pg";
import type { AppOptions } from "./app";
import { TOKEN_PREFIX, hashToken } from "./auth";

export function titleOptions(
  env: Pick<Env, "AF_TITLE_MODEL" | "AF_AUTHOR_MODEL">,
  store: Pick<PgStore, "getTla">,
  models: ModelRegistry,
): Pick<AppOptions, "titleModel"> {
  if (env.AF_TITLE_MODEL === "off") return {};
  return {
    titleModel: async (tlaId, chatModel) =>
      models.languageModel(
        env.AF_TITLE_MODEL ??
          chatModel ??
          (tlaId ? (await store.getTla(tlaId))?.settings.authorModel : undefined) ??
          env.AF_AUTHOR_MODEL,
      ),
  };
}

/** A setting that cannot work stops the start instead of the first person who tries the microphone. */
export function transcriptionOptions(
  env: Env,
  models: ModelRegistry,
): Pick<AppOptions, "transcription"> {
  const transcriber = createTranscriber(env);
  if (!transcriber) return {};
  const cleanUp = env.AF_TRANSCRIPTION_CLEANUP_MODEL;
  return {
    transcription: {
      transcriber,
      ...(cleanUp && { cleanUpModel: models.languageModel(cleanUp) }),
    },
  };
}

/** Make the database's catalog match the catalog file, if there is one. */
export async function syncCatalogFile(
  pool: pg.Pool,
  env: Pick<Env, "AF_CONFIG_PATH">,
): Promise<(SyncResult & { path: string }) | null> {
  const path = resolveConfigPath(env.AF_CONFIG_PATH);
  if (!path) return null;
  const config = loadFactoryConfig(path);
  const result = await syncCatalog(pool, config, { scmProvider: config.defaults.scmProvider });
  return { ...result, path };
}

/** Local sign-in trusts every request, so nothing else may reach the API or say who people are. */
export function checkLocalSignIn(
  env: Pick<Env, "AF_AUTH_PROVIDER" | "AF_API_HOST" | "AF_GITLAB_SIGNIN" | "AF_OIDC_ISSUER">,
): void {
  if (env.AF_AUTH_PROVIDER !== "local") return;
  if (!["127.0.0.1", "::1", "localhost"].includes(env.AF_API_HOST))
    throw new Error(
      `AF_AUTH_PROVIDER=local trusts every request, so the API must listen on this machine only; AF_API_HOST is ${env.AF_API_HOST}. Use 127.0.0.1, or AF_AUTH_PROVIDER=token.`,
    );
  if (env.AF_GITLAB_SIGNIN)
    throw new Error("AF_GITLAB_SIGNIN is for AF_AUTH_PROVIDER=token, not local.");
  if (env.AF_OIDC_ISSUER)
    throw new Error("AF_OIDC_ISSUER is for AF_AUTH_PROVIDER=token, not local.");
}

/**
 * Where nobody can run `admin token create` (a managed service with no shell), the first token
 * comes from the platform's secret store: `email:af_...`. The person is made an admin if the
 * catalog does not know them. Returns their email, or nothing when the token is known already.
 */
export async function registerBootstrapToken(
  store: Pick<PgStore, "findUserByTokenHash" | "findUserByEmail" | "upsertUser" | "createApiToken">,
  setting: string,
): Promise<string | undefined> {
  const separator = setting.indexOf(":");
  const email = setting.slice(0, separator).trim();
  const token = setting.slice(separator + 1).trim();
  if (separator < 1 || !email.includes("@") || !token.startsWith(TOKEN_PREFIX) || token.length < 24)
    throw new Error(
      `AF_BOOTSTRAP_TOKEN must be <email>:<token>, the token starting with "${TOKEN_PREFIX}" and at least 24 characters long.`,
    );
  const tokenHash = hashToken(token);
  if (await store.findUserByTokenHash(tokenHash)) return;
  const user =
    (await store.findUserByEmail(email)) ??
    (await store.upsertUser({
      email,
      displayName: email.split("@")[0]!,
      isAdmin: true,
      scmLogins: {},
    }));
  await store.createApiToken({ userId: user.id, name: "bootstrap", tokenHash });
  return user.email;
}
