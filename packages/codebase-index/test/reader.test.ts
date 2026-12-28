import { randomBytes } from "node:crypto";
import { createPool } from "@af/db/connection";
import { createEmptyDatabase, hasTestDatabase } from "@af/db/testing";
import { describe, expect, it, onTestFinished } from "vitest";
import { IndexReader, type RepositoryContent } from "../src";
import { content, fill, indexDatabase, listed } from "../src/testing";

/** Four repositories of one company, and a fifth that not everybody may read. */
const company: Record<string, RepositoryContent> = {
  "pay/limits": content(
    {
      "src/main/LimitService.java": {
        names: ["LimitService", "checkLimit"],
        text: "daily ceiling of an account",
      },
      "src/main/LimitController.java": { names: ["LimitController"], text: "LimitService" },
      "src/test/LimitServiceTest.java": { names: ["LimitServiceTest"], weight: 0.5 },
    },
    {
      provides: [
        "endpoint /limits/v1/check POST @src/main/LimitController.java:12",
        "package com.acme:limits-client 2.0 @client/pom.xml:4",
        "topic limits.checked @src/main/LimitService.java:30",
        "table limits @db/V1.sql:1",
        // Only from what it is called.
        "service limits",
      ],
      uses: ["package com.acme:common 1.2 @pom.xml:9", "service ledger ledger:8080 @app.yml:3"],
    },
    { readme: "Checks payments.", languages: ["Java"], frameworks: ["Spring Boot 3.5"] },
  ),
  "pay/transfers": content(
    { "src/Transfers.ts": { names: ["Transfers", "send"], text: "call LimitService before" } },
    {
      provides: ["endpoint /transfers/v1/send POST @src/Transfers.ts:5"],
      uses: [
        // Through a gateway, and without its version.
        "endpoint /gateway/limits/v1/check POST @src/Transfers.ts:20",
        "service limits limits-prod.example.com @src/Transfers.ts:19",
        "table limits @src/Transfers.ts:40",
      ],
    },
    { languages: ["TypeScript"] },
  ),
  "lib/common": content(
    { "src/Money.java": { names: ["Money"], text: "amount and currency" } },
    { provides: ["package com.acme:common 1.3 @pom.xml:4"] },
  ),
  "web/shop": content(
    { "src/Checkout.java": { names: ["Checkout"], text: "asks for the ceiling" } },
    { uses: ["package com.acme:limits-client 1.9 @pom.xml:20", "table limits @a.sql:1"] },
  ),
  "secret/audit": content(
    { "src/Audit.java": { names: ["LimitService", "Zebra"], text: "zebra ceiling" } },
    {
      provides: ["package com.acme:audit @pom.xml:1", "endpoint /limits/v1/check @A.java:1"],
      uses: [
        "package com.acme:common 0.9-hidden @pom.xml:2",
        "endpoint /limits/v1/check @src/Audit.java:7",
        "topic limits.checked @src/Audit.java:9",
      ],
    },
  ),
};

async function companyIndex(repositories = company) {
  const database = await indexDatabase();
  await fill(database.store, repositories, {
    "pay/limits": { description: "Limits of accounts", topics: ["payments"] },
  });
  const all = await database.reader.repositories();
  const id = (slug: string) => all.find((entry) => entry.slug === slug)!.id;
  const slugOf = (of: string) => all.find((entry) => entry.id === of)!.slug;
  /** What everybody may read. */
  const ids = all.filter(({ slug }) => !slug.startsWith("secret/")).map((entry) => entry.id);
  return { ...database, all, id, slugOf, ids };
}

