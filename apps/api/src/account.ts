/** The person's own account: who they are, their MCP tokens, and signing out. */

import {
  createMcpTokenSchema,
  ROUTES,
  tokenUsageQuery,
  type MeResponse,
  type TokenUsage,
} from "@af/core";
import type { FastifyInstance } from "fastify";
import { bearerToken, generateMcpToken, hashToken } from "./auth";
import { toMcpTokenDto } from "./dto";
import { HttpError } from "./errors";
import { idParams, parse, principalOf, RateLimiter, userOf } from "./http";
import type { Service } from "./service";

export function registerAccount(api: FastifyInstance, service: Service) {
  const { store, auth, analyst, reviews } = service;

  api.get(ROUTES.me, async (request): Promise<MeResponse> => {
    const principal = principalOf(request);
    const { userId, email, displayName, isAdmin } = principal;
    if (!(await store.getUser(userId)))
      throw new HttpError(401, "unauthorized", "Unknown account.");
    return {
      user: { id: userId, email, displayName, isAdmin },
      ...(service.gitlabEnabled === false && { gitlabAvailable: false }),
      ...(service.jiraDemo && { jiraDemo: true }),
      ...(analyst &&
        principal.gitlabSession && {
          analyst: {
            connected: !!principal.analystSessionId,
            rootRedirectUri: analyst.rootRedirectUri,
          },
        }),
      ...(reviews && (await reviews.available(userId)) && { reviewsAvailable: true }),
    };
  });

  api.get(ROUTES.tokenUsage, (request): Promise<TokenUsage> => {
    const { timeZone } = parse(tokenUsageQuery, request.query);
    return store.tokenUsage(userOf(request), timeZone);
  });

  if (auth.id === "token") {
    const created = new RateLimiter(10, 10 * 60_000, "Too many token requests. Try again later.");
    api.get(ROUTES.mcpTokens, async (request) =>
      (await store.listMcpTokens(userOf(request))).map(toMcpTokenDto),
    );
    api.post(ROUTES.mcpTokens, async (request, reply) => {
      const userId = userOf(request);
      const { name } = parse(createMcpTokenSchema, request.body);
      created.take(userId);
      const token = generateMcpToken();
      const issued = await store.createMcpToken(userId, name, hashToken(token));
      reply.status(201);
      return { ...toMcpTokenDto(issued), token };
    });
    api.delete(`${ROUTES.mcpTokens}/:id`, async (request) => {
      const { id } = parse(idParams, request.params);
      if (!(await store.revokeMcpToken(userOf(request), id)))
        throw new HttpError(404, "not_found", "No such MCP token.");
      return { ok: true };
    });
  }

  api.post(ROUTES.authLogout, async (request) => {
    const token = bearerToken(request.headers.authorization);
    if (token) await store.revokeApiToken(hashToken(token));
    return { ok: true };
  });
}
