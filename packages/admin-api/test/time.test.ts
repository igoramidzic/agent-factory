import { hasTestDatabase } from "@af/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "../src/database";
import { adminOn, databaseWith } from "../src/testing";
import { spanOf, trends, type Time } from "../src/time";

describe.skipIf(!hasTestDatabase)("the time of a report", () => {
  let database: Database;
  let close: () => Promise<void>;
  beforeAll(async () => {
    const { databaseUrl, close: drop } = await databaseWith("chats");
    const admin = adminOn(databaseUrl);
    database = admin.database;
    close = async () => {
      await admin.close();
      await drop();
    };
  });
  afterAll(() => close());
  const span = (time: Time, now: string) =>
    database.read("chats", (db) => spanOf(db, time, new Date(now)));

  it("has the days of the viewer, and is compared with as much of the time before", async () => {
    // It is still the 29th in New York.
    const now = "2026-03-30T02:00:00Z";
    expect(await span({ last: 2, unit: "day", zone: "America/New_York" }, now)).toEqual({
      starts: ["2026-03-28", "2026-03-29"],
      since: new Date("2026-03-28T04:00:00Z"),
      before: {
        since: new Date("2026-03-26T04:00:00Z"),
        until: new Date("2026-03-28T02:00:00Z"),
      },
    });
    // Clocks went forward in Berlin the night before, so its day had 23 hours.
    expect(await span({ last: 2, unit: "day", zone: "Europe/Berlin" }, now)).toEqual({
      starts: ["2026-03-29", "2026-03-30"],
      since: new Date("2026-03-28T23:00:00Z"),
      before: {
        since: new Date("2026-03-26T23:00:00Z"),
        until: new Date("2026-03-28T03:00:00Z"),
      },
    });
  });

  it("has weeks that begin on Monday", async () => {
    const { starts, before } = await span(
      { last: 3, unit: "week", zone: "UTC" },
      "2026-12-30T12:00:00Z",
    );
    expect(starts).toEqual(["2026-12-14", "2026-12-21", "2026-12-28"]);
    expect(before).toEqual({
      since: new Date("2026-11-23T00:00:00Z"),
      until: new Date("2026-12-09T12:00:00Z"),
    });
  });
});

describe("causes", () => {
  it("are added up over the time, the most frequent first", () => {
    const row = (key: string, period: string, count: number) => ({ key, period, count, more: 0 });
    expect(
      trends([row("rare", "b", 1), row("often", "a", 2), row("often", "b", 3)], ["a", "b", "c"]),
    ).toEqual([
      { key: "often", count: 5, periods: [2, 3, 0], more: [0, 0] },
      { key: "rare", count: 1, periods: [0, 1, 0], more: [0] },
    ]);
  });
});
