/**
 * Signing in with GitLab, for a factory whose repositories are on GitLab and
 * which has no token of its own. Two ways in, with the same result:
 *
 * - an access token the person made in GitLab and pastes here;
 * - GitLab's OAuth sign-in (AF_GITLAB_OAUTH_CLIENT_ID): the browser goes to
 *   GitLab and comes back with a code, which the API trades for tokens.
 *
 * The token says who the person is (GitLab is asked), and it is what the factory
 * then uses on their behalf: to list the projects they can pick, and in the
 * worker to clone, push and open merge requests for their tasks. It is kept
 * encrypted with their account; signing in again replaces it.
 */

import type {
  AccountStore,
  DirectoryStore,
  GitLabLoginResponse,
  GitLabOAuthConfig,
  GitLabOAuthLoginRequest,
  SecretBox,
  User,
} from "@af/core";
import {
  createGitLabDirectory,
  currentGitLabToken,
  exchangeGitLabCode,
  openGitLabCredentials,
  ScmError,
  sealGitLabCredentials,
  type GitLabCredentials,
  type GitLabDirectory,
} from "@af/scm-gitlab";
import { generateToken, hashToken } from "./auth";
import { HttpError } from "./errors";

export const GITLAB_PROVIDER = "gitlab";

export interface GitLabSignInOptions {
  url: string;
  store: AccountStore & DirectoryStore;
  secrets: SecretBox;
  signup: { mode: "allowlist" | "open"; allow: ReadonlySet<string> };
  /** AF_SCM_GITLAB_GROUPS: list only projects under these groups. */
  groups?: readonly string[];
  /** An OAuth application registered in GitLab: turns on "Sign in with GitLab". */
  oauth?: { clientId: string; fetch?: typeof fetch };
  /** For tests: the directory a token gives. */
  directoryFor?: (token: string) => GitLabDirectory;
  now?: () => number;
  /** Told when GitLab does not renew someone's token. */
  onRefreshError?: (error: unknown) => void;
}

/** The OAuth scope asked for: the API, which also covers reading the person's own user. */
export const GITLAB_OAUTH_SCOPE = "api";

export interface GitLabSignIn {
  signIn(gitlabToken: string): Promise<GitLabLoginResponse>;
  /** Null when no OAuth application is configured. */
  oauthConfig(): GitLabOAuthConfig | null;
  signInWithCode(input: GitLabOAuthLoginRequest): Promise<GitLabLoginResponse>;
  /**
   * This person's GitLab token, refreshed when it is about to expire. Everything
   * that acts for them goes through here. Null when they must sign in again.
   */
  tokenForUser: (userId: string) => Promise<string | null>;
  /** GitLab as this person's stored token sees it. Null when they have none that opens. */
  directoryForUser(userId: string): Promise<GitLabDirectory | null>;
}

/** The access token from stored credentials; null when they are missing or do not open. */
export function openGitLabToken(secrets: SecretBox, credentials: string | null): string | null {
  return openGitLabCredentials(secrets, credentials)?.accessToken ?? null;
}

