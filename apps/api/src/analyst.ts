import {
  AnalystAccessError,
  createSecretBox,
  oidcLoginRequestSchema,
  ROUTES,
  type CodebaseAnalyst,
  type Env,
  type OidcLoginRequest,
  type Principal,
} from "@af/core";
import type { PgStore } from "@af/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { readAnalystStream } from "./analyst-stream";
import { bearerToken, hashToken } from "./auth";
import { HttpError } from "./errors";
import { parse, principalOf, type RateLimiter } from "./http";
import { createOidcProvider } from "./oidc-signin";
import { normalizeBasePath } from "./web";

export type ConversationAnalyst = (
  taskId: string,
  requesterId: string,
) => {
  ask: CodebaseAnalyst;
  checkAccess(): Promise<void>;
};

/** Only the API chooses a destination. No request, tool input or repository
 * can override the URL, login, or upstream conversation history. */
export function createAnalyst(
  env: Env,
  store: Pick<PgStore, "analystGrant" | "connectAnalyst">,
  transport: typeof fetch = fetch,
) {
  const url = env.AF_CODEBASE_ANALYST_URL;
  if (!url) return;
  const secrets = createSecretBox(env.AF_CODEBASE_ANALYST_SECRET_KEY ?? env.AF_SECRET_KEY!);
  const issuer = env.AF_CODEBASE_ANALYST_OIDC_ISSUER!;
  const clientId = env.AF_CODEBASE_ANALYST_OIDC_CLIENT_ID!;
  const rootRedirectUri = env.AF_CODEBASE_ANALYST_ROOT_REDIRECT_URI;
  const scope = JSON.stringify([
    url,
    issuer,
    clientId,
    ...(rootRedirectUri ? [rootRedirectUri] : []),
  ]);
  const provider = createOidcProvider({ issuer, clientId, fetch: transport }, "openid email");
  const denied = () =>
    new HttpError(
      403,
      "analyst_access",
      "Could not connect Codebase Analyst. Check your company sign-in and try again.",
    );

  async function config() {
    try {
      const target = await provider.config();
      // The popup will trust messages from this origin.
      if (
        rootRedirectUri &&
        new URL(target.authorizationEndpoint).origin !== new URL(issuer).origin
      )
        throw denied();
      return target;
    } catch {
      throw new HttpError(502, "analyst_unavailable", "Codebase Analyst sign-in is unavailable.");
    }
  }

  async function connect(principal: Principal, tokenHash: string, input: OidcLoginRequest) {
    const callback = new URL(input.redirectUri);
    if (
      callback.protocol !== "https:" ||
      (rootRedirectUri
        ? input.redirectUri !== rootRedirectUri
        : callback.pathname !== normalizeBasePath(env.AF_WEB_BASE_PATH)) ||
      callback.username ||
      callback.password ||
      callback.search ||
      callback.hash
    )
      throw denied();
    // This exchange never signs someone into Boxes, creates a user or
    // replaces a GitLab account. Keep upstream diagnostics out of API errors.
    const { tokens, idToken, claims, started } = await provider.exchange(input).catch(() => {
      throw denied();
    });
    const accessToken = tokens.access_token;
    if (
      typeof accessToken !== "string" ||
      !/^[!-~]+$/.test(accessToken) ||
      typeof tokens.token_type !== "string" ||
      tokens.token_type.toLowerCase() !== "bearer" ||
      typeof tokens.expires_in !== "number" ||
      !Number.isSafeInteger(tokens.expires_in) ||
      typeof claims.sub !== "string" ||
      !claims.sub
    )
      throw denied();
    const expiresAt = new Date(
      Math.min(Number(claims.exp) * 1000, started + tokens.expires_in * 1000),
    );
    if (!(expiresAt.getTime() > Date.now())) throw denied();
    // Some issuers supply email claims only via UserInfo. Resolve once at
    // connection time and require the same verified subject on both responses.
    const identity =
      claims.email_verified === undefined || claims.email === undefined
        ? await provider.userInfo(accessToken, claims.sub).catch(() => {
            throw denied();
          })
        : claims;
    if (
      claims.email_verified === false ||
      identity.email_verified !== true ||
      typeof identity.email !== "string" ||
      identity.email.toLowerCase() !== principal.email.toLowerCase()
    ) {
      throw new HttpError(
        403,
        "analyst_identity",
        "Connect with the verified company email of your account here.",
      );
    }
    const userId = principal.userId;
    const sealed = secrets.seal(JSON.stringify({ scope, userId, accessToken, idToken }));
    if (!(await store.connectAnalyst(userId, tokenHash, { sealed, expiresAt }))) throw denied();
    return { ok: true as const };
  }

  const forTask: ConversationAnalyst = (taskId, requesterId) => {
    let used: string | undefined;
    const current = () => store.analystGrant(taskId, requesterId);
    async function checkAccess() {
      if (used && used !== (await current())) throw new AnalystAccessError();
    }
    return {
      checkAccess,
      async ask(question, parent) {
        const signal = AbortSignal.any([
          parent,
          AbortSignal.timeout(env.AF_CODEBASE_ANALYST_TIMEOUT_MS),
        ]);
        signal.throwIfAborted();
        const sealed = await current();
        const plaintext = sealed && secrets.open(sealed);
        if (!plaintext) throw new AnalystAccessError();
        const credentials = JSON.parse(plaintext) as {
          scope: string;
          userId: string;
          accessToken: string;
          idToken: string;
        };
        if (credentials.scope !== scope || credentials.userId !== requesterId)
          throw new AnalystAccessError();
        const { accessToken, idToken } = credentials;
        signal.throwIfAborted();
        // No preflight, redirects or automatic replay of a streaming POST.
        const response = await transport(url, {
          method: "POST",
          redirect: "error",
          signal,
          headers: {
            Accept: "text/event-stream",
            "Content-Type": "application/json",
            Authorization: "Bearer " + accessToken,
            "X-ID-Token": idToken,
          },
          body: JSON.stringify({ message: question, history: [] }),
        });
        if (
          !response.ok ||
          !response.body ||
          response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
            "text/event-stream"
        ) {
          await response.body?.cancel().catch(() => {});
          if (response.status === 401 || response.status === 403) throw new AnalystAccessError();
          throw new Error("Codebase Analyst unavailable.");
        }
        const answer = await readAnalystStream(response.body);
        signal.throwIfAborted();
        if (answer.includes(accessToken) || answer.includes(idToken))
          throw new Error("Unsafe Codebase Analyst response.");
        if (sealed !== (await current())) throw new AnalystAccessError();
        used = sealed;
        return answer;
      },
    };
  };
  return { config, connect, forTask, rootRedirectUri };
}

/** Connecting the analyst to the sign-in that the request came with. */
export function registerAnalyst(
  api: FastifyInstance,
  analyst: NonNullable<ReturnType<typeof createAnalyst>>,
  connections: RateLimiter,
) {
  function signedInPrincipal(request: FastifyRequest) {
    const principal = principalOf(request);
    if (!principal.signedIn)
      throw new HttpError(
        403,
        "analyst_access",
        "Sign in yourself, not with an API token, to connect Codebase Analyst.",
      );
    return principal;
  }
  api.get(ROUTES.analyst, async (request) => {
    signedInPrincipal(request);
    return analyst.config();
  });
  api.post(ROUTES.analyst, async (request) => {
    const principal = signedInPrincipal(request);
    connections.take(principal.userId);
    const token = bearerToken(request.headers.authorization);
    if (!token) throw new HttpError(403, "analyst_access", "Invalid session.");
    const input = parse(oidcLoginRequestSchema, request.body);
    return analyst.connect(principal, hashToken(token), input);
  });
}
