import { IndexReader, IndexStore, type RepositoryContent } from "@af/codebase-index";
import { content, fill, listed } from "@af/codebase-index/testing";
import { hasTestDatabase } from "@af/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Found } from "../src/api";
import type { NameOverview } from "../src/codebase-index/browser";
import type { NameEndRow, NameList, OwnNameRow } from "../src/codebase-index/names";
import type {
  LinkedRow,
  ReachedRow,
  RepositoryDetail,
  RepositoryRow,
} from "../src/codebase-index/repositories";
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
  // The same table alone says nothing.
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

    it("starts with those that most others use", async () => {
      const { total, rows } = await list();
      expect(total).toBe(11);
      expect(rows.slice(0, 2)).toMatchObject([
        {
          slug: "acme/pay/limits",
          provider: "gitlab",
          sha: "a".repeat(40),
          about: "Limits of accounts",
          languages: ["Java"],
          state: "current",
          uses: 1,
          usedBy: 2,
          failure: null,
        },
        { slug: "acme/lib/common", uses: 0, usedBy: 1, files: 7, state: "waiting" },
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
      expect((await slugs("?sort=uses")).slice(0, 3)).toEqual([
        "acme/pay/limits",
        "acme/pay/transfers",
        "acme/web/shop",
      ]);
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
    it("is described with what is nearest to it", async () => {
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
      expect(
        known.nearest.usedBy.map(({ repository, names, first }) => [
          repository.slug,
          names,
          first.name,
        ]),
      ).toEqual([
        ["acme/pay/transfers", 2, "limits"],
        ["acme/web/shop", 2, "com.acme:limits-client"],
      ]);
      expect(known.nearest.uses).toMatchObject([
        { repository: { slug: "acme/lib/common" }, first: { detail: "1.3" } },
      ]);
    });

    it("says why it could not be read, or that it was never read", async () => {
      expect(await admin.get(at("acme/web/broken"))).toMatchObject({
        state: "failed",
        failure: "not in this test",
        attempts: 3,
        readAt: null,
        sha: null,
        nearest: { uses: [], usedBy: [] },
      });
      expect(await admin.get(at("acme/web/new"))).toMatchObject({ state: "unread", about: "" });
      const gone = { message: "The index has no such repository. A run may have removed it." };
      for (const path of ["", "/reach"])
        expect(await admin.ask("/index/repositories/999" + path)).toEqual({
          status: 404,
          body: gone,
        });
    });

    it("shows both ends of every link with their places", async () => {
      const { total, rows } = await admin.get<Listed<LinkedRow>>(
        at("acme/pay/limits") + "/linked?side=usedBy&text=TRANS",
      );
      expect([total, rows.length]).toEqual([1, 1]);
      expect(rows[0]!.names).toMatchObject([
        {
          used: {
            detail: "limits-prod.example.com",
            places: [{ path: "src/Transfers.ts", line: 19 }],
          },
          provided: { name: "limits", places: [], files: 0 },
        },
        {
          used: { name: "/gateway/limits/v1/check", files: 1 },
          provided: { name: "/limits/v1/check", detail: "POST" },
        },
      ]);
      // A table called "account" adds to the rest, and ties nobody on its own.
      const shop = await admin.get<Listed<LinkedRow>>(
        `${at("acme/pay/limits")}/linked?side=usedBy&other=${ids.get("acme/web/shop")!}`,
      );
      expect(shop.rows[0]!.names.map(({ used }) => used.name)).toEqual([
        "com.acme:limits-client",
        "account",
      ]);
      const report = await admin.get<Listed<LinkedRow>>(
        at("acme/web/report") + "/linked?side=uses",
      );
      expect(report).toEqual({ total: 0, rows: [] });
    });

    it("is tied to the same repositories as a chat is told", async () => {
      const { index } = admin.database.pools;
      const { rows } = await index.query<{ id: string }>(
        "SELECT id FROM repositories WHERE read_at IS NOT NULL",
      );
      const all = rows.map(({ id }) => id);
      for (const id of all) {
        const told = (await new IndexReader(index).describe(id, all))!;
        for (const side of ["uses", "usedBy"] as const) {
          const shown = await admin.get<Listed<LinkedRow>>(
            `/index/repositories/${id}/linked?side=${side}`,
          );
          expect(shown.rows.map(({ repository, count }) => [repository.id, count]).sort()).toEqual(
            told[side].repositories.map(({ repository, count }) => [repository, count]).sort(),
          );
        }
      }
    });

    it("lists its names with the repositories at the other end", async () => {
      const list = (query: string) =>
        admin.get<Listed<OwnNameRow>>(at("acme/pay/limits") + "/names" + query);
      const { total, rows } = await list("?role=uses");
      expect(total).toBe(2);
      expect(rows.map(({ name, others }) => [name, others.count, others.one?.slug])).toEqual([
        ["com.acme:common", 1, "acme/lib/common"],
        ["org.slf4j:slf4j-api", 0, undefined],
      ]);
      expect((await list("?role=provides&kind=package&text=client")).rows).toMatchObject([
        { name: "com.acme:limits-client", others: { one: { slug: "acme/web/shop" } } },
      ]);
      // Used by nobody, but provided by five others as well. Only who uses it counts here.
      const [copied] = (await list("?role=provides&text=template")).rows;
      expect(copied!.others).toMatchObject({ count: 1, one: { slug: "acme/web/shop" } });
    });

    it("reaches those that use it, and those that these are built into", async () => {
      const reach = await admin.get<ReachedRow[]>(at("acme/lib/common") + "/reach");
      expect(
        reach.map(({ repository, step, through, name, detail }) => [
          repository.slug,
          step,
          through?.slug,
          name,
          detail,
        ]),
      ).toEqual([
        ["acme/pay/limits", 1, undefined, "com.acme:common", "1.2"],
        ["acme/web/shop", 2, "acme/pay/limits", "com.acme:limits-client", "1.9"],
      ]);
      // Each name leads to its page, by the form that all its spellings have in common.
      expect(reach.map(({ kind, key }) => [kind, key])).toEqual([
        ["package", "maven:com.acme:common"],
        ["package", "maven:com.acme:limits-client"],
      ]);
      expect(await admin.get(at("acme/web/shop") + "/reach")).toEqual([]);
    });
  });

  describe("the shared names", () => {
    const names = (query = "") => admin.get<NameList>("/index/names" + query);

    it("are those of the repositories, and those from elsewhere", async () => {
      const here = await names("?kind=package&from=here");
      expect([here.here, here.elsewhere]).toEqual([3, 1]);
      expect(here.rows.map(({ name, uses }) => [name, uses.count])).toEqual([
        ["com.acme:template", 1],
        ["com.acme:common", 1],
        ["com.acme:limits-client", 1],
      ]);
      expect(here.rows[1]).toMatchObject({
        provides: { count: 1, one: { slug: "acme/lib/common" } },
        uses: { one: { slug: "acme/pay/limits" } },
      });
      const { rows } = await names("?kind=package&from=elsewhere");
      expect(rows).toMatchObject([
        { name: "org.slf4j:slf4j-api", versions: 2, provides: { count: 0 }, uses: { count: 3 } },
      ]);
      // An address counts with all of its spellings.
      expect((await names("?text=/limits/v1/check&from=here")).rows).toMatchObject([
        { kind: "endpoint", provides: { count: 1 }, uses: { count: 1 } },
      ]);
    });

    it("say where a search has its hits, also from the side without any", async () => {
      expect(await names("?text=slf4j&from=here")).toEqual({ here: 0, elsewhere: 1, rows: [] });
      expect(await names("?text=nothing")).toEqual({ here: 0, elsewhere: 0, rows: [] });
      expect(await names("?kind=package&skip=50")).toEqual({ here: 3, elsewhere: 1, rows: [] });
    });
  });

  describe("a shared name", () => {
    const of = (key: string, more = "") => `kind=package&key=${encodeURIComponent(key)}${more}`;

    it("shows who provides it, and who uses it in which version", async () => {
      const key = "maven:org.slf4j:slf4j-api";
      expect(await admin.get<NameOverview>("/index/name?" + of(key))).toEqual({
        kind: "package",
        key,
        name: "org.slf4j:slf4j-api",
        provides: 0,
        uses: 3,
        versions: [
          { detail: "2.0", count: 2 },
          { detail: "1.7", count: 1 },
        ],
        common: false,
      });
      const ends = (more: string) =>
        admin.get<Listed<NameEndRow>>("/index/name/ends?" + of(key, more));
      expect((await ends("&role=provides")).total).toBe(0);
      expect((await ends("&role=uses")).total).toBe(3);
      expect((await ends("&role=uses&version=1.7")).rows).toMatchObject([
        { repository: { slug: "acme/pay/transfers" }, places: [{ path: "pom.xml", line: 3 }] },
      ]);
      expect((await ends("&role=uses&text=shop")).total).toBe(1);
    });

    it("is a common one where many provide it", async () => {
      expect(await admin.get("/index/name?" + of("maven:com.acme:template"))).toMatchObject({
        provides: 6,
        common: true,
      });
      expect(await admin.ask("/index/name?" + of("maven:gone:gone"))).toEqual({
        status: 404,
        body: { message: "No repository of the index has this name any more." },
      });
    });
  });

  it("finds repositories and names by a part of what they are called", async () => {
    const { repositories, names } = await admin.get<Found>("/index/find?text=limit");
    expect(repositories).toMatchObject([{ slug: "acme/pay/limits", usedBy: 2 }]);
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
      expect(described).toContain("gitlab/acme/lib/common");
      expect(
        await ask("tool=describe_repository&repository=acme/pay/limits&names=endpoint"),
      ).toContain("/limits/v1/check");
      expect(await ask("tool=find_dependents&repository=acme/lib/common")).toContain("web/shop");
      expect(await ask("tool=find_references&name=com.acme:common&filter=limits")).toContain(
        "pom.xml:9",
      );
    });

    it("says so where the index has no such repository", async () => {
      expect(await ask("tool=find_dependents&repository=acme/nowhere")).toContain(
        "The codebase index has no such repository",
      );
    });
  });
});