export function createGitLabSignIn(options: GitLabSignInOptions): GitLabSignIn {
  const { store, secrets } = options;
  const url = options.url.replace(/\/+$/, "");
  const directoryFor =
    options.directoryFor ??
    ((token) => createGitLabDirectory({ url, token, groups: options.groups }));
  const oauthClient = options.oauth && {
    url,
    clientId: options.oauth.clientId,
    ...(options.oauth.fetch && { fetch: options.oauth.fetch }),
  };

  async function userFor(account: {
    id: string;
    login: string;
    name: string;
    email: string | null;
  }): Promise<User> {
    const linked = await store.findScmAccount(GITLAB_PROVIDER, account.id);
    if (linked) {
      const user = await store.getUser(linked.userId);
      if (user) return user;
    }
    const existing =
      (account.email ? await store.findUserByEmail(account.email) : null) ??
      (await store.findUserByScmLogin(GITLAB_PROVIDER, account.login));
    if (existing) {
      // A username or address can pass to another GitLab account (after a rename);
      // a person here already linked to a different account is not this one.
      const held = await store.getScmAccountForUser(existing.id, GITLAB_PROVIDER);
      if (held && held.subject !== account.id) {
        throw new HttpError(
          403,
          "signup_not_allowed",
          `Someone here already signs in with another GitLab account that was called ${account.login} or had its email address. Ask this Agent Factory's operator to sort it out.`,
        );
      }
      return store.upsertUser({
        email: existing.email,
        displayName: existing.displayName,
        isAdmin: existing.isAdmin,
        scmLogins: { ...existing.scmLogins, [GITLAB_PROVIDER]: account.login },
      });
    }
    const allowed =
      options.signup.mode === "open" || options.signup.allow.has(account.login.toLowerCase());
    if (!allowed) {
      throw new HttpError(
        403,
        "signup_not_allowed",
        `${account.login} is not on the list of people who can use this Agent Factory. Ask its operator to add you.`,
      );
    }
    return store.upsertUser({
      email: account.email ?? `${account.id}+${account.login}@users.noreply.gitlab.com`,
      displayName: account.name,
      isAdmin: false,
      scmLogins: { [GITLAB_PROVIDER]: account.login },
    });
  }

  /**
   * Who the token belongs to, then their account and a factory token. A token
   * from OAuth has the scope that was asked for, and GitLab's endpoint for
   * reading a token's own scopes is for access tokens only.
   */
  async function signInWith(
    credentials: GitLabCredentials,
    checkScopes: boolean,
  ): Promise<GitLabLoginResponse> {
    const gitlabToken = credentials.accessToken;
    const directory = directoryFor(gitlabToken);
    let account;
    let scopes: string[] | null = null;
    try {
      account = await directory.whoami();
      if (checkScopes) scopes = (await directory.tokenInfo())?.scopes ?? null;
    } catch (error) {
      if (error instanceof ScmError && (error.status === 401 || error.status === 403)) {
        throw new HttpError(
          401,
          "unauthorized",
          `GitLab at ${directory.url} does not accept that token. It needs the api scope.`,
        );
      }
      throw new HttpError(
        502,
        "gitlab_unreachable",
        `Could not ask GitLab at ${directory.url} whose token that is: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (scopes && !scopes.includes("api")) {
      throw new HttpError(
        400,
        "token_scope",
        `That token's scopes are ${scopes.join(", ") || "none"}. Opening merge requests needs api: create a token with that scope.`,
      );
    }
    const user = await userFor(account);
    await store.saveScmAccount({
      userId: user.id,
      provider: GITLAB_PROVIDER,
      subject: account.id,
      login: account.login,
      credentials: sealGitLabCredentials(secrets, credentials),
    });
    const token = generateToken();
    await store.createApiToken({
      userId: user.id,
      name: "gitlab sign-in",
      gitlabSession: true,
      tokenHash: hashToken(token),
    });
    return {
      token,
      user: { id: user.id, email: user.email, displayName: user.displayName },
      login: account.login,
    };
  }

  const tokenForUser = (userId: string) =>
    currentGitLabToken({
      store,
      secrets,
      userId,
      oauth: oauthClient,
      ...(options.now && { now: options.now }),
      ...(options.onRefreshError && { onRefreshError: options.onRefreshError }),
    });

  return {
    signIn: (gitlabToken) => signInWith({ accessToken: gitlabToken }, true),

    oauthConfig: () =>
      oauthClient ? { url, clientId: oauthClient.clientId, scope: GITLAB_OAUTH_SCOPE } : null,

    async signInWithCode(input) {
      if (!oauthClient) {
        throw new HttpError(404, "signin_disabled", "Sign-in with GitLab is not configured here.");
      }
      let credentials: GitLabCredentials;
      try {
        credentials = await exchangeGitLabCode(oauthClient, input, (options.now ?? Date.now)());
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof ScmError && error.status !== undefined && error.status < 500) {
          throw new HttpError(401, "unauthorized", `${message}. Start the sign-in again.`);
        }
        throw new HttpError(502, "gitlab_unreachable", message);
      }
      return signInWith(credentials, false);
    },

    tokenForUser,

    async directoryForUser(userId) {
      const token = await tokenForUser(userId);
      return token ? directoryFor(token) : null;
    },
  };
}
