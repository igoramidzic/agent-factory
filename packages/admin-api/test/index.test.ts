import { IndexStore, type RepositoryContent } from "@af/codebase-index";
import { content, fill, listed } from "@af/codebase-index/testing";
import { hasTestDatabase } from "@af/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Found } from "../src/api";
import type { NameOverview, OwnName } from "../src/codebase-index/browser";
import type { ListedName, NamePlaceRow } from "../src/codebase-index/names";
import type { RepositoryDetail, RepositoryRow } from "../src/codebase-index/repositories";
import type { Answer } from "../src/codebase-index/answers";
import type { Listed } from "../src/http";
import { adminOn, databaseWith, type Admin } from "../src/testing";

const template = "package com.acme:template @pom.xml:1";
/** A company with a gateway, a library in several versions, and a name that many have copied. */
const company: Record<string, RepositoryContent | null> = {
  "acme/pay/limits": content(
    { "src/LimitService.java": { names: ["LimitService"], text: "daily ceiling of an account" } },
    {
      provides: [
        "endpoint /limits/v1/check POST @src/LimitController.java:12",
        "package com.acme:limits-client 2.0 @client/pom.xml:4",
        "table account @db/V1.sql:1",
        // Only from what it is called.
        "service limits",
        template,
      ],
      uses: [
        "package com.acme:common 1.2 @pom.xml:9",
        "package org.slf4j:slf4j-api 2.0 @pom.xml:12",
      ],
    },
    {
      readme: "Checks payments.\nMore.",
      languages: ["Java"],
      frameworks: ["Spring Boot 3.5"],
      owner: "payments",
      system: "banking",
      owners: ["@acme/pay"],
    },
  ),
  "acme/pay/transfers": content(
    { "src/Transfers.ts": { names: ["Transfers"], text: "asks LimitService" } },
    {
      provides: ["endpoint /transfers/v1/send POST @src/Transfers.ts:5", template],
      uses: [
        // Through a gateway, and in another environment.
        "endpoint /gateway/limits/v1/check POST @src/Transfers.ts:20",
        "service limits limits-prod.example.com @src/Transfers.ts:19",
        "package org.slf4j:slf4j-api 1.7 @pom.xml:3",
      ],
    },
    { languages: ["TypeScript"], files: 40 },
  ),
  "acme/lib/common": content(
    { "src/Money.java": { names: ["Money"], text: "amount and currency" } },
    { provides: ["package com.acme:common 1.3 @pom.xml:4", template] },
    { languages: ["Java"], files: 7 },
  ),
  "acme/web/shop": content(
    { "src/Checkout.java": { names: ["Checkout"], text: "asks for the ceiling" } },
    {
      uses: [
        "package com.acme:limits-client 1.9 @pom.xml:20",
        "package com.acme:template 1 @pom.xml:21",
        "table account @a.sql:1",
        "package org.slf4j:slf4j-api 2.0 @pom.xml:22",
      ],
    },
    { languages: ["Java", "TypeScript"] },
  ),
  "acme/web/report": content({}, { uses: ["table account @report.sql:3"] }),
  ...Object.fromEntries(
    [1, 2, 3].map((n) => ["other/copy" + n, content({}, { provides: [template] })]),
  ),
  "acme/web/broken": null,
};

