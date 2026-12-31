import { afterEach, describe, expect, it, vi } from "vitest";
import { dataRefusal, refusal } from "../src/server/guard";
import { adminOn } from "./server";

const why = (headers: Record<string, string>, publicUrl?: string) =>
  refusal(headers, publicUrl) ?? dataRefusal(headers);

describe("the way into the app", () => {
  it("is open to its own pages, by each name of this machine", () => {
    for (const host of ["localhost:8100", "127.0.0.1:8100", "[::1]:8100", "LocalHost"]) {
      expect(why({ host })).toBeUndefined();
      expect(
        why({ host, origin: "http://" + host.toLowerCase(), "sec-fetch-site": "same-origin" }),
      ).toBeUndefined();
    }
    // The usual port is not named by every browser.
    expect(why({ host: "localhost", origin: "http://localhost:80" })).toBeUndefined();
  });

  it("is closed to the page of another website", () => {
    const refused = "Requests from other websites are refused.";
    const host = "localhost:8100";
    for (const origin of [
      "https://evil.test",
      "http://localhost:5173",
      "http://localhost.evil.test:8100",
      "null",
      "",
    ])
      expect(why({ host, origin })).toBe(refused);
    // Browsers send no origin with a picture or a script, but say where it was asked for.
    for (const site of ["cross-site", "same-site"])
      expect(why({ host, "sec-fetch-site": site })).toBe(refused);
  });

  it("is closed to a name that only leads here", () => {
    for (const host of ["evil.test", "evil.test:8100", "localhost.evil.test", "127.0.0.2", ""])
      expect(why({ host, origin: "http://" + host })).toContain("AF_ADMIN_URL");
    expect(why({})).toContain("AF_ADMIN_URL");
    const own = "https://admin.example.test";
    expect(why({ host: "admin.example.test", origin: own }, own)).toBeUndefined();
    expect(why({ host: "other.example.test" }, own)).toContain("AF_ADMIN_URL");
  });

  it("lets a link elsewhere lead to a page, and not to what the page asks for", () => {
    const headers = { host: "localhost:8100", "sec-fetch-site": "cross-site" };
    expect(refusal(headers)).toBeUndefined();
    expect(dataRefusal(headers)).toBeDefined();
  });
});

describe("every address", () => {
  // Nothing listens there: whoever is refused does not get as far as the database.
  const admin = adminOn("postgres://af:secret@localhost:1/none");
  const start = vi.spyOn(admin.job, "start");
  const stop = vi.spyOn(admin.job, "stop");
  afterEach(() => vi.clearAllMocks());

  it.each([
    ["another website", { origin: "https://evil.test" }],
    ["a page without an origin", { origin: "null" }],
    ["another app on this machine", { origin: "http://localhost:5173" }],
    ["a name that only leads here", { host: "evil.test", origin: "http://evil.test" }],
    ["a page that hides its origin", { "sec-fetch-site": "cross-site" }],
  ])("refuses %s, above all for starting and stopping a run", async (_, headers) => {
    const asked = { headers: { host: "localhost:8100", ...headers }, payload: { dropping: 1e6 } };
    for (const url of ["/api/index/job", "/api/index/job/stop"])
      expect((await admin.app.inject({ method: "POST", url, ...asked })).statusCode).toBe(403);
    for (const url of ["/api/app", "/api/overview", "/api/index/job", "/api/nothing"])
      expect((await admin.app.inject({ url, headers: asked.headers })).statusCode).toBe(403);
    expect(start).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  });

  it("refuses another website however it writes the address", async () => {
    const headers = { host: "localhost:8100", "sec-fetch-site": "cross-site" };
    for (const url of ["/api/app", "/%61pi/app", "/ap%69/app"])
      expect([url, (await admin.app.inject({ url, headers })).statusCode]).toEqual([url, 403]);
  });

  it("refuses what a form of another website can send", async () => {
    for (const type of ["text/plain", "application/x-www-form-urlencoded", undefined]) {
      const { statusCode } = await admin.app.inject({
        method: "POST",
        url: "/api/index/job/stop",
        headers: type ? { "content-type": type } : {},
        payload: '{"dropping":0}',
      });
      expect(statusCode).toBe(415);
    }
    expect(stop).not.toHaveBeenCalled();
  });

  it("tells a page where the data is, and not how to get in", async () => {
    const { headers, body } = await admin.app.inject({ url: "/api/app" });
    expect(JSON.parse(body)).toEqual({
      database: { name: "none", host: "localhost" },
      schemas: {
        index: "codebase_index",
        reviews: "auto_review",
        chats: "public",
        evaluator: "chat_evaluator",
      },
      gitlabUrl: "https://gitlab.com",
      deployed: false,
      startsRuns: false,
      evaluator: true,
    });
    expect(headers).toMatchObject({
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    });
  });

  it("says what is wrong with a question", async () => {
    expect(await admin.ask("/nothing")).toEqual({
      status: 404,
      body: { message: "There is no such address." },
    });
    for (const path of [
      "/index/repositories/abc",
      "/index/repositories/1/names?role=both",
      "/index/repositories?skip=-1",
      "/index/name?kind=package",
      "/index/answer?tool=drop",
      "/reviews/1",
      "/chats/usage?zone=Mars/Olympus",
      "/chats/usage?last=0",
      "/chats/failures?last=32",
      "/chats/adoption?unit=month",
      "/reviews/usage?unit=month",
      "/reviews/failures?zone=Mars/Olympus",
    ])
      expect([path, (await admin.ask(path)).status]).toEqual([path, 400]);
    expect((await admin.ask("/index/job", { dropping: "all" })).status).toBe(400);
    expect(start).not.toHaveBeenCalled();
  });
});
