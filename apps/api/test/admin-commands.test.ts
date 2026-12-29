import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { describe, expect, it, type TestContext } from "vitest";
import { runAdmin } from "../src/admin-commands";
import { hashToken } from "../src/auth";

async function setup({ onTestFinished }: TestContext) {
  const db = await createTestDatabase();
  const { pool, store } = db;
  onTestFinished(() => db.cleanup());
  const dir = await mkdtemp(join(tmpdir(), "af-admin-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const catalog = join(dir, "factory.yaml");
  async function admin(...args: string[]) {
    const out: string[] = [];
    const errors: string[] = [];
    const code = await runAdmin(args, {
      pool,
      store,
      env: { AF_CONFIG_PATH: catalog },
      print: (text) => out.push(text),
      printError: (text) => errors.push(String(text)),
    });
    return { code, out: out.join("\n"), errors: errors.join("\n") };
  }
  return { store, admin, catalog };
}

describe.skipIf(!hasTestDatabase)("admin", () => {
  it("adds a person, and changes only what is named later", async (context) => {
    const { store, admin } = await setup(context);
    const added = await admin("user", "add", "ada@example.com", "--admin", "--gitlab", "ada.l");
    expect(added).toMatchObject({ code: 0, errors: "" });
    expect(added.out).toMatch(/^Created user ada@example\.com/);
    expect((await admin("user", "add", "ada@example.com", "--name", "Ada")).out).toMatch(
      /^Updated user ada@example\.com/,
    );
    expect(await store.findUserByEmail("ada@example.com")).toMatchObject({
      displayName: "Ada",
      isAdmin: true,
      scmLogins: { gitlab: "ada.l" },
    });
  });

  it("prints a token alone, and revokes it", async (context) => {
    const { store, admin } = await setup(context);
    await admin("user", "add", "ada@example.com");
    const { code, out, errors } = await admin("token", "create", "ada@example.com");
    expect(code).toBe(0);
    // The output is piped to where the token is kept, so the words around it go elsewhere.
    expect(out).toMatch(/^af_\S+$/);
    expect(errors).toMatch(/cannot be shown again/);
    expect(await store.findUserByTokenHash(hashToken(out))).toMatchObject({
      email: "ada@example.com",
    });
    expect((await admin("token", "revoke", "ada@example.com")).out).toMatch(/^Revoked 1 token/);
    expect(await store.findUserByTokenHash(hashToken(out))).toBeNull();
  });

  it("loads the catalog file", async (context) => {
    const { admin, catalog } = await setup(context);
    expect(await admin("sync")).toMatchObject({
      code: 2,
      errors: expect.stringContaining("No catalog file found") as string,
    });
    await writeFile(catalog, "users: [{ email: ada@example.com, name: Ada }]\ntlas: []\n");
    expect(await admin("sync")).toMatchObject({
      code: 0,
      out: expect.stringContaining("0 TLAs, 0 repos, 1 users") as string,
    });
    await writeFile(catalog, "tlas: [{ key: invalid, name: Broken }]");
    expect(await admin("sync")).toMatchObject({ code: 1, out: "" });
  });

  it("explains itself, and what is wrong with a command", async (context) => {
    const { admin } = await setup(context);
    for (const args of [[], ["--help"]])
      expect(await admin(...args)).toMatchObject({
        code: 0,
        out: expect.stringMatching(/^Usage:/) as string,
      });
    expect(await admin("migrate")).toMatchObject({ code: 0, out: "Database is up to date." });
    for (const [args, problem] of [
      [["user", "add"], "An email address is required."],
      [["token", "create"], "An email address is required."],
      [["token", "revoke", "eve@example.com"], "No user with email eve@example.com."],
      [["token", "steal"], 'Unknown command "token steal".'],
    ] as const) {
      const { code, errors } = await admin(...args);
      expect(code).toBe(2);
      expect(errors).toContain(problem);
      expect(errors).toContain("Usage:");
    }
  });
});
