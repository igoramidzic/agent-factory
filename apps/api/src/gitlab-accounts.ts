/**
 * People's own GitLab accounts, for a factory which has no token of its own. Where
 * GitLab signs people in, the account also says who they are. Elsewhere it is a plugin:
 * someone who is signed in already connects it, and can disconnect it again.
 *
 * Either way the browser goes to GitLab's OAuth sign-in (AF_GITLAB_OAUTH_CLIENT_ID) and
 * comes back with a code, which the API trades for tokens. Without that application, people
 * can still sign in with an access token they made in GitLab, but not connect the plugin.
 *
 * The factory uses the token on their behalf: to list the projects they can pick, and
 * to read, push and open merge requests for their chats. It is kept encrypted with their
 * account; signing in or connecting again replaces it.
 */

import {
  errorMessage,
  usesPersonalGitLab,
  type AccountStore,
  type ConnectGitLabRequest,
  type DirectoryStore,
  type Env,
  type GitLabLoginResponse,
  type GitLabOAuthConfig,
  type GitLabOAuthLoginRequest,
  type PluginStatus,
  type SecretBox,
  type User,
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
/** How long GitLab has to say whether it still takes a token, before a chat goes on without. */
const CONFIRM_MS = 5000;

/** Someone's own GitLab token, renewed when it is due. Null: they have none that works. */
export type PersonalToken = (userId: string) => Promise<string | null>;

/**
 * What GitLab is asked with for this person. A missing or expired personal token must never fall
 * back to the service account.
 */
export const gitlabToken = async (
  env: Pick<Env, "AF_GITLAB_SIGNIN" | "AF_GITLAB_PLUGIN" | "GITLAB_TOKEN">,
  userId: string,
  personalToken?: PersonalToken,
) => (usesPersonalGitLab(env) ? personalToken?.(userId) : env.GITLAB_TOKEN);

export interface GitLabAccountsOptions {
  url: string;
  store: AccountStore & DirectoryStore;
  secrets: SecretBox;
  /** Who may sign in with GitLab. Absent: nobody, because it is a plugin. */
  signup?: { mode: "allowlist" | "open"; allow: ReadonlySet<string> };
  /** AF_SCM_GITLAB_GROUPS: list only projects under these groups. */
  groups?: readonly string[];
  /** An OAuth application registered in GitLab. Absent: nobody can connect the plugin. */
  oauth?: { clientId: string; fetch?: typeof fetch };
  /** For tests: the directory a token gives. */
  directoryFor?: (token: string) => GitLabDirectory;
  now?: () => number;
  /** Told when GitLab does not renew someone's token. */
  onRefreshError?: (error: unknown) => void;
}

/** The OAuth scope asked for: the API, which also covers reading the person's own user. */
const GITLAB_OAUTH_SCOPE = "api";

export interface GitLabAccounts {
  signIn(gitlabToken: string): Promise<GitLabLoginResponse>;
  /** Null when no OAuth application is configured. */
  oauthConfig(): GitLabOAuthConfig | null;
  signInWithCode(input: GitLabOAuthLoginRequest): Promise<GitLabLoginResponse>;
  /** The connection as the settings show it. */
  status(userId: string): Promise<PluginStatus>;
  /** Links a GitLab account to someone who is signed in already. */
  connect(userId: string, input: ConnectGitLabRequest): Promise<void>;
  disconnect(userId: string): Promise<void>;
  /**
   * This person's GitLab token, refreshed when it is about to expire. Everything
   * that acts for them goes through here. Null when they must sign in or connect again.
   */
  tokenForUser: PersonalToken;
  /**
   * The same, once GitLab was asked whether it still takes the token. One that ran out or was
   * revoked there is forgotten, so that the person is asked to connect again.
   */
  confirmedToken: PersonalToken;
  /** GitLab as this person's stored token sees it. Null when they have none that opens. */
  directoryForUser(userId: string): Promise<GitLabDirectory | null>;
}

export function createGitLabAccounts(options: GitLabAccountsOptions): GitLabAccounts {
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
    const { signup } = options;
    if (!signup)
      throw new HttpError(404, "signin_disabled", "People do not sign in with GitLab here.");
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
    const allowed = signup.mode === "open" || signup.allow.has(account.login.toLowerCase());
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
   * Who the token belongs to, once it can do what chats need. A token from OAuth has the
   * scope that was asked for, and GitLab's endpoint for reading a token's own scopes is
   * for access tokens only.
   */
  async function identify({ accessToken: gitlabToken }: GitLabCredentials, checkScopes: boolean) {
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
        `Could not ask GitLab at ${directory.url} whose token that is: ${errorMessage(error)}`,
      );
    }
    if (scopes && !scopes.includes("api")) {
      throw new HttpError(
        400,
        "token_scope",
        `That token's scopes are ${scopes.join(", ") || "none"}. Opening merge requests needs api: create a token with that scope.`,
      );
    }
    return account;
  }

  async function signInWith(
    credentials: GitLabCredentials,
    checkScopes: boolean,
  ): Promise<GitLabLoginResponse> {
    const account = await identify(credentials, checkScopes);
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
      signedIn: true,
      tokenHash: hashToken(token),
    });
    return {
      token,
      user: { id: user.id, email: user.email, displayName: user.displayName },
      login: account.login,
    };
  }

  async function exchange(input: GitLabOAuthLoginRequest): Promise<GitLabCredentials> {
    if (!oauthClient) {
      throw new HttpError(404, "signin_disabled", "Sign-in with GitLab is not configured here.");
    }
    try {
      return await exchangeGitLabCode(oauthClient, input, (options.now ?? Date.now)());
    } catch (error) {
      const message = errorMessage(error);
      if (error instanceof ScmError && error.status !== undefined && error.status < 500) {
        throw new HttpError(401, "unauthorized", `${message}. Start the sign-in again.`);
      }
      throw new HttpError(502, "gitlab_unreachable", message);
    }
  }

  const oauthConfig = () =>
    oauthClient ? { url, clientId: oauthClient.clientId, scope: GITLAB_OAUTH_SCOPE } : null;

  /** The account someone connects. What GitLab refused must not read as the end of their session. */
  async function connecting(input: ConnectGitLabRequest) {
    if (!oauthClient)
      throw new HttpError(503, "plugin_disabled", "Connecting GitLab is not configured here.");
    try {
      const credentials = await exchange(input);
      return { credentials, account: await identify(credentials, false) };
    } catch (error) {
      if (error instanceof HttpError && error.status === 401)
        throw new HttpError(400, "gitlab_refused", error.message);
      throw error;
    }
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

  /** Only a clear no counts. GitLab can be slow or down, and the token still be good. */
  async function refuses(token: string) {
    let timer: NodeJS.Timeout | undefined;
    const slow = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), CONFIRM_MS);
    });
    const asked = directoryFor(token)
      .whoami()
      .then(
        () => false,
        (error: unknown) => error instanceof ScmError && error.status === 401,
      );
    return Promise.race([asked, slow]).finally(() => clearTimeout(timer));
  }

  async function confirmedToken(userId: string) {
    const token = await tokenForUser(userId);
    if (!token || !(await refuses(token))) return token;
    const refused = (await store.getScmAccountForUser(userId, GITLAB_PROVIDER))?.credentials;
    if (refused && openGitLabCredentials(secrets, refused)?.accessToken === token)
      await store.dropScmCredentials({ userId, provider: GITLAB_PROVIDER, refused });
    // They may have connected again meanwhile.
    return tokenForUser(userId);
  }

  return {
    signIn: (gitlabToken) => signInWith({ accessToken: gitlabToken }, true),

    oauthConfig,

    signInWithCode: async (input) => signInWith(await exchange(input), false),

    async status(userId) {
      const token = await tokenForUser(userId);
      const account = token ? await store.getScmAccountForUser(userId, GITLAB_PROVIDER) : null;
      const oauth = oauthConfig();
      return {
        id: GITLAB_PROVIDER,
        configured: !!oauth,
        connected: !!account,
        site: url,
        ...(account && { account: account.login }),
        ...(oauth && { oauth }),
      };
    },

    async connect(userId, input) {
      const { credentials, account } = await connecting(input);
      const connected = await store.connectScmAccount({
        userId,
        provider: GITLAB_PROVIDER,
        subject: account.id,
        login: account.login,
        credentials: sealGitLabCredentials(secrets, credentials),
      });
      if (!connected)
        throw new HttpError(
          409,
          "gitlab_in_use",
          `${account.login} is already connected to another account here. Ask this Agent Factory's operator to sort it out.`,
        );
    },

    disconnect: (userId) => store.disconnectScmAccount(userId, GITLAB_PROVIDER),

    tokenForUser,

    confirmedToken,

    async directoryForUser(userId) {
      const token = await tokenForUser(userId);
      return token ? directoryFor(token) : null;
    },
  };
}
