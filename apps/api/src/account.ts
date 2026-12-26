/** The person's own account: who they are, what they used, and signing out. */

import { ROUTES, tokenUsageQuery, type MeResponse, type TokenUsage } from "@af/core";
import type { FastifyInstance } from "fastify";
import { bearerToken, hashToken } from "./auth";
import { HttpError } from "./errors";
import { parse, principalOf, userOf } from "./http";
import type { Service } from "./service";

export function registerAccount(api: FastifyInstance, service: Service) {
  const { store, analyst, reviews } = service;

  api.get(ROUTES.me, async (request): Promise<MeResponse> => {
    const principal = principalOf(request);
    const { userId, email, displayName, isAdmin } = principal;
    if (!(await store.getUser(userId)))
      throw new HttpError(401, "unauthorized", "Unknown account.");
    return {
      user: { id: userId, email, displayName, isAdmin },
      ...(service.gitlabEnabled === false && { gitlabAvailable: false }),
      ...(service.jiraDemo && { jiraDemo: true }),
      ...(service.fullstoryOrgId && { fullstoryOrgId: service.fullstoryOrgId }),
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

  api.post(ROUTES.authLogout, async (request) => {
    const token = bearerToken(request.headers.authorization);
    if (token) await store.revokeApiToken(hashToken(token));
    return { ok: true };
  });
}
