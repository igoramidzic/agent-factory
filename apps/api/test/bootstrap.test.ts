import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { expect, it } from "vitest";
import { syncCatalogFile } from "../src/bootstrap";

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
