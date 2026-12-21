import { randomBytes, randomUUID } from "node:crypto";
import {
  API_PREFIX,
  ROUTES,
  type Env,
  type PluginStatus,
  type SecretBox,
  type JiraDemoStore,
  type JiraWrite,
} from "@af/core";
import { PgPluginConnections, PgJiraDemo } from "@af/db";
import type pg from "pg";
import { createJiraClient, executeJiraWrite } from "./jira-cloud";
import { createDemoJiraClient, executeDemoJiraWrite } from "./jira-demo-client";
import { z } from "zod";
import { hashToken } from "./auth";
import { HttpError } from "./errors";

const scopes = ["read:jira-work", "read:jira-user", "write:jira-work"];
const tokens = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().int().positive(),
});
const resources = z.array(
  z.object({
    id: z.string().regex(/^[a-zA-Z0-9-]{1,128}$/),
    url: z.url({ protocol: /^https$/ }),
    scopes: z.array(z.string()),
  }),
);
const callback = z.object({
  state: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
  code: z.string().min(1).max(8192).optional(),
});
const grant = z.object({
  plugin: z.literal("jira"),
  userId: z.string(),
  clientId: z.string(),
  connectionId: z.uuid(),
  site: z.string(),
  cloudId: z.string(),
  accessToken: z.string(),
  refreshToken: z.string(),
  expiresAt: z.number(),
});

export type JiraPlugin = ReturnType<typeof createJiraPlugin> | ReturnType<typeof createDemoPlugin>;

/** Select the provider once for this deployment, never from chat or browser input. */
export function configureJira(env: Env, pool: pg.Pool, secrets?: SecretBox) {
  const board = env.AF_JIRA_DEMO ? new PgJiraDemo(pool) : undefined;
  if (env.AF_JIRA_PLUGIN_MODE === "demo") {
    if (!board) throw new Error("The Jira demo board is disabled.");
    // Switching providers must never replace a real grant or reuse a cloud proposal.
    const plugin = createDemoPlugin(board, new PgPluginConnections(pool, "jira-demo"));
    return { board, plugin };
  }
  const plugin =
    env.AF_JIRA_CLIENT_ID && secrets
      ? createJiraPlugin(env, new PgPluginConnections(pool, "jira"), secrets)
      : undefined;
  return { board, plugin };
}

function createDemoPlugin(board: JiraDemoStore, connections: PgPluginConnections) {
  return {
    async status(userId: string): Promise<PluginStatus> {
      return {
        id: "jira",
        configured: true,
        demo: true,
        connected: !!(await connections.read(userId)),
      };
    },
    async connect(userId: string) {
      await connections.connectLocal(userId);
      return { demo: true } as const;
    },
    disconnect: (userId: string) => connections.disconnect(userId),
    async access(userId: string) {
      const connectionId = await connections.read(userId);
      return connectionId ? { site: "demo", connectionId, board } : null;
    },
  };
}

/** The model receives only the read client. Confirmation binds the same user's write operation. */
export async function jiraSession(plugin: Pick<JiraPlugin, "access"> | undefined, userId: string) {
  const access = await plugin?.access(userId);
  if (!access) return null;
  const { site, connectionId } = access;
  if ("board" in access) {
    return {
      site,
      connectionId,
      client: createDemoJiraClient(access.board, userId),
      execute: (write: JiraWrite) => executeDemoJiraWrite(access.board, userId, write),
    };
  }
  return {
    site,
    connectionId,
    client: createJiraClient(access),
    execute: (write: JiraWrite) =>
      executeJiraWrite(access, write, { signal: AbortSignal.timeout(30000) }),
  };
}