describe.skipIf(!hasTestDatabase)("the index", { timeout: 20_000 }, () => {
  it("is there once a repository was read", async () => {
    const { store, reader } = await indexDatabase();
    expect(await reader.ready()).toBe(false);
    await store.saveListed([listed("pay/limits")]);
    expect(await reader.ready()).toBe(false);
    expect(await reader.repositories()).toEqual([]);
    await fill(store, { "pay/limits": content({}) });
    expect(await reader.ready()).toBe(true);
    expect(await reader.repositories()).toMatchObject([
      { provider: "gitlab", hostId: "pay/limits", slug: "pay/limits" },
    ]);
  });

  it("is not there before the job has made its tables", async () => {
    const { databaseUrl, drop } = await createEmptyDatabase();
    const pool = createPool(databaseUrl, { schema: "codebase_index" });
    const stranger = `af_stranger_${randomBytes(6).toString("hex")}`;
    await pool.query(`CREATE ROLE ${stranger} LOGIN PASSWORD 'test'`);
    const url = new URL(databaseUrl);
    [url.username, url.password] = [stranger, "test"];
    const strangers = createPool(url.toString(), { schema: "codebase_index" });
    onTestFinished(async () => {
      await strangers.end();
      await pool.query(`DROP ROLE ${stranger}`);
      await pool.end();
      await drop();
    });
    expect(await new IndexReader(pool).ready()).toBe(false);
    // Somebody can make the schema first, for a job that may not.
    await pool.query("CREATE SCHEMA codebase_index");
    expect(await new IndexReader(pool).ready()).toBe(false);
    // To an account that may not use the schema its tables look missing for good.
    await expect(new IndexReader(strangers).ready()).rejects.toThrow("USAGE on the schema");
  });

  it("has all words of a repository with more of them than PostgreSQL takes in one piece", async () => {
    const word = (file: number, nth: number) =>
      [file, nth].map((n) => [...String(n)].map((digit) => "abcdefghij"[Number(digit)]).join("x"));
    const file = (n: number) => ({
      text: Array.from({ length: 1000 }, (_, nth) => `ledger${word(n, nth).join("y")}`).join(" "),
    });
    const files = Object.fromEntries(
      Array.from({ length: 130 }, (_, n) => [`src/File${n}.java`, file(n)]),
    );
    const { reader, ids } = await companyIndex({ ...company, "pay/monolith": content(files) });
    const last = files["src/File129.java"]!.text.split(" ").at(-1)!;
    const { hits, unknown } = await reader.search(`${last} nowhere`, ids);
    expect(hits[0]!.files.map(({ path }) => path)).toEqual(["src/File129.java"]);
    expect(unknown).toEqual(["nowhere"]);
  });

  it("says nothing about what somebody may not read, in no answer and no number", async () => {
    const { reader, pool, ids, id } = await companyIndex();
    const hidden = id("secret/audit");
    const ask = async () => {
      const answers = [];
      for (const question of ["zebra", "limit service", "audit", "ceiling"])
        answers.push(await reader.search(question, ids));
      for (const slug of ["pay/limits", "lib/common"]) {
        answers.push(await reader.describe(id(slug), ids));
        answers.push(await reader.dependents(id(slug), ids));
        for (const kind of ["package", "endpoint"] as const)
          answers.push(await reader.names(id(slug), kind, ids));
      }
      for (const name of ["com.acme:common", "/limits/v1/check", "LimitService", "Zebra", "Zebr"])
        answers.push(await reader.references(name, undefined, ids));
      answers.push(await reader.describe(hidden, ids), await reader.dependents(hidden, ids));
      answers.push(await reader.names(hidden, "package", ids));
      return answers;
    };
    const before = await ask();
    expect(JSON.stringify(before)).not.toMatch(/audit\.java|hidden/i);
    await pool.query("DELETE FROM repositories WHERE id=$1", [hidden]);
    expect(await ask()).toEqual(before);
    // It is there for those who may.
    expect(before[0]).toMatchObject({ hits: [], more: 0, unknown: ["zebra"] });
  });
});

