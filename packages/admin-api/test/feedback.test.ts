import { randomUUID } from "node:crypto";
import { hasTestDatabase } from "@af/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Feedback, FindingList, FindingRow } from "../src/findings";
import type { Listed } from "../src/http";
import { adminOn, databaseWith, insert, type Admin } from "../src/testing";

const DAY = 86_400_000;
const WEEK = 7 * DAY;
/** Noon on the Wednesday so many weeks ago. The current week can have begun only today. */
const wednesday = (weeks: number) => {
  const now = new Date();
  const monday =
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) -
    ((now.getUTCDay() + 6) % 7) * DAY;
  return monday - weeks * WEEK + 2.5 * DAY;
};
const at = (time: number) => new Date(time).toISOString();

const scope = {
  id: randomUUID(),
  provider: "gitlab",
  name: "acme",
  started_at: at(wednesday(40)),
  check_at: at(Date.now()),
};
let numbers = 0;
const request = (project: string, weeks: number, more: object = {}) => ({
  id: randomUUID(),
  scope_id: scope.id,
  provider: "gitlab",
  project_id: project,
  project: "acme/" + project,
  number: ++numbers,
  url: "https://code.test/" + numbers,
  author: "sam",
  head_sha: "a".repeat(40),
  status: "done",
  queued_at: at(wednesday(weeks) - DAY),
  due_at: at(wednesday(weeks) - DAY),
  reviewed_at: at(wednesday(weeks) - DAY),
  closed_at: at(wednesday(weeks)),
  ended: "merged",
  feedback_at: null,
  good: 0,
  bad: 0,
  ...more,
});
const last = request("shop", 1, { good: 2, bad: 1 });
const other = request("shop-front", 2);
const earlier = request("shop", 5);
const unmerged = request("shop", 1, { ended: "closed" });
const unread = request("shop", 1, { feedback_at: at(Date.now()) });
const ongoing = request("shop", 1, { closed_at: null, ended: null, feedback_at: at(Date.now()) });

const finding = (of: typeof last, title: string, more: object = {}) => ({
  id: randomUUID(),
  review_id: of.id,
  position: 0,
  severity: "high",
  state: "open",
  title,
  problem: "It fails.",
  fix: "Check it.",
  path: "src/pay.ts",
  line: 3,
  thread: "1",
  url: null,
  good: 0,
  bad: 0,
  created_at: of.reviewed_at,
  model: "acme:large",
  reviewer: "version-2",
  settled_by: null,
  reactions: {},
  replies: 0,
  solved: "no",
  answer: null,
  because: null,
  ...more,
});
const resolved = { state: "dismissed", settled_by: "person" };
const up = { good: 1, reactions: { thumbsup: 1 } };
const down = { bad: 2, reactions: { thumbsdown: 1, confused: 1 } };
const findings = [
  // The code says more than the thread, and what people wrote more than their reactions.
  finding(last, "Fixed", { state: "fixed", settled_by: "review", solved: null, ...up }),
  finding(last, "Fixed and resolved", { ...resolved, solved: "code", ...down }),
  finding(last, "Applied", { ...resolved, solved: "suggestion", severity: "low" }),
  finding(last, "Wrong", { ...resolved, answer: "wrong", replies: 1, because: "It is checked." }),
  finding(last, "Meant so", { answer: "intended", replies: 2, ...up }),
  finding(last, "Not worth it", { answer: "minor", replies: 1, severity: "low" }),
  finding(last, "Taken back", { state: "dismissed", settled_by: "review", solved: null }),
  finding(last, "Thumbs down", { ...resolved, ...down }),
  finding(last, "For later", { answer: "later", replies: 1 }),
  finding(last, "Thumbs up", up),
  finding(last, "Talked about", { ...resolved, answer: "other", replies: 1 }),
  finding(last, "Nobody cared", { reactions: { eyes: 1 } }),
  finding(last, "Not posted", { thread: null }),
  finding(other, "Elsewhere", { ...down, model: "acme:small", severity: "low" }),
  finding(earlier, "Long ago", { state: "fixed", reviewer: "version-1" }),
  finding(earlier, "Before this was kept", { model: null, reviewer: null, solved: null }),
  finding(unmerged, "Never merged"),
  finding(unmerged, "Fixed, never merged", { state: "fixed" }),
  finding(unread, "Not looked at yet", { ...resolved, solved: null, ...down }),
  finding(ongoing, "Still open", { solved: null, ...down }),
  finding(ongoing, "Resolved for now", { ...resolved, solved: null }),
];
const FIXED = ["Applied", "Fixed", "Fixed and resolved"];

