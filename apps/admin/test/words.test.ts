// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { ending } from "../src/web/components/code";
import { labelled } from "../src/web/components/timeline";
import { noticeOf } from "../src/web/lib/areas";
import { attention } from "../src/web/lib/attention";
import * as format from "../src/web/lib/format";
import { codeUrl, repositoryUrl, to, webUrl } from "../src/web/lib/links";
import { ticksFor } from "../src/web/lib/scale";
import { ago, common, HOUR, index, MINUTE, missing, overview, run, SECOND, shop } from "./answers";

/** Without the spaces that keep a number on one line with its unit. */
const spaced = (text: string) => text.replaceAll("\u00a0", " ");

describe("numbers and times", () => {
  it("are as long as they have to be", () => {
    expect([0, 1284, 9999, 12_900, 3_400_000].map(format.formatShort)).toEqual([
      "0",
      "1,284",
      "9,999",
      "12.9K",
      "3.4M",
    ]);
    expect([format.count(1, "finding"), format.count(2300, "person", "people")]).toEqual([
      "1 finding",
      "2,300 people",
    ]);
    const shares = [
      [0, 0],
      [0, 9],
      [1, 900],
      [1, 40],
      [2, 3],
    ] as const;
    expect(shares.map(([part, all]) => format.formatShare(part, all))).toEqual([
      "0%",
      "0%",
      "<1%",
      "2.5%",
      "67%",
    ]);
  });

  it("tell durations with one unit or two", () => {
    const durations = [-5, 450, 1450, 24_900, 200 * SECOND, 25 * MINUTE + 9000, 125 * MINUTE];
    expect(
      [...durations, 30 * HOUR, 97 * HOUR].map((of) => spaced(format.formatDuration(of))),
    ).toEqual([
      "0 s",
      "450 ms",
      "1.4 s",
      "24 s",
      "3 min 20 s",
      "25 min",
      "2 h 5 min",
      "30 h",
      "4 days",
    ]);
    // One that runs does not count milliseconds.
    expect([400, 1900].map((of) => spaced(format.formatRunning(of)))).toEqual(["0 s", "1 s"]);
    expect([42 * SECOND, 200 * SECOND].map((of) => spaced(format.formatMinutes(of)))).toEqual([
      "42 s",
      "3 min",
    ]);
  });

  it("tell how long ago something was, and how long until then", () => {
    const now = Date.parse("2026-03-02T12:00:00Z");
    const at = (ms: number) => new Date(now + ms).toISOString();
    expect(
      [-SECOND, -5 * MINUTE, -47 * HOUR, -50 * HOUR].map((ms) => format.formatAgo(at(ms), now)),
    ).toEqual(["just now", "5 min ago", "47 h ago", "2 days ago"]);
    expect(format.formatAgo("never", now)).toBe("at an unknown time");
    expect([-SECOND, 1500, 3 * HOUR].map((ms) => format.formatUntil(at(ms), now))).toEqual([
      "now",
      "in 2 s",
      "in 3 h",
    ]);
    expect(format.formatDay("2026-01-31")).toBe("31 Jan");
  });

  it("are plain text where a model wrote Markdown", () => {
    expect(format.plain(" **Shop** uses `react`. ")).toBe("Shop uses react.");
    expect([format.errorMessage(new Error("Gone")), format.errorMessage("x")]).toEqual([
      "Gone",
      "x",
    ]);
  });
});

