/**
 * Self-service accounts: signing in from a terminal with a source-control
 * account, and keeping each person's workspace equal to the repositories they
 * have given the factory.
 *
 * The provider is the authority on both. Who someone is comes from the provider's
 * immutable account id; what they may use is re-read from the provider with their
 * own token, so access they lose there is lost here at the next sync.
 */

import {
  AccountAuthError,
  type AccountProvider,
  type AccountRepo,
  type AccountStore,
  type AccountTokens,
  type ConnectionDto,
  type DeviceLoginResponse,
  type DevicePollResponse,
  type DirectoryStore,
  type ScmAccount,
  type User,
  type WorkspaceRepo,
} from "@af/core";
import { generateToken, hashToken } from "./auth";
import { HttpError } from "./errors";
import type { SecretBox } from "./secrets";

export interface AccountsOptions {
  store: AccountStore & DirectoryStore;
  /** The first one is what `af login` signs in with. */
  providers: AccountProvider[];
  secrets: SecretBox;
  signup: {
    mode: "allowlist" | "open";
    /** Provider logins that may sign up, lower case. */
    allow: ReadonlySet<string>;
  };
  /** A workspace older than this is re-read before it is used. Default 10 minutes. */
  staleMs?: number;
  log?: (message: string, detail: Record<string, unknown>) => void;
}

export interface Accounts {
  startLogin(): Promise<DeviceLoginResponse>;
  pollLogin(deviceCode: string): Promise<DevicePollResponse>;
  connections(userId: string): Promise<ConnectionDto[]>;
  sync(userId: string, providerId: string): Promise<ConnectionDto>;
  /** Re-reads the person's workspaces if they are stale. Never throws. */
  syncIfStale(userId: string): Promise<void>;
}

const REFRESH_MARGIN_MS = 60_000;