describe.skipIf(!hasTestDatabase)("feedback on auto review", () => {
  let admin: Admin;
  let close: () => Promise<void>;
  beforeAll(async () => {
    const { databaseUrl, pools, close: drop } = await databaseWith("reviews");
    await insert(pools.reviews, "scopes", [scope]);
    await insert(pools.reviews, "reviews", [last, other, earlier, unmerged, unread, ongoing]);
    await insert(pools.reviews, "findings", findings);
    admin = adminOn(databaseUrl);
    close = async () => {
      await admin.close();
      await drop();
    };
  });
  afterAll(() => close());
  const read = (query = "", weeks = 4) =>
    admin.get<Feedback>(`/reviews/feedback?last=${weeks}${query}`);

  it("tells from the code, the answers, the reactions and the thread what became of each", async () => {
    const titles = async (outcome: string) =>
      (await admin.get<Listed<FindingRow>>("/reviews/findings?outcome=" + outcome)).rows
        .map(({ title }) => title)
        .sort();
    expect(await titles("fixed")).toEqual([...FIXED, "Fixed, never merged", "Long ago"]);
    expect(await titles("rejected")).toEqual([
      "Elsewhere",
      "Meant so",
      "Not worth it",
      "Taken back",
      "Thumbs down",
      "Wrong",
    ]);
    expect(await titles("agreed")).toEqual(["For later", "Thumbs up"]);
    expect(await titles("resolved")).toEqual(["Resolved for now", "Talked about"]);
    expect(await titles("ignored")).toEqual(["Before this was kept", "Nobody cared"]);
    expect(await titles("closed")).toEqual(["Never merged"]);
    // A thumb on an open request is no verdict yet.
    expect(await titles("open")).toEqual(["Not looked at yet", "Still open"]);
  });

  it("counts merged requests by the week of the merge, and compares with the weeks before", async () => {
    const { unit, periods, before, waiting, overviews } = await read();
    expect(unit).toBe("week");
    expect(periods.map(({ findings }) => findings)).toEqual([0, 1, 12, 0]);
    expect(periods[2]).toEqual({
      start: at(wednesday(1) - 2.5 * DAY).slice(0, 10),
      findings: 12,
      requests: 1,
      fixed: 3,
      agreed: 2,
      resolved: 1,
      ignored: 1,
      rejected: 5,
      liked: 3,
      disliked: 2,
      reacted: 6,
      answered: 5,
    });
    expect(before).toMatchObject({ findings: 2, requests: 1, fixed: 1, ignored: 1 });
    expect(waiting).toBe(2);
    expect(overviews).toEqual({ good: 2, bad: 1 });
  });

  it("goes by day as well", async () => {
    // Noon of the day of the merge is in the last days, whatever day it is today.
    const ago = Math.floor((Date.now() - wednesday(1) + DAY / 2) / DAY);
    const { unit, periods, before } = await read("&unit=day", ago + 2);
    expect(unit).toBe("day");
    expect(periods).toHaveLength(ago + 2);
    expect(periods.at(-1)!.start).toBe(at(Date.now()).slice(0, 10));
    expect(periods.filter(({ findings }) => findings)).toMatchObject([
      { start: at(wednesday(1)).slice(0, 10), findings: 12, fixed: 3 },
    ]);
    expect(before.findings).toBe(1);
  });

  it("says which model wrote a finding, and finds those of one", async () => {
    const { rows, models } = await admin.get<FindingList>("/reviews/findings?model=acme:small");
    expect(rows.map(({ title, model }) => [title, model])).toEqual([["Elsewhere", "acme:small"]]);
    expect([...models].sort()).toEqual(["acme:large", "acme:small"]);
  });

  it("says why findings were turned down, and which emojis they got", async () => {
    const { objections, rejected, reactions } = await read();
    expect(objections).toEqual([
      { objection: "thumbs", findings: 2 },
      ...["intended", "minor", "retracted", "wrong"].map((objection) => ({
        objection,
        findings: 1,
      })),
    ]);
    expect(rejected).toHaveLength(5);
    expect(rejected.find(({ title }) => title === "Wrong")).toMatchObject({
      objection: "wrong",
      because: "It is checked.",
      review: { project: "acme/shop" },
    });
    expect(reactions).toEqual([
      { name: "confused", count: 3 },
      { name: "thumbsdown", count: 3 },
      { name: "thumbsup", count: 3 },
      { name: "eyes", count: 1 },
    ]);
  });

  it("can be told apart by severity, repository, model and version", async () => {
    const segments = async (query: string) =>
      (await read(query)).segments.rows.map(({ key, findings, fixed }) => [key, findings, fixed]);
    expect(await segments("&by=severity")).toEqual([
      ["high", 10, 2],
      ["low", 3, 1],
    ]);
    expect(await segments("&by=project")).toEqual([
      ["acme/shop", 12, 3],
      ["acme/shop-front", 1, 0],
    ]);
    // A model is there with all it ever wrote, also when others are asked for.
    for (const query of ["", "&by=model&model=acme:small"])
      expect(await segments(query)).toEqual([
        ["acme:small", 1, 0],
        ["acme:large", 13, 4],
        [null, 1, 0],
      ]);
    expect(await segments("&severity=low")).toEqual([
      ["acme:large", 2, 1],
      ["acme:small", 1, 0],
    ]);
    const [, large] = (await read()).segments.rows;
    expect(large).toMatchObject({ since: earlier.reviewed_at, until: last.reviewed_at });
    const { segments: versions, ...rest } = await read("&by=reviewer", 8);
    expect(versions.rows.map(({ key, findings }) => [key, findings])).toEqual([
      ["version-2", 13],
      ["version-1", 1],
      [null, 1],
    ]);
    expect(versions.rows[1]!.since).toBe(earlier.reviewed_at);
    expect(rest.models).toEqual(["acme:large", "acme:small"]);
    expect(rest.reviewers).toEqual([
      { version: "version-2", since: other.reviewed_at },
      { version: "version-1", since: earlier.reviewed_at },
    ]);
  });

  it("can be narrowed down, where the whole name of a repository means only that one", async () => {
    const all = async (query: string, weeks?: number) =>
      (await read(query, weeks)).periods.reduce((sum, { findings }) => sum + findings, 0);
    expect(await all("&text=shop")).toBe(13);
    expect(await all("&text=acme/shop")).toBe(12);
    expect(await all("&text=front")).toBe(1);
    expect(await all("&severity=low")).toBe(3);
    expect(await all("&model=acme:small&severity=high")).toBe(0);
    expect(await all("&reviewer=version-1", 8)).toBe(1);
    expect((await read("&text=front")).waiting).toBe(0);
    expect(await admin.ask("/reviews/feedback?by=author")).toMatchObject({ status: 400 });
    expect(await admin.ask("/reviews/feedback?last=32")).toMatchObject({ status: 400 });
  });
});