describe("addresses", () => {
  it("lead to the line of the commit that was read", () => {
    const place = { path: "a dir/#1.ts", line: 4 };
    const gitlab = "https://git.example.test/";
    expect(codeUrl(shop, gitlab, place)).toBe(
      `https://git.example.test/acme/shop/-/blob/${shop.sha}/a%20dir/%231.ts#L4`,
    );
    expect(codeUrl(common, gitlab)).toBe(`https://github.com/acme/common/tree/${common.sha}`);
    // Nobody has read it, so there is no commit to show.
    expect(codeUrl({ ...common, sha: null }, gitlab, place)).toBe(repositoryUrl(common, gitlab));
  });

  it("are links only if a browser opens a page with them", () => {
    expect(webUrl("https://x.test/a")).toBe("https://x.test/a");
    expect([webUrl("javascript:alert(1)"), webUrl(null), webUrl("/a")]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(to.name({ kind: "endpoint", key: "/v1/{}" })).toBe(
      "/index/name?kind=endpoint&key=%2Fv1%2F%7B%7D",
    );
  });

  it("show the end of a long path", () => {
    expect(ending("src/a.ts")).toBe("src/a.ts");
    expect(ending("services/checkout/src/main/java/com/acme/checkout/Order.java")).toBe(
      "…/main/java/com/acme/checkout/Order.java",
    );
    expect(ending("a/" + "b".repeat(60) + ".ts")).toBe("…/" + "b".repeat(60) + ".ts");
  });
});

describe("what needs a look", () => {
  const now = Date.now();
  const titles = (change: (now: ReturnType<typeof overview>) => void) => {
    const look = overview();
    change(look);
    return attention(look, now).map(({ tone, title }) => `${tone}: ${title}`);
  };

  it("is nothing while all goes well, or while a part is not set up", () => {
    expect(titles(() => {})).toEqual([]);
    expect(titles((look) => Object.assign(look, { index: missing }))).toEqual([]);
    // Whoever stopped a run knows it, and one that goes on may still mend the last.
    const set = (more: object) => (look: ReturnType<typeof overview>) =>
      Object.assign(look.index.data!, more);
    expect(titles(set({ last: run({ outcome: "stopped", problem: "Stopped." }) }))).toEqual([]);
    const lost = { last: run({ outcome: "lost" }), asOf: ago(90 * HOUR) };
    expect(titles(set({ ...lost, running: run() }))).toEqual([]);
    expect(titles(set(lost)).length).toBe(2);
  });

  it("is not a repository that cannot be read, which only the index lists", () => {
    const last = run({ failed: 3 });
    expect(titles((look) => Object.assign(look.index.data!, { failing: 3, last }))).toEqual([]);
  });

  it("is an index that is old, or whose run had a problem", () => {
    expect(titles((look) => (look.index.data = index({ asOf: ago(50 * HOUR) })))).toEqual([
      "warn: The codebase index was last up to date 2 days ago",
    ]);
    expect(
      titles((look) => (look.index.data!.last = run({ outcome: "partly", problem: "No access." }))),
    ).toEqual(["bad: The last run of the codebase index had a problem"]);
  });

  it("is a line of reviews that does not move, and a group that is out of reach", () => {
    const blocked = [
      { provider: "gitlab" as const, name: "acme", problem: "no_access" as const },
      { provider: "github" as const, name: "big", problem: "unreachable" as const },
    ];
    expect(
      titles(({ reviews }) => {
        Object.assign(reviews.data!, { readySince: ago(15 * MINUTE), failed: 2 });
        reviews.data!.stages.ready = 3;
        reviews.data!.blocked = blocked.slice(1);
      }),
    ).toEqual([
      "bad: Auto review cannot get at big",
      "warn: Reviews wait longer than usual",
      "warn: Auto review gave up on 2 open requests",
    ]);
    expect(titles(({ reviews }) => (reviews.data!.blocked = blocked))).toEqual([
      "bad: Auto review cannot get at 2 of its 2 groups and repositories",
    ]);
  });

  it("is more failed answers than usual, and not a few", () => {
    const failing = (failed: number, before: number) =>
      titles(({ chats }) => {
        chats.data!.day = { ended: 40, failed, people: 3 };
        chats.data!.usual = { ended: 500, failed: before };
      });
    expect(failing(4, 0)).toEqual([]);
    expect(failing(8, 90)).toEqual([]);
    expect(failing(8, 10)).toEqual(["warn: More answers fail than usual"]);
  });

  it("is a chat that waits for a place or has lost its process", () => {
    expect(
      titles(({ chats }) =>
        Object.assign(chats.data!, { waiting: 1, waitingSince: ago(5 * MINUTE), lost: 2 }),
      ),
    ).toEqual(["bad: 2 chats lost their process", "warn: 1 chat waits for a free place"]);
  });
});

describe("a part that cannot be read", () => {
  it("has a title for each reason, and a command where one helps", () => {
    const problems = ["missing", "forbidden", "outdated", "unreachable", "slow"] as const;
    const notices = problems.map((problem) => noticeOf("index", problem, { schema: "code" }));
    expect(notices.map(({ command }) => command?.split("\n")[0])).toEqual([
      "pnpm codebase-index",
      'GRANT USAGE ON SCHEMA code TO "<user>";',
      "pnpm codebase-index",
      "pnpm dev",
      undefined,
    ]);
    expect(new Set(notices.map(({ title }) => title)).size).toBe(problems.length);
    // Nobody runs a command in a deployment. Only the owner of the tables needs one.
    const there = problems.map((problem) => noticeOf("index", problem, { deployed: true }));
    expect(there.map(({ command }) => !!command)).toEqual([false, true, false, false, false]);
    expect(new Set(there.map(({ title }) => title)).size).toBe(problems.length);
    expect(there[1]!.text).toContain("AF_CODEBASE_INDEX_READERS");
    expect(noticeOf("chats", "forbidden").text).toMatch(/^Let the owner/);
  });
});

describe("a chart", () => {
  it("has round numbers beside it, up to just above its highest bar", () => {
    expect([0, 1, 7, 130, 9500].map(ticksFor)).toEqual([
      [0, 1],
      [0, 1],
      [0, 5, 10],
      [0, 50, 100, 150],
      [0, 5000, 10_000],
    ]);
  });

  it("names a few days below it, and always the last", () => {
    expect(labelled(5)).toEqual([4, 3, 2, 1, 0]);
    expect(labelled(31)).toEqual([30, 23, 16, 9, 2]);
    expect(labelled(400).length).toBeLessThanOrEqual(7);
  });
});
