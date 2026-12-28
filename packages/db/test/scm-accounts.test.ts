import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, hasTestDatabase, type TestDatabase } from "../src/testing";
import { seedUser } from "./helpers";

describe.skipIf(!hasTestDatabase)("a GitLab account that someone connects", () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase();
  });
  afterAll(() => db.cleanup());

  const provider = "gitlab";
  const account = (userId: string, subject: string, credentials = "sealed-" + subject) => ({
    userId,
    provider,
    subject,
    login: "login-" + subject,
    credentials,
  });

  it("takes the place of the one they had, and is gone once they disconnect it", async () => {
    const { store } = db;
    const [ada, sam] = [await seedUser(db, "ada@example.test"), await seedUser(db, "sam@a.test")];
    expect(await store.connectScmAccount(account(ada.id, "1"))).toBe(true);
    expect(await store.connectScmAccount(account(ada.id, "1", "newer"))).toBe(true);
    expect(await store.getScmAccountForUser(ada.id, provider)).toMatchObject({
      subject: "1",
      credentials: "newer",
    });
    expect(await store.connectScmAccount(account(ada.id, "2"))).toBe(true);
    expect(await store.getScmAccountForUser(ada.id, provider)).toMatchObject({ subject: "2" });
    expect(await store.findScmAccount(provider, "1")).toBeNull();

    // Someone else's stays theirs, and what the other person had stays too.
    expect(await store.connectScmAccount(account(sam.id, "3"))).toBe(true);
    expect(await store.connectScmAccount(account(sam.id, "2"))).toBe(false);
    expect(await store.getScmAccountForUser(sam.id, provider)).toMatchObject({ subject: "3" });
    expect(await store.getScmAccountForUser(ada.id, provider)).toMatchObject({ subject: "2" });

    await store.disconnectScmAccount(ada.id, provider);
    expect(await store.getScmAccountForUser(ada.id, provider)).toBeNull();
    expect(await store.getScmAccountForUser(sam.id, provider)).not.toBeNull();
    expect(await store.connectScmAccount(account(sam.id, "2"))).toBe(true);
  });

  it("holds one account when two connections arrive at once", async () => {
    const { store, pool } = db;
    const { id } = await seedUser(db, "both@example.test");
    await Promise.all(["7", "8"].map((subject) => store.connectScmAccount(account(id, subject))));
    const { rowCount } = await pool.query("SELECT 1 FROM scm_accounts WHERE user_id=$1", [id]);
    expect(rowCount).toBe(1);
  });

  it("renews only the credentials that were read", async () => {
    const { store } = db;
    const { id: userId } = await seedUser(db, "renews@example.test");
    const renew = (previous: string, credentials: string) =>
      store.renewScmCredentials({ userId, provider, previous, credentials });
    expect(await renew("old", "new")).toBe(false);
    await store.connectScmAccount(account(userId, "9", "old"));
    expect(await renew("old", "new")).toBe(true);
    expect(await renew("old", "late")).toBe(false);
    expect((await store.getScmAccountForUser(userId, provider))?.credentials).toBe("new");
  });
});
