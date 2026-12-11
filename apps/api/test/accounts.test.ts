import type { AddressInfo } from "node:net";
import { ApiError, createAccountClient, createClient } from "@af/client";
import {
  AccountAuthError,
  type AccountProfile,
  type AccountProvider,
  type AccountRepo,
  type AccountTokens,
  type DevicePoll,
  type FactoryConfig,
} from "@af/core";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase, type TestDatabase } from "@af/db/testing";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAccounts, parseAllowList, workspaceRepos } from "../src/accounts";
import { buildApp } from "../src/app";
import { createTokenAuth } from "../src/auth";
import { createSecretBox } from "../src/secrets";

const catalog: FactoryConfig = {
  version: 1,
  defaults: { scmProvider: "github" },
  users: [
    { email: "ada@example.com", name: "Ada", admin: false, scm: {} },
    { email: "root@example.com", name: "Root", admin: true, scm: { github: "root-gh" } },
  ],
  tlas: [
    {
      key: "PAY",
      name: "Payments",
      description: "",
      submission: "members",
      members: ["ada@example.com"],
      repos: [
        { name: "ledger", slug: "acme/ledger", description: "", aliases: [], readOnly: false },
      ],
    },
  ],
};

const repo = (slug: string): AccountRepo => ({ slug, description: "", defaultBranch: "main" });

/** GitHub, as far as the API can tell: people, their tokens, and what each may use. */
class FakeProvider implements AccountProvider {
  readonly id = "github";
  readonly installUrl = "https://github.test/apps/factory/installations/new";
  /** device code -> what polling it answers next. */
  polls = new Map<string, DevicePoll[]>();
  profiles = new Map<string, AccountProfile>();
  repos = new Map<string, AccountRepo[]>();
  /** Access tokens the provider no longer accepts. */
  dead = new Set<string>();
  refreshes = 0;
  refreshWorks = true;
  listCalls = 0;

  /** A person about to approve a sign-in. Returns the device code to poll. */
  person(profile: AccountProfile, repos: AccountRepo[], tokens?: Partial<AccountTokens>): string {
    const accessToken = `tok-${profile.subject}`;
    this.profiles.set(accessToken, profile);
    this.repos.set(profile.subject, repos);
    const code = `dev-${profile.subject}-${this.polls.size}`;
    this.polls.set(code, [
      { status: "pending" },
      { status: "granted", tokens: { accessToken, ...tokens } },
    ]);
    return code;
  }

  async startDeviceLogin() {
    return {
      deviceCode: "dev-started",
      userCode: "ABCD-1234",
      verificationUri: "https://github.test/login/device",
      expiresIn: 900,
      interval: 5,
    };
  }
  async pollDeviceLogin(deviceCode: string): Promise<DevicePoll> {
    const queue = this.polls.get(deviceCode);
    if (!queue) return { status: "expired" };
    return queue.length > 1 ? queue.shift()! : queue[0]!;
  }
  async refresh(tokens: AccountTokens): Promise<AccountTokens> {
    this.refreshes += 1;
    if (!this.refreshWorks || !tokens.refreshToken) throw new AccountAuthError("refused");
    const profile = this.profiles.get(tokens.accessToken)!;
    const accessToken = `${tokens.accessToken}+`;
    this.profiles.set(accessToken, profile);
    return { accessToken, refreshToken: `${tokens.refreshToken}+` };
  }
  async getProfile(accessToken: string) {
    return this.profiles.get(accessToken)!;
  }
  async listRepos(accessToken: string) {
    this.listCalls += 1;
    const profile = this.profiles.get(accessToken);
    if (!profile || this.dead.has(accessToken)) throw new AccountAuthError("bad credentials");
    return this.repos.get(profile.subject) ?? [];
  }
}

async function failure(promise: Promise<unknown>): Promise<{ status: number; code: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return { status: error.status, code: error.code };
    throw error;
  }
  throw new Error("expected the request to fail");
}

