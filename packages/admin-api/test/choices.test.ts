import { randomUUID } from "node:crypto";
import { IndexStore } from "@af/codebase-index";
import { content, fill } from "@af/codebase-index/testing";
import type { HostBrowser, RepositoryChoice } from "@af/core";
import { openChoice } from "@af/db/connection";
import { hasTestDatabase } from "@af/db/testing";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { ChoiceView, Overview, Watched } from "../src";
import { adminOn, databaseWith, insert } from "../src/testing";

const none = { names: [], except: [] };
const gitlab = (names: string[], except: string[] = []): RepositoryChoice => ({
  gitlab: { names, except },
  github: none,
});

const folder = { groups: ["acme/pay"], repositories: ["acme/shop"], partial: false };
const browser = {
  open: vi.fn<HostBrowser["open"]>().mockResolvedValue(folder),
  find: vi.fn<HostBrowser["find"]>().mockRejectedValue(new Error("token glpat-1 has expired")),
};

async function setup(...areas: ("index" | "reviews")[]) {
  const { databaseUrl, pools, close } = await databaseWith(...areas);
  const admin = adminOn(databaseUrl, {
    choices: {
      browsers: () => ({ gitlab: browser, github: "Nobody is signed in to GitHub." }),
    },
    who: () => ({ id: "u1", name: "Ada" }),
  });
  onTestFinished(async () => {
    await admin.close();
    await close();
  });
  return { admin, pools, databaseUrl };
}

describe.skipIf(!hasTestDatabase)("which repositories are chosen", () => {
  it.each(["index", "reviews"] as const)("starts with the settings: %s", async (area) => {
    const { admin, pools } = await setup("index", "reviews");
    const path = `/${area}/choice`;
    const look = () => admin.get<ChoiceView>(path);
    expect(await look()).toMatchObject({ settings: null, chosen: null, at: null });
    await openChoice(pools[area], gitlab(["acme"]));
    const before = await look();
    expect(before).toEqual({
      settings: gitlab(["acme"]),
      chosen: null,
      by: null,
      at: null,
      hosts: ["gitlab", "github"],
    });

    const chosen = gitlab(["acme", "acme/old/api"], ["acme/old"]);
    const saved = await admin.ask(path, { chosen, seen: null });
    expect(saved).toMatchObject({ status: 200, body: { chosen, by: "Ada" } });
    expect(await openChoice(pools[area], gitlab(["acme"]))).toEqual(chosen);
    // Somebody who still sees the settings does not write over it.
    expect(await admin.ask(path, { chosen: null, seen: null })).toMatchObject({ status: 409 });
    const { at } = await look();
    expect(await admin.ask(path, { chosen: null, seen: at })).toMatchObject({
      status: 200,
      body: { chosen: null, settings: gitlab(["acme"]), by: "Ada" },
    });
    expect(await openChoice(pools[area], gitlab(["acme"]))).toEqual(gitlab(["acme"]));
  });

  it("is refused when it is none, or leaves the index nothing to read", async () => {
    const { admin } = await setup("index", "reviews");
    const nothing = { chosen: gitlab([]), seen: null };
    expect((await admin.ask("/index/choice", nothing)).status).toBe(409);
    expect((await admin.ask("/reviews/choice", nothing)).status).toBe(200);
    for (const chosen of [gitlab(["https://code.test/acme"]), { gitlab: none }, "acme"])
      expect((await admin.ask("/index/choice", { chosen, seen: null })).status).toBe(400);
  });

  it("says what it takes out of the index", async () => {
    const { admin, pools } = await setup("index");
    const empty = content({});
    await fill(new IndexStore(pools.index), { "acme/a": empty, "acme/b": empty, "other/c": empty });
    const effect = (chosen: RepositoryChoice) => admin.ask("/index/choice/effect", { chosen });
    expect(await effect(gitlab(["acme"], ["acme/b"]))).toEqual({
      status: 200,
      body: { kept: 1, dropped: { count: 2, first: ["acme/b", "other/c"] } },
    });
  });

  it("can be looked for on the code hosts, as whoever asks", async () => {
    const { admin } = await setup("index");
    expect(await admin.get("/index/choice/open?host=gitlab&path=acme")).toEqual(folder);
    expect(browser.open).toHaveBeenLastCalledWith("acme", expect.any(AbortSignal));
    await admin.get("/index/choice/open?host=gitlab");
    expect(browser.open).toHaveBeenLastCalledWith(null, expect.any(AbortSignal));
    const failed = await admin.ask("/index/choice/find?host=gitlab&text=pay");
    expect(failed.status).toBe(502);
    expect(JSON.stringify(failed.body)).not.toContain("glpat");
    expect(await admin.ask("/reviews/choice/open?host=github")).toEqual({
      status: 409,
      body: { message: "Nobody is signed in to GitHub." },
    });
  });

  it("tells tables that are not there from older ones", async () => {
    const { admin, pools } = await setup("index");
    expect(await admin.ask("/reviews/choice")).toMatchObject({ body: { problem: "missing" } });
    await pools.index.query("DROP TABLE choice");
    expect(await admin.ask("/index/choice")).toMatchObject({ body: { problem: "outdated" } });
  });

  it("says who has to allow it when the database does not", async () => {
    const { admin, pools, databaseUrl } = await setup("reviews");
    const user = `af_reader_${randomUUID().slice(0, 8)}`;
    await pools.reviews.query(
      `CREATE ROLE ${user} LOGIN PASSWORD 'reader';
       GRANT USAGE ON SCHEMA auto_review TO ${user};
       GRANT SELECT ON ALL TABLES IN SCHEMA auto_review TO ${user}`,
    );
    const url = new URL(databaseUrl);
    Object.assign(url, { username: user, password: "reader" });
    const reader = adminOn(url.toString());
    expect((await reader.ask("/reviews/choice")).status).toBe(200);
    const { status, body } = await reader.ask("/reviews/choice", { chosen: null, seen: null });
    expect([status, JSON.stringify(body)]).toEqual([
      409,
      expect.stringContaining("AF_AUTO_REVIEW_READERS"),
    ]);
    await reader.close();
    await pools.reviews.query(`DROP OWNED BY ${user}; DROP ROLE ${user}`);
    expect((await admin.ask("/reviews/choice")).status).toBe(200);
  });

  it("takes a group off what is watched at once", async () => {
    const { admin, pools } = await setup("reviews");
    const scope = { provider: "gitlab", name: "acme", check_at: new Date(Date.now() + 60_000) };
    await insert(pools.reviews, "scopes", [scope]);
    const watched = async () => (await admin.get<Watched>("/reviews/watched")).scopes[0]!.watched;
    const service = async () => (await admin.get<Overview>("/overview")).reviews.data!.service;
    expect([await watched(), (await service()).idle]).toEqual([true, false]);
    await pools.reviews.query("UPDATE scopes SET dropped_at=now()");
    expect([await watched(), (await service()).idle]).toEqual([false, true]);
    // Auto review of before does not write that down yet.
    await pools.reviews.query("ALTER TABLE scopes DROP COLUMN dropped_at");
    expect([await watched(), (await service()).idle]).toEqual([true, false]);
  });
});