describe.skipIf(!hasTestDatabase)("a search", () => {
  it("puts what declares a name before what only mentions it", async () => {
    const { reader, ids, slugOf } = await companyIndex();
    const { hits, unknown } = await reader.search("limit service", ids);
    expect(hits.map(({ repository }) => slugOf(repository)).slice(0, 2)).toEqual([
      "pay/limits",
      "pay/transfers",
    ]);
    expect(hits[0]).toMatchObject({ about: "Limits of accounts", languages: ["Java"] });
    expect(hits[0]!.files[0]).toEqual({
      path: "src/main/LimitService.java",
      names: [
        { name: "LimitService", line: 10 },
        { name: "checkLimit", line: 20 },
      ],
    });
    expect(unknown).toEqual([]);
  });

  it("finds words in any form, in names, texts, descriptions and topics", async () => {
    const { reader, ids, slugOf } = await companyIndex();
    const first = async (question: string) => {
      const [hit] = (await reader.search(question, ids)).hits;
      return hit && slugOf(hit.repository);
    };
    expect(await first("ceilings for accounts")).toBe("pay/limits");
    expect(await first("currencies")).toBe("lib/common");
    expect(await first("checkout")).toBe("web/shop");
    expect(await first("payments")).toBe("pay/limits");
    expect(await first("LimitController")).toBe("pay/limits");
  });

  it("goes on with the words that there are, and says which there are not", async () => {
    const { reader, ids, slugOf } = await companyIndex();
    const { hits, unknown } = await reader.search("pulsar currency", ids);
    expect(hits.map(({ repository }) => slugOf(repository))).toEqual(["lib/common"]);
    expect(unknown).toEqual(["pulsar"]);
    expect(await reader.search("pulsar", ids)).toEqual({
      hits: [],
      more: 0,
      names: [],
      unknown: ["pulsar"],
    });
    // Nothing but characters that searches of PostgreSQL give a meaning.
    for (const question of ["!!", "' | \\ & :*", "a", "the"])
      expect((await reader.search(question, ids)).hits).toEqual([]);
  });

  it("names what the repositories share that has all the words", async () => {
    const { reader, ids } = await companyIndex();
    const { names } = await reader.search("limits check", ids);
    expect(names).toContainEqual({
      kind: "endpoint",
      name: "/limits/v1/check",
      provides: 1,
      uses: 0,
    });
    expect(names).toContainEqual({ kind: "topic", name: "limits.checked", provides: 1, uses: 0 });
  });

  it("says how many more there are than it shows", async () => {
    const many = Object.fromEntries(
      Array.from({ length: 11 }, (_, index) => [
        "pay/app" + index,
        content({ "App.java": { names: ["Settlement"] } }),
      ]),
    );
    const { reader, ids } = await companyIndex({ "pay/limits": content({}), ...many });
    const { hits, more } = await reader.search("settlement", ids);
    expect([hits.length, more]).toEqual([8, 3]);
  });
});

describe.skipIf(!hasTestDatabase)("a repository", () => {
  it("is described with what ties it to others", async () => {
    const { reader, ids, id, slugOf } = await companyIndex();
    const known = (await reader.describe(id("pay/limits"), ids))!;
    expect(known).toMatchObject({
      description: "Limits of accounts",
      readme: "Checks payments.",
      topics: ["payments"],
      languages: ["Java"],
      frameworks: ["Spring Boot 3.5"],
      files: 3,
      branch: "main",
      sha: "a".repeat(40),
      asOf: expect.any(Date) as Date,
    });
    // Not its own name, which everybody can see.
    expect(known.provides.map(({ kind, count }) => [kind, count])).toEqual([
      ["package", 1],
      ["topic", 1],
      ["endpoint", 1],
      ["table", 1],
    ]);
    expect(
      known.uses.repositories.map(({ repository, links }) => [
        slugOf(repository),
        links.map(({ name, detail, place }) => [name, detail, place]),
      ]),
    ).toEqual([["lib/common", [["com.acme:common", "1.2", { path: "pom.xml", line: 9 }]]]]);
    // By an address without the gateway, by its name in another environment, and by its client.
    // A table called "limits" says nothing on its own, but adds to the rest.
    expect(
      known.usedBy.repositories.map(({ repository, count }) => [slugOf(repository), count]),
    ).toEqual([
      ["pay/transfers", 3],
      ["web/shop", 2],
    ]);
    expect(known.outside).toMatchObject([{ kind: "service", links: [{ name: "ledger" }] }]);
    expect(await reader.describe("999", ids)).toBeUndefined();
  });

  it("is not tied to others by a word that many have as a table", async () => {
    const { reader, ids, id } = await companyIndex({
      "pay/a": content(
        {},
        { provides: ["table account @a.sql:1", "table account_limit @a.sql:9"] },
      ),
      "pay/b": content({}, { uses: ["table account @b.sql:1"] }),
      "pay/c": content({}, { uses: ["table account_limit @c.sql:1"] }),
    });
    const { usedBy } = (await reader.describe(id("pay/a"), ids))!;
    expect(usedBy.repositories.map(({ repository }) => repository)).toEqual([id("pay/c")]);
  });

  it("is not tied to others by a name that many provide", async () => {
    const template = { provides: ["package com.acme:template @pom.xml:1"] };
    const copies = Object.fromEntries(
      Array.from({ length: 7 }, (_, index) => ["pay/copy" + index, content({}, template)]),
    );
    const { reader, ids, id } = await companyIndex({
      ...copies,
      "pay/user": content({}, { uses: ["package com.acme:template @pom.xml:2"] }),
    });
    expect((await reader.describe(id("pay/copy1"), ids))!.usedBy.count).toBe(0);
    expect((await reader.describe(id("pay/user"), ids))!.uses.count).toBe(0);
    expect((await reader.dependents(id("pay/copy1"), ids))!.direct.count).toBe(0);
  });

  it("lists all its names of one kind", async () => {
    const { reader, ids, id } = await companyIndex({
      "pay/large": content(
        {},
        {
          provides: Array.from({ length: 130 }, (_, n) => `endpoint /things/thing${n}/x @A.java:1`),
          uses: ["endpoint /limits/v1/check @B.java:2"],
        },
      ),
    });
    const known = (await reader.names(id("pay/large"), "endpoint", ids))!;
    expect([known.provides.count, known.provides.links.length]).toEqual([130, 100]);
    expect(known.uses.links).toMatchObject([
      { name: "/limits/v1/check", place: { path: "B.java", line: 2 } },
    ]);
    expect(known.sha).toBe("a".repeat(40));
    expect((await reader.names(id("pay/large"), "topic", ids))!.provides.count).toBe(0);
  });
});