describe("workspace repo names", () => {
  it("uses the short name, and the owner too when two repos share one", () => {
    expect(
      workspaceRepos([repo("ada/tools"), repo("ada/web"), repo("acme/Web")]).map((r) => r.name),
    ).toEqual(["tools", "ada-web", "acme-Web"]);
  });

  it("reads an allow list however it is typed", () => {
    expect([...parseAllowList(" Ada-L, @bob ,,")]).toEqual(["ada-l", "bob"]);
  });
});

describe("secret box", () => {
  it("opens what it sealed and nothing else", () => {
    const box = createSecretBox("a long enough secret");
    const sealed = box.seal("ghu_token");
    expect(sealed).not.toContain("ghu_token");
    expect(box.open(sealed)).toBe("ghu_token");
    expect(box.seal("ghu_token")).not.toBe(sealed);
    expect(createSecretBox("another secret entirely").open(sealed)).toBeNull();
    expect(box.open(`${sealed.slice(0, -2)}xx`)).toBeNull();
    expect(box.open("garbage")).toBeNull();
  });
});

describe.skipIf(!hasTestDatabase)("sign-in and connected repositories", () => {
  let db: TestDatabase;
  let app: FastifyInstance;
  let baseUrl: string;
  let github: FakeProvider;
  const anonymous = () => createAccountClient({ baseUrl });

  /** Signs a person in the way the CLI does. */
  async function signIn(
    profile: AccountProfile,
    repos: AccountRepo[],
    tokens?: Partial<AccountTokens>,
  ) {
    const code = github.person(profile, repos, tokens);
    expect(await anonymous().pollLogin(code)).toEqual({ status: "pending" });
    const granted = await anonymous().pollLogin(code);
    if (granted.status !== "granted") throw new Error("expected the sign-in to be granted");
    return {
      granted,
      tasks: createClient({ baseUrl, token: granted.token }),
      account: createAccountClient({ baseUrl, token: granted.token }),
    };
  }

  beforeAll(async () => {
    db = await createTestDatabase();
    await syncCatalog(db.pool, catalog, { scmProvider: "github" });
    github = new FakeProvider();
    app = await buildApp({
      store: db.store,
      auth: createTokenAuth(db.store),
      accounts: createAccounts({
        store: db.store,
        providers: [github],
        secrets: createSecretBox("test secret key, long enough"),
        signup: { mode: "allowlist", allow: parseAllowList("grace,linus,mallory,nomail") },
        staleMs: 0,
      }),
      maxActiveTasks: 2,
    });
    await app.listen({ host: "127.0.0.1", port: 0 });
    baseUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await app.close();
    await db.cleanup();
  });

  it("starts a sign-in without a token", async () => {
    expect(await anonymous().startLogin()).toEqual({
      provider: "github",
      deviceCode: "dev-started",
      userCode: "ABCD-1234",
      verificationUri: "https://github.test/login/device",
      expiresIn: 900,
      interval: 5,
    });
  });

  it("signs a new person in, with a workspace of the repositories they connected", async () => {
    const { granted, tasks, account } = await signIn(
      { subject: "1", login: "Grace", name: "Grace Hopper", email: "grace@example.com" },
      [repo("Grace/compiler"), repo("navy/cobol")],
    );
    expect(granted.user).toMatchObject({ email: "grace@example.com", displayName: "Grace Hopper" });
    expect(granted.connection).toMatchObject({
      provider: "github",
      login: "Grace",
      repos: 2,
      installUrl: github.installUrl,
    });
    expect((await tasks.me()).user).toMatchObject({ email: "grace@example.com", isAdmin: false });

    const { tlas } = await tasks.catalog();
    expect(tlas.map((tla) => tla.key)).toEqual(["grace"]);
    expect(tlas[0]!.repos.map((r) => [r.name, r.slug])).toEqual([
      ["cobol", "navy/cobol"],
      ["compiler", "Grace/compiler"],
    ]);
    expect((await account.connections()).connections).toHaveLength(1);

    // The provider's token is in the database only in sealed form.
    const { rows } = await db.pool.query<{ credentials: string }>(
      "SELECT credentials FROM scm_accounts WHERE login = 'Grace'",
    );
    expect(rows[0]!.credentials).toMatch(/^v1\./);
    expect(rows[0]!.credentials).not.toContain("tok-1");
  });

  it("follows what the person can reach at the provider", async () => {
    const { tasks, account } = await signIn(
      { subject: "1", login: "Grace", name: "Grace Hopper", email: "grace@example.com" },
      [repo("Grace/compiler"), repo("navy/cobol")],
    );
    github.repos.set("1", [repo("Grace/compiler"), repo("Grace/notes")]);
    expect(await account.syncConnection("github")).toMatchObject({ repos: 2 });
    expect((await tasks.catalog()).tlas[0]!.repos.map((r) => r.slug)).toEqual([
      "Grace/compiler",
      "Grace/notes",
    ]);

    // Without an explicit sync, the next look at the catalog picks a change up.
    github.repos.set("1", [repo("Grace/compiler")]);
    expect((await tasks.catalog()).tlas[0]!.repos.map((r) => r.slug)).toEqual(["Grace/compiler"]);
  });

  it("keeps one user across sign-ins, by the provider's id and not the login", async () => {
    const first = await signIn(
      { subject: "1", login: "Grace", name: "Grace Hopper", email: "grace@example.com" },
      [repo("Grace/compiler")],
    );
    const renamed = await signIn(
      { subject: "1", login: "amazing-grace", name: "Grace Hopper", email: "other@example.com" },
      [repo("amazing-grace/compiler")],
    );
    expect(renamed.granted.user.id).toBe(first.granted.user.id);
    expect(renamed.granted.token).not.toBe(first.granted.token);
    expect((await renamed.tasks.catalog()).tlas.map((tla) => tla.key)).toEqual(["amazing-grace"]);
  });

  it("shows nobody another person's workspace, admins included", async () => {
    const linus = await signIn(
      { subject: "2", login: "linus", name: "Linus", email: "linus@example.com" },
      [repo("linus/kernel")],
    );
    expect((await linus.tasks.catalog()).tlas.map((tla) => tla.key)).toEqual(["linus"]);

    // root is in the catalog file with this GitHub login: same user, admin as before.
    const root = await signIn({ subject: "9", login: "Root-GH", name: "R", email: null }, []);
    expect(root.granted.user.email).toBe("root@example.com");
    expect((await root.tasks.me()).user.isAdmin).toBe(true);
    // Every catalog TLA, and a workspace of their own; never linus's.
    expect((await root.tasks.catalog()).tlas.map((tla) => tla.key)).toEqual(["PAY", "root-gh"]);
  });

  it("links a catalog user by verified address, and keeps their TLAs", async () => {
    const ada = await signIn(
      { subject: "3", login: "ada-l", name: "Ada L", email: "Ada@Example.com" },
      [repo("ada-l/engine")],
    );
    expect(ada.granted.user).toMatchObject({ email: "ada@example.com", displayName: "Ada" });
    expect((await ada.tasks.catalog()).tlas.map((tla) => tla.key)).toEqual(["PAY", "ada-l"]);

    // The catalog file is re-read at every start; it must leave workspaces alone.
    await syncCatalog(db.pool, catalog, { scmProvider: "github" });
    expect((await ada.tasks.catalog()).tlas.map((tla) => tla.key)).toEqual(["PAY", "ada-l"]);
  });

  it("turns away people who are not on the list, and creates nothing for them", async () => {
    const code = github.person(
      { subject: "66", login: "stranger", name: "S", email: "s@example.com" },
      [repo("stranger/x")],
    );
    await anonymous().pollLogin(code);
    expect(await failure(anonymous().pollLogin(code))).toEqual({
      status: 403,
      code: "signup_not_allowed",
    });
    expect(await db.store.findUserByEmail("s@example.com")).toBeNull();
    expect(await db.store.findScmAccount("github", "66")).toBeNull();
  });

  it("gives a person without a shared address one of their own", async () => {
    const { granted } = await signIn({ subject: "7", login: "nomail", name: "N", email: null }, []);
    expect(granted.user.email).toBe("7+nomail@users.noreply.github.com");
    expect(granted.connection.repos).toBe(0);
  });

  it("reports declined and expired sign-ins", async () => {
    github.polls.set("dev-no", [{ status: "denied" }]);
    expect(await failure(anonymous().pollLogin("dev-no"))).toEqual({ status: 403, code: "denied" });
    expect(await failure(anonymous().pollLogin("dev-unknown"))).toEqual({
      status: 410,
      code: "expired",
    });
    github.polls.set("dev-slow", [{ status: "slow_down", interval: 10 }]);
    expect(await anonymous().pollLogin("dev-slow")).toEqual({ status: "pending", interval: 10 });
  });

  it("renews an expiring provider token, and empties the workspace when it cannot", async () => {
    const mallory = await signIn(
      { subject: "4", login: "mallory", name: "Mallory", email: "m@example.com" },
      [repo("acme/secrets")],
      { refreshToken: "r", expiresAt: new Date(Date.now() - 1000).toISOString() },
    );
    // Already expired when stored: the first sync renewed it.
    expect(github.refreshes).toBe(1);
    expect(mallory.granted.connection.repos).toBe(1);

    // GitHub rejects the token (authorization revoked) and will not renew it.
    github.dead.add("tok-4+");
    github.refreshWorks = false;
    expect(await failure(mallory.account.syncConnection("github"))).toEqual({
      status: 409,
      code: "reauth_required",
    });
    expect((await mallory.tasks.catalog()).tlas.flatMap((tla) => tla.repos)).toEqual([]);
    expect((await db.store.findScmAccount("github", "4"))!.credentials).toBeNull();
    // Their Agent Factory login still works; signing in again restores the rest.
    expect((await mallory.tasks.me()).user.email).toBe("m@example.com");
    github.refreshWorks = true;
    const again = await signIn(
      { subject: "4", login: "mallory", name: "Mallory", email: "m@example.com" },
      [repo("mallory/own")],
    );
    expect((await again.tasks.catalog()).tlas[0]!.repos.map((r) => r.slug)).toEqual([
      "mallory/own",
    ]);
  });

  it("limits how many tasks one person has in progress", async () => {
    const { tasks } = await signIn(
      { subject: "2", login: "linus", name: "Linus", email: "linus@example.com" },
      [repo("linus/kernel")],
    );
    const first = await tasks.createTask({ prompt: "one" });
    await tasks.createTask({ prompt: "two" });
    expect(await failure(tasks.createTask({ prompt: "three" }))).toEqual({
      status: 429,
      code: "too_many_tasks",
    });
    await tasks.cancel(first.id);
    await tasks.createTask({ prompt: "three" });
  });

  it("logs out by revoking only the token used", async () => {
    const profile = { subject: "2", login: "linus", name: "Linus", email: "linus@example.com" };
    const laptop = await signIn(profile, [repo("linus/kernel")]);
    const desktop = await signIn(profile, [repo("linus/kernel")]);
    await laptop.account.logout();
    expect(await failure(laptop.tasks.me())).toMatchObject({ status: 401 });
    expect((await desktop.tasks.me()).user.email).toBe("linus@example.com");
  });

  it("says so when the server has no sign-in configured", async () => {
    const plain = await buildApp({ store: db.store, auth: createTokenAuth(db.store) });
    await plain.listen({ host: "127.0.0.1", port: 0 });
    const url = `http://127.0.0.1:${(plain.server.address() as AddressInfo).port}`;
    try {
      expect(await failure(createAccountClient({ baseUrl: url }).startLogin())).toEqual({
        status: 404,
        code: "signin_disabled",
      });
    } finally {
      await plain.close();
    }
  });
});
