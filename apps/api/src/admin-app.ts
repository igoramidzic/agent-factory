/**
 * The admin app inside the service: its pages under /admin, and what they ask under /admin/api.
 * Everyone who is signed in may use it. It only reads, except that it can ask Cloud Run to start the
 * job of the codebase index, that people choose there which repositories that job and auto review work
 * on, and that they leave evaluations for auto review and for the evaluator of the chats to run.
 * Nothing that chats do depends on it.
 */

import { resolve } from "node:path";
import {
  adminApi,
  adminSettings,
  cloudRunJob,
  Database,
  deployedEvaluator,
  PAGE_HEADERS,
  type AdminParts,
  type Browsers,
  type Problem,
  type StartJob,
} from "@af/admin-api";
import type { AuthProvider, Env } from "@af/core";
import { gcpAccessToken } from "@af/db";
import { githubBrowser } from "@af/scm-git";
import { gitlabBrowser } from "@af/scm-gitlab";
import type { FastifyInstance } from "fastify";
import type { PersonalToken } from "./gitlab-accounts";
import { principalOf, setPrincipal } from "./http";
import { createWebApp, type WebApp } from "./web";

/** Where requests arrive: whatever gives the service a base path strips it again. */
export const ADMIN_PREFIX = "/admin";
/** For each of its parts. The chats need the database more. */
const CONNECTIONS = 2;

export interface AdminApp {
  register: (scope: FastifyInstance, auth: AuthProvider) => Promise<void>;
  close: () => Promise<void>;
}

export interface AdminOptions {
  /** Where `env` comes from. It also has what is not among the settings of the chats. */
  source?: Record<string, string | undefined>;
  startJob?: StartJob;
  /** With whose access somebody looks around on GitLab. */
  gitlabToken?: PersonalToken;
}

/** Undefined where the deployment does not offer it. `root`: the checkout, with the built pages. */
export function createAdminApp(
  env: Env,
  root: string,
  {
    source = process.env,
    startJob = env.AF_CODEBASE_INDEX_JOB
      ? cloudRunJob({ job: env.AF_CODEBASE_INDEX_JOB, token: gcpAccessToken() })
      : undefined,
    gitlabToken = async () => env.GITLAB_TOKEN || null,
  }: AdminOptions = {},
): AdminApp | undefined {
  if (!env.AF_ADMIN_ENABLED) return;
  // The database is the one of the chats.
  const settings = adminSettings.parse({
    ...env,
    AF_AUTO_REVIEW_DB_SCHEMA: source.AF_AUTO_REVIEW_DB_SCHEMA || undefined,
    AF_CHAT_EVALUATOR_DB_SCHEMA: source.AF_CHAT_EVALUATOR_DB_SCHEMA || undefined,
  });
  const database = new Database(settings, CONNECTIONS);
  const { AF_AVAILABLE_MODELS: available, AF_AUTHOR_MODEL: author } = env;
  const evaluator = deployedEvaluator(source.AF_START_ROLES, () => ({
    available,
    usual: env.AF_DEFAULT_MODEL ?? author,
  }));
  // Only on one machine is there an account of GitHub, as for the chats.
  const github = env.AF_PROFILE === "local" && env.AF_GITHUB_ENABLED ? githubBrowser() : undefined;
  const choices: AdminParts["choices"] = {
    // The tokens of the index and of auto review stay with them.
    async browsers(_area, request) {
      const offered: Browsers = github ? { github } : {};
      if (!env.AF_GITLAB_ENABLED) return offered;
      const token = await gitlabToken(principalOf(request).userId).catch(() => null);
      offered.gitlab = token
        ? gitlabBrowser({ url: env.AF_SCM_GITLAB_URL, token, groups: env.AF_SCM_GITLAB_GROUPS })
        : env.AF_GITLAB_PLUGIN
          ? "GitLab is not connected. Connect it in the chats' Settings → Plugins to look around, or add a path by hand."
          : "You have no GitLab sign-in here. Sign in to the chats with GitLab to look around, or add a path by hand.";
      return offered;
    },
  };
  const pages = createWebApp(
    resolve(root, "apps/admin/dist"),
    (env.AF_WEB_BASE_PATH ?? "") + ADMIN_PREFIX,
  );
  return {
    async register(scope, auth) {
      await scope.register(
        async (api) => {
          requireSignIn(api, auth);
          adminApi(api, {
            settings,
            database,
            deployed: true,
            choices,
            models: () => ({ available, author }),
            who: (request) => {
              const { userId, displayName } = principalOf(request);
              return { id: userId, name: displayName };
            },
            ...(startJob && { startJob }),
            ...(evaluator && { evaluator }),
          });
        },
        // Open pages ask every few seconds. Only what goes wrong is worth a line in the log.
        { prefix: "/api", logLevel: "warn" },
      );
      if (!(await pages.find("/")))
        scope.log.warn(
          "The admin app has no pages here. `pnpm --filter @af/admin build` makes them.",
        );
      servePages(scope, pages);
    },
    close: () => database.close(),
  };
}

/** The same sign-in as for the chats, whose pages keep it in the browser for both. */
function requireSignIn(api: FastifyInstance, auth: AuthProvider) {
  api.addHook("onRequest", async (request, reply) => {
    const { authorization, host, origin } = request.headers;
    const principal = await auth.authenticate({ authorization, host, origin });
    if (!principal)
      return reply
        .code(401)
        .header("cache-control", "private, no-store")
        .send({ message: "Sign in first." } satisfies Problem);
    setPrincipal(request, principal);
  });
}

/** They say nothing about anybody, so they need no sign-in. */
function servePages(scope: FastifyInstance, pages: WebApp) {
  for (const path of ["/", "/*"])
    scope.get(path, async ({ url }, reply) => {
      const file = await pages.find(url.split("?")[0]!.slice(ADMIN_PREFIX.length) || "/");
      reply.headers(PAGE_HEADERS);
      // A page that is still open can ask for a file of an older version.
      if (!file)
        return reply.code(404).type("text/plain; charset=utf-8").send("There is no such file.");
      return reply
        .header("content-type", file.type)
        .header("cache-control", file.cacheControl)
        .send(file.body);
    });
}