describe.skipIf(!hasTestDatabase)("the reach of a change", () => {
  it("goes from the repositories that use it to those that these are built into", async () => {
    const { reader, ids, id, slugOf } = await companyIndex();
    const { direct, indirect } = (await reader.dependents(id("lib/common"), ids))!;
    expect(direct.repositories.map(({ repository }) => slugOf(repository))).toEqual(["pay/limits"]);
    expect(
      indirect.repositories.map(({ repository, through, link }) => [
        slugOf(repository),
        slugOf(through),
        link.name,
        link.detail,
      ]),
    ).toEqual([["web/shop", "pay/limits", "com.acme:limits-client", "1.9"]]);
    // Whoever calls an endpoint has nothing of the service in it.
    expect(indirect.count).toBe(1);
    const limits = (await reader.dependents(id("pay/limits"), ids))!;
    expect([limits.direct.count, limits.indirect.count]).toEqual([2, 0]);
    // Whoever wants fewer or more of them says so. All are still counted.
    const first = (await reader.dependents(id("pay/limits"), ids, { most: 1, links: 1 }))!;
    expect([first.direct.count, first.direct.repositories.length]).toEqual([2, 1]);
  });

  it("ends, also where repositories use each other in a circle", async () => {
    const chain = Object.fromEntries(
      Array.from({ length: 9 }, (_, index) => [
        "pay/step" + index,
        content(
          {},
          {
            provides: [`package com.acme:step${index} @pom.xml:1`],
            uses: [`package com.acme:step${(index + 8) % 9} @pom.xml:2`],
          },
        ),
      ]),
    );
    const { reader, ids, id, slugOf } = await companyIndex(chain);
    const { direct, indirect } = (await reader.dependents(id("pay/step0"), ids))!;
    expect(direct.repositories.map(({ repository }) => slugOf(repository))).toEqual(["pay/step1"]);
    expect(indirect.repositories.map(({ repository }) => slugOf(repository))).toEqual([
      "pay/step2",
      "pay/step3",
      "pay/step4",
      "pay/step5",
    ]);
  });
});

