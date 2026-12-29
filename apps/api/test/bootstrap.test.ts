import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { describe, expect, it } from "vitest";
import { generateToken, hashToken } from "../src/auth";
import { checkLocalSignIn, registerBootstrapToken, syncCatalogFile } from "../src/bootstrap";

it.skipIf(!hasTestDatabase)(
  "keeps the last valid catalog when a reload fails or the file disappears",
  async ({ onTestFinished }) => {
    const db = await createTestDatabase();
    onTestFinished(() => db.cleanup());
    const dir = await mkdtemp(join(tmpdir(), "af-catalog-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, "factory.yaml");
    const reload = () => syncCatalogFile(db.pool, { AF_CONFIG_PATH: path });

    await writeFile(
      path,
      `defaults: { scmProvider: git }
users:
  - { email: ada@example.com, name: Ada }
  - { email: eve@example.com, name: Eve }
tlas:
  - key: PAY
    name: Payments
    members: [ada@example.com]
    repos: [{ name: ledger, slug: pay/ledger }]
`,
    );
    expect(await reload()).toMatchObject({ users: 2, tlas: 1, repos: 1, path });
    const catalogOf = async (email: string) => {
      const user = await db.store.findUserByEmail(email);
      return db.store.listCatalogForUser(user!.id);
    };
    const original = await catalogOf("ada@example.com");
    expect(original).toMatchObject([
      { key: "PAY", repos: [{ scmProvider: "git", name: "ledger" }] },
    ]);

    await writeFile(path, "tlas: [{ key: invalid, name: Broken }]");
    await expect(reload()).rejects.toThrow(/TLA key/);
    await rm(path);
    expect(await reload()).toBeNull();
    expect(await catalogOf("ada@example.com")).toEqual(original);
    expect(await catalogOf("eve@example.com")).toEqual([]);
  },
);

describe("local sign-in", () => {
  const env = {
    AF_AUTH_PROVIDER: "local",
    AF_API_HOST: "127.0.0.1",
    AF_GITLAB_SIGNIN: false,
    AF_OIDC_ISSUER: undefined,
  } as const;

  it("starts on this machine only", () => {
    for (const AF_API_HOST of ["127.0.0.1", "::1", "localhost"])
      expect(() => checkLocalSignIn({ ...env, AF_API_HOST })).not.toThrow();
    for (const AF_API_HOST of ["0.0.0.0", "::", "192.168.1.20", "factory.example.com"])
      expect(() => checkLocalSignIn({ ...env, AF_API_HOST })).toThrow(/this machine only/);
  });

  it("refuses to stand beside another way to sign in", () => {
    expect(() => checkLocalSignIn({ ...env, AF_GITLAB_SIGNIN: true })).toThrow(/AF_GITLAB_SIGNIN/);
    expect(() => checkLocalSignIn({ ...env, AF_OIDC_ISSUER: "https://id.example.com" })).toThrow(
      /AF_OIDC_ISSUER/,
    );
  });

  it("asks nothing of a deployment with tokens", () => {
    expect(() =>
      checkLocalSignIn({
        AF_AUTH_PROVIDER: "token",
        AF_API_HOST: "0.0.0.0",
        AF_GITLAB_SIGNIN: true,
        AF_OIDC_ISSUER: "https://id.example.com",
      }),
    ).not.toThrow();
  });
});

describe.skipIf(!hasTestDatabase)("the bootstrap token", () => {
  it("makes its person an admin, once", async ({ onTestFinished }) => {
    const db = await createTestDatabase();
    const { store } = db;
    onTestFinished(() => db.cleanup());
    const token = generateToken();
    expect(await registerBootstrapToken(store, ` ada@example.com : ${token} `)).toBe(
      "ada@example.com",
    );
    expect(await store.findUserByTokenHash(hashToken(token))).toMatchObject({
      email: "ada@example.com",
      displayName: "ada",
      isAdmin: true,
    });
    expect(await registerBootstrapToken(store, `ada@example.com:${token}`)).toBeUndefined();
  });

  it("gives a person of the catalog no more rights than they had", async ({ onTestFinished }) => {
    const db = await createTestDatabase();
    const { store } = db;
    onTestFinished(() => db.cleanup());
    await store.upsertUser({
      email: "eve@example.com",
      displayName: "Eve",
      isAdmin: false,
      scmLogins: {},
    });
    const token = generateToken();
    await registerBootstrapToken(store, `eve@example.com:${token}`);
    expect(await store.findUserByTokenHash(hashToken(token))).toMatchObject({
      displayName: "Eve",
      isAdmin: false,
    });
  });

  it.each([
    ["no email", generateToken()],
    ["an empty email", `:${generateToken()}`],
    ["a name for an email", `ada:${generateToken()}`],
    ["a token of another kind", "ada@example.com:glpat-0123456789012345678901"],
    ["a short token", "ada@example.com:af_short"],
  ])("refuses a setting with %s", async (_, setting) => {
    const db = await createTestDatabase();
    const { store } = db;
    try {
      await expect(registerBootstrapToken(store, setting)).rejects.toThrow(/AF_BOOTSTRAP_TOKEN/);
      expect(await store.findUserByEmail("ada@example.com")).toBeNull();
    } finally {
      await db.cleanup();
    }
  });
});
