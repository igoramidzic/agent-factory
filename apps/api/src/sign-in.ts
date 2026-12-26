/** Signing in, for callers who have no API token yet. */

import {
  gitlabLoginRequestSchema,
  gitlabOAuthLoginRequestSchema,
  oidcLoginRequestSchema,
  ROUTES,
  type GitLabLoginResponse,
  type GitLabOAuthConfig,
  type OidcConfig,
  type OidcLoginResponse,
} from "@af/core";
import type { FastifyInstance } from "fastify";
import { HttpError } from "./errors";
import { parse, RateLimiter } from "./http";
import type { Service } from "./service";

const disabled = () =>
  new HttpError(
    404,
    "signin_disabled",
    "This Agent Factory has no sign-in configured. Ask its operator for an API token.",
  );

export function registerSignIn(
  open: FastifyInstance,
  { gitlabSignIn, oidcSignIn }: Pick<Service, "gitlabSignIn" | "oidcSignIn">,
) {
  /** By address, since nobody is known here yet. */
  const attempts = new RateLimiter(20, 10 * 60_000, "Too many sign-in attempts. Try again later.");

  open.post(ROUTES.authGitlab, async (request): Promise<GitLabLoginResponse> => {
    if (!gitlabSignIn) throw disabled();
    attempts.take(request.ip);
    const { token } = parse(gitlabLoginRequestSchema, request.body);
    return gitlabSignIn.signIn(token.trim());
  });

  open.get(ROUTES.authGitlabOAuth, async (): Promise<GitLabOAuthConfig> => {
    const config = gitlabSignIn?.oauthConfig();
    if (!config) throw disabled();
    return config;
  });
  open.post(ROUTES.authGitlabOAuth, async (request): Promise<GitLabLoginResponse> => {
    if (!gitlabSignIn?.oauthConfig()) throw disabled();
    attempts.take(request.ip);
    return gitlabSignIn.signInWithCode(parse(gitlabOAuthLoginRequestSchema, request.body));
  });

  open.get(ROUTES.authOidc, async (): Promise<OidcConfig> => {
    if (!oidcSignIn) throw disabled();
    return oidcSignIn.config();
  });
  open.post(ROUTES.authOidc, async (request): Promise<OidcLoginResponse> => {
    if (!oidcSignIn) throw disabled();
    attempts.take(request.ip);
    return oidcSignIn.signInWithCode(parse(oidcLoginRequestSchema, request.body));
  });
}