describe.skipIf(!hasTestDatabase)("the references to a name", () => {
  it("are found under every spelling of it", async () => {
    const { reader, ids, slugOf } = await companyIndex();
    const users = async (name: string, filter?: string) =>
      (await reader.references(name, filter, ids)).uses.links.map(({ repository, detail }) => [
        slugOf(repository),
        detail,
      ]);
    for (const path of ["/limits/v1/check", "POST /limits/v1/check", "/gateway/limits/v1/check"])
      expect(await users(path)).toEqual([["pay/transfers", "POST"]]);
    expect(await users("COM.ACME:common")).toEqual([["pay/limits", "1.2"]]);
    // The last part of a name, and all that is below a group.
    expect(await users("limits-client")).toEqual([["web/shop", "1.9"]]);
    expect(await users("com.acme")).toEqual([
      ["pay/limits", "1.2"],
      ["web/shop", "1.9"],
    ]);
    expect(await users("limits-dev.example.com")).toEqual([
      ["pay/transfers", "limits-prod.example.com"],
    ]);
  });

  it("count a repository once, whatever it has the name as", async () => {
    const { reader, ids, id } = await companyIndex({
      "pay/fees": content(
        {},
        { provides: ["package payment-fees @pom.xml:1", "service payment-fees @app.yml:2"] },
      ),
      "pay/bills": content(
        {},
        { uses: ["package payment-fees 1.4 @pom.xml:7", "service payment-fees @app.yml:9"] },
      ),
    });
    const { provides, uses, repositories } = await reader.references(
      "payment-fees",
      undefined,
      ids,
    );
    expect([provides.count, uses.count, repositories]).toEqual([1, 1, 2]);
    const kinds = ({ links }: typeof uses) => links.map((entry) => [entry.repository, entry.kind]);
    expect(kinds(provides).sort()).toEqual([
      [id("pay/fees"), "package"],
      [id("pay/fees"), "service"],
    ]);
    expect(kinds(uses)).toHaveLength(2);
  });

  it("have the places that declare a type and the texts that mention it", async () => {
    const { reader, ids, id } = await companyIndex();
    const { declared, mentioned } = await reader.references("LimitService", undefined, ids);
    const place = { path: "src/main/LimitService.java", line: 10 };
    expect(declared).toEqual({
      count: 1,
      places: [{ repository: id("pay/limits"), name: "LimitService", place }],
    });
    expect(mentioned.repositories).toEqual([
      { repository: id("pay/limits"), files: 2, path: "src/main/LimitService.java" },
      { repository: id("pay/transfers"), files: 1, path: "src/Transfers.ts" },
    ]);
    const method = await reader.references("com.acme.LimitService#checkLimit()", undefined, ids);
    expect(method.declared.places).toMatchObject([{ name: "checkLimit", place: { line: 20 } }]);
  });

  it("can be narrowed to a version, a path or a repository", async () => {
    const { reader, ids, id } = await companyIndex({
      "pay/a": content({}, { uses: ["package com.acme:common 2.7.18 @pom.xml:1"] }),
      "pay/b": content({}, { uses: ["package com.acme:common 3.2.7 @app/pom.xml:1"] }),
      "pay/c": content(
        {
          "src/Common.java": { names: ["CommonThing"] },
          "lib/Common.java": { names: ["CommonThing"] },
        },
        { uses: ["package com.acme:common 12.0 @pom.xml:1"] },
      ),
    });
    const users = async (filter: string) => {
      const { uses, repositories, details } = await reader.references(
        "com.acme:common",
        filter,
        ids,
      );
      // What the filter leaves out is still counted.
      expect([repositories, details.length]).toEqual([3, 3]);
      return uses.links.map(({ repository }) => repository);
    };
    expect(await users("2.")).toEqual([id("pay/a")]);
    expect(await users("2.7")).toEqual([id("pay/a")]);
    expect(await users("3")).toEqual([id("pay/b")]);
    expect(await users("app/")).toEqual([id("pay/b")]);
    expect(await users("PAY/c")).toEqual([id("pay/c")]);
    expect(await users("9")).toEqual([]);
    const places = async (filter?: string) => {
      const { declared, mentioned } = await reader.references("CommonThing", filter, ids);
      return [declared.places.map(({ place }) => place.path), mentioned.repositories[0]?.files];
    };
    expect(await places()).toEqual([["lib/Common.java", "src/Common.java"], 2]);
    expect(await places("SRC/")).toEqual([["src/Common.java"], 1]);
    // Only links have a version.
    expect(await places("1.")).toEqual([[], undefined]);
  });

  it("offer names that are close when there are none", async () => {
    const { reader, ids } = await companyIndex();
    const close = async (name: string) => (await reader.references(name, undefined, ids)).close;
    expect(await close("LimitControl")).toEqual(["LimitController"]);
    expect(await close("limits-checked-topic")).toContain("limits.checked");
    expect(await close("pulsar")).toEqual([]);
    expect(await close("com.acme:common")).toEqual([]);
  });
});