export function createJiraPlugin(
  env: Env,
  store: PgPluginConnections,
  secrets: SecretBox,
  transport: typeof fetch = fetch,
) {
  const clientId = env.AF_JIRA_CLIENT_ID!;
  const redirectUri = env.AF_JIRA_REDIRECT_URI!;
  const redirect = new URL(redirectUri);
  const base = redirectUri.slice(0, -(API_PREFIX + ROUTES.pluginCallback("jira")).length);

  // The authorization URL may be copied to another browser. Bind the state to
  // both the initiating account and an independent, same-browser secret.
  function cookie(value: string) {
    const secure = redirect.protocol === "https:" ? "; Secure" : "";
    return `af_jira_oauth=${value}; Path=${redirect.pathname}; HttpOnly; SameSite=Lax; Max-Age=${value ? 600 : 0}${secure}`;
  }

  async function connect(userId: string) {
    const state = randomBytes(32).toString("base64url");
    const nonce = randomBytes(32).toString("base64url");
    await store.begin(userId, hashToken(state + ":" + nonce));
    const params = new URLSearchParams({
      audience: "api.atlassian.com",
      client_id: clientId,
      scope: [...scopes, "offline_access"].join(" "),
      redirect_uri: redirectUri,
      state,
      response_type: "code",
      prompt: "consent",
    });
    return {
      url: "https://auth.atlassian.com/authorize?" + params.toString(),
      cookie: cookie(nonce),
    };
  }

  async function exchange(fields: Record<string, string>) {
    const result = await transport("https://auth.atlassian.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: env.AF_JIRA_CLIENT_SECRET,
        ...fields,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (!result.ok) {
      if (
        [400, 403].includes(result.status) &&
        z.object({ error: z.literal("invalid_grant") }).safeParse(await result.json()).success
      )
        return null;
      throw new Error("Jira authorization failed.");
    }
    const token = tokens.parse(await result.json());
    return {
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      expiresAt: Date.now() + token.expires_in * 1000,
    };
  }

  async function complete(query: unknown, cookies: string | undefined) {
    const input = callback.safeParse(query);
    const nonce = /(?:^|;\s*)af_jira_oauth=([a-zA-Z0-9_-]{43})(?:;|$)/.exec(cookies ?? "")?.[1];
    if (!input.success || !nonce) return false;
    const { state, code } = input.data;
    const connectionId = randomUUID();
    const userId = await store.claim(hashToken(state + ":" + nonce), connectionId);
    if (!userId || !code) return false;
    const token = await exchange({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
    });
    if (!token) return false;
    const result = await transport("https://api.atlassian.com/oauth/token/accessible-resources", {
      headers: { Authorization: "Bearer " + token.accessToken, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (!result.ok) return false;
    const sites = resources
      .parse(await result.json())
      .filter(
        ({ url, scopes: allowed }) =>
          (!env.AF_JIRA_SITE || env.AF_JIRA_SITE === new URL(url).origin) &&
          scopes.every((scope) => allowed.includes(scope)),
      );
    // Account-level grants can span multiple sites. Never guess a write target.
    if (sites.length !== 1) return false;
    const { id: cloudId, url } = sites[0]!;
    const site = new URL(url).origin;
    const sealed = secrets.seal(
      JSON.stringify({
        plugin: "jira",
        userId,
        clientId,
        connectionId,
        site,
        cloudId,
        ...token,
      }),
    );
    return store.finish(userId, connectionId, sealed);
  }

  function open(userId: string, sealed: string | null) {
    const raw = sealed && secrets.open(sealed);
    if (!raw) return null;
    // Another provider may use the same secret box for non-JSON credentials.
    // Never surface a parser exception containing part of that plaintext.
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
    const { data } = grant.safeParse(parsed);
    if (
      !data ||
      data.userId !== userId ||
      data.clientId !== clientId ||
      (env.AF_JIRA_SITE && data.site !== env.AF_JIRA_SITE)
    )
      return null;
    return data;
  }

  async function status(userId: string): Promise<PluginStatus> {
    const current = open(userId, await store.read(userId));
    return {
      id: "jira",
      configured: true,
      connected: !!current,
      ...(current && { site: current.site }),
    };
  }

  async function access(userId: string) {
    const sealed = await store.read(userId);
    const current = open(userId, sealed);
    if (!current || !sealed) return null;
    let active = current;
    if (current.expiresAt <= Date.now() + 60_000) {
      const refreshed = await store.refresh(userId, sealed, async () => {
        try {
          const next = await exchange({
            grant_type: "refresh_token",
            refresh_token: current.refreshToken,
          });
          return next && secrets.seal(JSON.stringify({ ...current, ...next }));
        } catch {
          throw new HttpError(503, "jira_unavailable", "Jira is unavailable. Try again later.");
        }
      });
      const updated = open(userId, refreshed);
      if (!updated || updated.connectionId !== current.connectionId) return null;
      active = updated;
    }
    const { accessToken, site, cloudId, connectionId } = active;
    return { accessToken, site, cloudId, connectionId };
  }

  return {
    status,
    connect,
    access,
    disconnect: (userId: string) => store.disconnect(userId),
    async callback(query: unknown, cookies: string | undefined) {
      const ok = await complete(query, cookies).catch(() => false);
      return {
        cookie: cookie(""),
        url: base + "/settings/plugins?jira=" + (ok ? "connected" : "error"),
      };
    },
  };
}