/** `owner/name` -> `name`, or `owner-name` when two connected repos share a name. */
export function workspaceRepos(repos: AccountRepo[]): WorkspaceRepo[] {
  const shortName = (slug: string) => slug.slice(slug.lastIndexOf("/") + 1);
  const counts = new Map<string, number>();
  for (const repo of repos) {
    const name = shortName(repo.slug).toLowerCase();
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return repos.map((repo) => {
    const name = shortName(repo.slug);
    return {
      name: (counts.get(name.toLowerCase()) ?? 0) > 1 ? repo.slug.replace("/", "-") : name,
      slug: repo.slug,
      description: repo.description,
      defaultBranch: repo.defaultBranch,
    };
  });
}

export function parseAllowList(raw: string): Set<string> {
  return new Set(
    raw
      .split(",")
      .map((entry) => entry.trim().replace(/^@/, "").toLowerCase())
      .filter(Boolean),
  );
}

export function createAccounts(options: AccountsOptions): Accounts {
  const { store, secrets } = options;
  const staleMs = options.staleMs ?? 10 * 60_000;
  const primary = options.providers[0];
  if (!primary) throw new Error("createAccounts needs at least one account provider.");
  const providers = new Map(options.providers.map((provider) => [provider.id, provider]));
  // One sync per person at a time: refresh tokens are single-use.
  const running = new Map<string, Promise<ConnectionDto>>();

  const reauth = (provider: AccountProvider) =>
    new HttpError(
      409,
      "reauth_required",
      `Your ${provider.id} sign-in is no longer valid. Run \`af login\` to sign in again.`,
    );

  async function toConnection(
    provider: AccountProvider,
    account: ScmAccount,
  ): Promise<ConnectionDto> {
    const fresh = (await store.getScmAccountForUser(account.userId, provider.id)) ?? account;
    return {
      provider: provider.id,
      login: fresh.login,
      installUrl: provider.installUrl,
      repos: await store.countWorkspaceRepos(account.userId),
      syncedAt: fresh.reposSyncedAt?.toISOString() ?? null,
    };
  }

  const save = (account: ScmAccount, tokens: AccountTokens | null) =>
    store.saveScmAccount({
      userId: account.userId,
      provider: account.provider,
      subject: account.subject,
      login: account.login,
      credentials: tokens ? secrets.seal(JSON.stringify(tokens)) : null,
    });

  async function writeWorkspace(account: ScmAccount, repos: AccountRepo[]): Promise<void> {
    await store.syncWorkspace({
      userId: account.userId,
      provider: account.provider,
      key: account.login.toLowerCase(),
      name: `${account.login}'s repositories`,
      repos: workspaceRepos(repos),
    });
  }

  async function syncAccount(
    provider: AccountProvider,
    account: ScmAccount,
  ): Promise<ConnectionDto> {
    const opened = account.credentials ? secrets.open(account.credentials) : null;
    if (!opened) throw reauth(provider);
    let tokens = JSON.parse(opened) as AccountTokens;

    // The credential stopped working: the person has to sign in again, and until
    // then nothing says they still have access to anything.
    const lapse = async (): Promise<never> => {
      await save(account, null);
      await writeWorkspace(account, []);
      throw reauth(provider);
    };
    const renew = async (): Promise<void> => {
      try {
        tokens = await provider.refresh(tokens);
      } catch (error) {
        if (error instanceof AccountAuthError) return lapse();
        throw error;
      }
      await save(account, tokens);
    };

    let renewed = false;
    if (tokens.expiresAt && Date.parse(tokens.expiresAt) - REFRESH_MARGIN_MS < Date.now()) {
      await renew();
      renewed = true;
    }
    let repos: AccountRepo[];
    try {
      repos = await provider.listRepos(tokens.accessToken);
    } catch (error) {
      if (!(error instanceof AccountAuthError)) throw error;
      if (renewed) return lapse();
      await renew();
      try {
        repos = await provider.listRepos(tokens.accessToken);
      } catch (again) {
        if (again instanceof AccountAuthError) return lapse();
        throw again;
      }
    }
    await writeWorkspace(account, repos);
    return toConnection(provider, account);
  }

  function sync(userId: string, providerId: string): Promise<ConnectionDto> {
    const key = `${providerId}:${userId}`;
    const current = running.get(key);
    if (current) return current;
    const started = (async () => {
      const provider = providers.get(providerId);
      const account = provider ? await store.getScmAccountForUser(userId, providerId) : null;
      if (!provider || !account) {
        throw new HttpError(
          404,
          "not_connected",
          `No ${providerId} account is connected. Run \`af login\` to sign in with one.`,
        );
      }
      return syncAccount(provider, account);
    })().finally(() => running.delete(key));
    running.set(key, started);
    return started;
  }

  /** The factory user this provider account belongs to, creating one if allowed. */
  async function userFor(
    provider: AccountProvider,
    profile: { subject: string; login: string; name: string; email: string | null },
  ): Promise<User> {
    const linked = await store.findScmAccount(provider.id, profile.subject);
    if (linked) {
      const user = await store.getUser(linked.userId);
      if (user) return user;
    }
    // Someone the operator already listed: by an address the provider verified,
    // or by the login the catalog gives them.
    const existing =
      (profile.email ? await store.findUserByEmail(profile.email) : null) ??
      (await store.findUserByScmLogin(provider.id, profile.login));
    if (existing) {
      return store.upsertUser({
        email: existing.email,
        displayName: existing.displayName,
        isAdmin: existing.isAdmin,
        scmLogins: { ...existing.scmLogins, [provider.id]: profile.login },
      });
    }
    const allowed =
      options.signup.mode === "open" || options.signup.allow.has(profile.login.toLowerCase());
    if (!allowed) {
      throw new HttpError(
        403,
        "signup_not_allowed",
        `${profile.login} is not on the list of people who can use this Agent Factory. Ask its operator to add you.`,
      );
    }
    return store.upsertUser({
      // Without a shared address, one that is unique and says where it came from.
      email:
        profile.email ?? `${profile.subject}+${profile.login}@users.noreply.${provider.id}.com`,
      displayName: profile.name,
      isAdmin: false,
      scmLogins: { [provider.id]: profile.login },
    });
  }

  return {
    async startLogin() {
      return { provider: primary.id, ...(await primary.startDeviceLogin()) };
    },

    async pollLogin(deviceCode) {
      const poll = await primary.pollDeviceLogin(deviceCode);
      switch (poll.status) {
        case "pending":
          return { status: "pending" };
        case "slow_down":
          return { status: "pending", interval: poll.interval };
        case "denied":
          throw new HttpError(403, "denied", "The sign-in was declined.");
        case "expired":
          throw new HttpError(410, "expired", "The sign-in code expired. Run `af login` again.");
        case "granted":
          break;
      }
      const profile = await primary.getProfile(poll.tokens.accessToken);
      const user = await userFor(primary, profile);
      const account = await store.saveScmAccount({
        userId: user.id,
        provider: primary.id,
        subject: profile.subject,
        login: profile.login,
        credentials: secrets.seal(JSON.stringify(poll.tokens)),
      });
      let connection: ConnectionDto;
      try {
        connection = await sync(user.id, primary.id);
      } catch (error) {
        // Signing in must not fail because the repository list could not be read.
        options.log?.("workspace sync failed after sign-in", { error: String(error) });
        connection = await toConnection(primary, account);
      }
      const token = generateToken();
      await store.createApiToken({
        userId: user.id,
        name: `${primary.id} sign-in`,
        tokenHash: hashToken(token),
      });
      return {
        status: "granted",
        token,
        user: { id: user.id, email: user.email, displayName: user.displayName },
        connection,
      };
    },

    async connections(userId) {
      const result: ConnectionDto[] = [];
      for (const provider of providers.values()) {
        const account = await store.getScmAccountForUser(userId, provider.id);
        if (account) result.push(await toConnection(provider, account));
      }
      return result;
    },

    sync,

    async syncIfStale(userId) {
      for (const provider of providers.values()) {
        try {
          const account = await store.getScmAccountForUser(userId, provider.id);
          if (!account?.credentials) continue;
          const age = account.reposSyncedAt
            ? Date.now() - account.reposSyncedAt.getTime()
            : Infinity;
          if (age > staleMs) await sync(userId, provider.id);
        } catch (error) {
          options.log?.("workspace sync failed", { userId, error: String(error) });
        }
      }
    },
  };
}
