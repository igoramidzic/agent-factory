/**
 * Signing in with a GitLab access token, for a factory whose repositories are on
 * GitLab and which has no token of its own.
 *
 * The token says who the person is (GitLab is asked), and it is what the factory
 * then uses on their behalf: to list the projects they can pick, and in the
 * worker to clone, push and open merge requests for their tasks. It is kept
 * encrypted with their account; signing in again replaces it.
 */

import type { AccountStore, DirectoryStore, GitLabLoginResponse, SecretBox, User } from "@af/core";
import { createGitLabDirectory, ScmError, type GitLabDirectory } from "@af/scm-gitlab";
import { generateToken, hashToken } from "./auth";
import { HttpError } from "./errors";

export const GITLAB_PROVIDER = "gitlab";

export interface GitLabSignInOptions {
  url: string;
  store: AccountStore & DirectoryStore;
  secrets: SecretBox;
  signup: { mode: "allowlist" | "open"; allow: ReadonlySet<string> };
  /** For tests: the directory a token gives. */
  directoryFor?: (token: string) => GitLabDirectory;
}

export interface GitLabSignIn {
  signIn(gitlabToken: string): Promise<GitLabLoginResponse>;
  /** GitLab as this person's stored token sees it. Null when they have none that opens. */
  directoryForUser(userId: string): Promise<GitLabDirectory | null>;
}

export function sealGitLabToken(secrets: SecretBox, token: string): string {
  return secrets.seal(JSON.stringify({ accessToken: token }));
}

/** The token from stored credentials; null when they are missing or do not open. */
export function openGitLabToken(secrets: SecretBox, credentials: string | null): string | null {
  if (!credentials) return null;
  const opened = secrets.open(credentials);
  if (!opened) return null;
  try {
    const parsed = JSON.parse(opened) as { accessToken?: unknown };
    return typeof parsed.accessToken === "string" && parsed.accessToken ? parsed.accessToken : null;
  } catch {
    return null;
  }
}

export function createGitLabSignIn(options: GitLabSignInOptions): GitLabSignIn {
  const { store, secrets } = options;
  const directoryFor =
    options.directoryFor ?? ((token) => createGitLabDirectory({ url: options.url, token }));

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

  return {
    async signIn(gitlabToken) {
      const directory = directoryFor(gitlabToken);
      let account;
      let scopes: string[] | null;
      try {
        account = await directory.whoami();
        scopes = (await directory.tokenInfo())?.scopes ?? null;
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
        credentials: sealGitLabToken(secrets, gitlabToken),
      });
      const token = generateToken();
      await store.createApiToken({
        userId: user.id,
        name: "gitlab sign-in",
        tokenHash: hashToken(token),
      });
      return {
        token,
        user: { id: user.id, email: user.email, displayName: user.displayName },
        login: account.login,
      };
    },

    async directoryForUser(userId) {
      const account = await store.getScmAccountForUser(userId, GITLAB_PROVIDER);
      const token = openGitLabToken(secrets, account?.credentials ?? null);
      return token ? directoryFor(token) : null;
    },
  };
}