describe.skipIf(!hasTestDatabase)("the codebase index", () => {
  let admin: Admin;
  let close: () => Promise<void>;
  let ids: Map<string, string>;
  const at = (slug: string) => `/index/repositories/${ids.get(slug)!}`;

  beforeAll(async () => {
    const database = await databaseWith("index");
    const store = new IndexStore(database.pools.index);
    await fill(store, company, {
      "acme/pay/limits": { description: "Limits of accounts", topics: ["payments"] },
      "other/copy1": { provider: "github" },
    });
    // Both were listed since: one got a commit, and one is new.
    await store.saveListed([
      listed("acme/lib/common", { head: "b".repeat(40) }),
      listed("acme/web/new"),
      listed("acme/web/empty", { branch: null, head: null }),
    ]);
    const { rows } = await database.pools.index.query<{ id: string; slug: string }>(
      "SELECT id,slug FROM repositories",
    );
    ids = new Map(rows.map(({ id, slug }) => [slug, id]));
    admin = adminOn(database.databaseUrl);
    close = async () => {
      await admin.close();
      await database.close();
    };
  });
  afterAll(() => close());

  describe("the list of repositories", () => {
    const list = (query = "") => admin.get<Listed<RepositoryRow>>("/index/repositories" + query);
    const slugs = async (query: string) => (await list(query)).rows.map(({ slug }) => slug);

    it("says what each is and how it stands", async () => {
      const { total, rows } = await list();
      expect(total).toBe(11);
      expect(rows.map(({ slug }) => slug).slice(0, 3)).toEqual([
        "acme/lib/common",
        "acme/pay/limits",
        "acme/pay/transfers",
      ]);
      expect(rows.slice(0, 2)).toMatchObject([
        { files: 7, state: "waiting" },
        {
          slug: "acme/pay/limits",
          provider: "gitlab",
          sha: "a".repeat(40),
          about: "Limits of accounts",
          languages: ["Java"],
          state: "current",
          failure: null,
        },
      ]);
    });

    it("is searched and filtered", async () => {
      expect(await slugs("?text=ACCOUNTS%20pay")).toEqual(["acme/pay/limits"]);
      // Characters that a pattern gives a meaning are only characters.
      expect(await slugs("?text=%25")).toEqual([]);
      expect(await slugs("?group=acme/pay&sort=name")).toEqual([
        "acme/pay/limits",
        "acme/pay/transfers",
      ]);
      expect(await slugs("?language=TypeScript&sort=files")).toEqual([
        "acme/pay/transfers",
        "acme/web/shop",
      ]);
      expect(await slugs("?state=failed")).toEqual(["acme/web/broken"]);
      expect(await slugs("?state=unread")).toEqual(["acme/web/new"]);
      expect(await slugs("?state=empty")).toEqual(["acme/web/empty"]);
      expect(await slugs("?state=waiting")).toEqual(["acme/lib/common"]);
      expect(await slugs("?skip=12")).toEqual([]);
    });

    it("offers the groups and languages that tell them apart", async () => {
      expect(await admin.get("/index/filters")).toEqual({
        groups: [
          { name: "acme", count: 5 },
          { name: "acme/pay", count: 2 },
          { name: "acme/web", count: 2 },
          { name: "other", count: 3 },
        ],
        languages: [
          { name: "Java", count: 3 },
          { name: "TypeScript", count: 2 },
        ],
      });
    });
  });

  describe("a repository", () => {
    it("is described with what it says about itself", async () => {
      const known = await admin.get<RepositoryDetail>(at("acme/pay/limits"));
      expect(known).toMatchObject({
        description: "Limits of accounts",
        readme: "Checks payments.\nMore.",
        topics: ["payments"],
        owner: "payments",
        system: "banking",
        lifecycle: null,
        frameworks: ["Spring Boot 3.5"],
        owners: ["@acme/pay"],
        attempts: 0,
      });
      expect(known.names).toContainEqual({ role: "provides", kind: "package", count: 2 });
    });

    it("says why it could not be read, or that it was never read", async () => {
      expect(await admin.get(at("acme/web/broken"))).toMatchObject({
        state: "failed",
        failure: "not in this test",
        attempts: 3,
        readAt: null,
        sha: null,
      });
      expect(await admin.get(at("acme/web/new"))).toMatchObject({ state: "unread", about: "" });
      const gone = { message: "The index has no such repository. A run may have removed it." };
      expect(await admin.ask("/index/repositories/999")).toEqual({ status: 404, body: gone });
    });

    it("lists the names in its own code, with their lines", async () => {
      const list = (query: string) =>
        admin.get<Listed<OwnName>>(at("acme/pay/limits") + "/names" + query);
      const { total, rows } = await list("?role=uses");
      expect(total).toBe(2);
      expect(rows).toMatchObject([
        { name: "com.acme:common", detail: "1.2", places: [{ path: "pom.xml", line: 9 }] },
        { name: "org.slf4j:slf4j-api", detail: "2.0", places: [{ path: "pom.xml", line: 12 }] },
      ]);
      expect((await list("?role=provides&kind=package&text=client")).rows).toMatchObject([
        { role: "provides", name: "com.acme:limits-client" },
      ]);
    });

    it("is not said to be tied to another one", async () => {
      // Others have the same names, and that proves nothing.
      for (const path of ["", "/names"])
        for (const [slug, id] of ids)
          if (company[slug]) {
            const said = JSON.stringify(await admin.get(`/index/repositories/${id}${path}`));
            for (const other of ids.keys())
              if (other !== slug) expect(said).not.toContain(`"${other}"`);
          }
      for (const path of ["/linked", "/reach"])
        expect((await admin.ask(at("acme/lib/common") + path)).status).toBe(404);
    });
  });

  describe("the names", () => {
    const names = (query = "") => admin.get<Listed<ListedName>>("/index/names" + query);

    it("are listed with how many repositories have them, the most first", async () => {
      const { total, rows } = await names("?kind=package");
      expect(total).toBe(4);
      expect(rows.map(({ name, repositories }) => [name, repositories])).toEqual([
        ["com.acme:template", 7],
        ["org.slf4j:slf4j-api", 3],
        ["com.acme:common", 2],
        ["com.acme:limits-client", 2],
      ]);
      expect(rows[1]).toMatchObject({ versions: 2, one: null });
    });

    it("are found by a part, and lead to the one repository that has them", async () => {
      expect((await names("?text=/transfers/v1/send")).rows).toMatchObject([
        { kind: "endpoint", repositories: 1, one: { slug: "acme/pay/transfers" } },
      ]);
      expect(await names("?text=nothing")).toEqual({ total: 0, rows: [] });
    });
  });

  describe("a name", () => {
    const of = (key: string, more = "") => `kind=package&key=${encodeURIComponent(key)}${more}`;

    it("shows which repositories have it, and in which version", async () => {
      const key = "maven:org.slf4j:slf4j-api";
      expect(await admin.get<NameOverview>("/index/name?" + of(key))).toEqual({
        kind: "package",
        key,
        name: "org.slf4j:slf4j-api",
        repositories: 3,
        versions: [
          { detail: "2.0", count: 2 },
          { detail: "1.7", count: 1 },
        ],
      });
      const places = (more: string) =>
        admin.get<Listed<NamePlaceRow>>("/index/name/places?" + of(key, more));
      expect((await places("")).total).toBe(3);
      expect((await places("&version=1.7")).rows).toMatchObject([
        {
          repository: { slug: "acme/pay/transfers" },
          role: "uses",
          places: [{ path: "pom.xml", line: 3 }],
        },
      ]);
      expect((await places("&text=shop")).total).toBe(1);
    });

    it("says who defines it and who uses it", async () => {
      const { rows } = await admin.get<Listed<NamePlaceRow>>(
        "/index/name/places?" + of("maven:com.acme:common"),
      );
      expect(rows.map(({ repository, role }) => [repository.slug, role])).toEqual([
        ["acme/lib/common", "provides"],
        ["acme/pay/limits", "uses"],
      ]);
      expect(await admin.ask("/index/name?" + of("maven:gone:gone"))).toEqual({
        status: 404,
        body: { message: "No repository of the index has this name any more." },
      });
    });
  });

  it("finds repositories and names by a part of what they are called", async () => {
    const { repositories, names } = await admin.get<Found>("/index/find?text=limit");
    expect(repositories).toMatchObject([{ slug: "acme/pay/limits" }]);
    expect(names.map(({ name }) => name)).toContain("com.acme:limits-client");
  });

  describe("what a chat gets", () => {
    const ask = async (query: string) => (await admin.get<Answer>("/index/answer?" + query)).text;

    it("is the text that the agent's tools make", async () => {
      expect(await ask("tool=search_codebase_index&query=ceiling")).toContain(
        "gitlab/acme/pay/limits",
      );
      const described = await ask("tool=describe_repository&repository=acme/pay/limits");
      expect(described).toContain("Limits of accounts");
      expect(described).toContain("com.acme:common");
      expect(described).not.toContain("acme/lib/common");
      expect(
        await ask("tool=describe_repository&repository=acme/pay/limits&names=endpoint"),
      ).toContain("/limits/v1/check");
      expect(await ask("tool=find_references&name=com.acme:common&filter=limits")).toContain(
        "pom.xml:9",
      );
    });

    it("says so where the index has no such repository", async () => {
      expect(await ask("tool=describe_repository&repository=acme/nowhere")).toContain(
        "The codebase index has no such repository",
      );
    });
  });
});
