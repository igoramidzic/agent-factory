import { openGitLabRepository } from "@af/scm-gitlab";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gitlabHost } from "../src/gitlab";
import { gitlabPace, NOTES_A_MINUTE, RateLimitedError } from "../src/pace";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const limited = (after?: string) =>
  Response.json(
    { message: "Too many requests" },
    { status: 429, ...(after !== undefined && { headers: { "Retry-After": after } }) },
  );
const note = () => Response.json({ id: 1 });
const start = Date.parse("2026-12-28T10:00:00Z");

/** The account that reviews, on a GitLab that gives these answers first and then takes all. */
function setup(...answers: Response[]) {
  vi.setSystemTime(start);
  const sent: { call: string; at: number }[] = [];
  const send = vi.fn<typeof fetch>((url, init) => {
    const path = (url as string).replace(/^.*(?:merge_requests|repository)/, "");
    sent.push({ call: `${init?.method} ${path}`, at: Date.now() - start });
    init?.signal?.throwIfAborted();
    const usual = path.includes("/versions") ? Response.json([]) : note();
    return Promise.resolve(answers.shift() ?? usual);
  });
  const options = {
    url: "https://code.test",
    token: "personal",
    fetch: send,
    attempt: gitlabPace(),
  };
  const host = gitlabHost(options, "pay/ledger");
  const stop = new AbortController();
  return { host, options, sent, stop, signal: stop.signal };
}

describe("the pace of calls to GitLab", () => {
  it("waits as long as GitLab asks, and then makes the call again", async () => {
    const { host, sent, signal } = setup(limited("90"));
    const written = host.summarize(7, null, "Fine.", signal);
    await vi.advanceTimersByTimeAsync(89_999);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await written).toBe("1");
    expect(sent.map(({ at }) => at)).toEqual([0, 90_000]);
  });

  it("waits a minute when GitLab does not say how long", async () => {
    for (const after of [undefined, "soon"]) {
      const { host, sent, signal } = setup(limited(after));
      const written = host.summarize(7, null, "Fine.", signal);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await written).toBe("1");
      expect(sent.map(({ at }) => at)).toEqual([0, 60_000]);
    }
  });

  it("holds the other reads back as well, but no comments, which have a limit of their own", async () => {
    const { host, sent, signal } = setup(limited("30"));
    const reads = [host.pushedAt(7, "a", signal), host.pushedAt(8, "a", signal)];
    // The second one was on its way already. A third one waits.
    await vi.advanceTimersByTimeAsync(0);
    reads.push(host.pushedAt(9, "a", signal));
    await host.summarize(7, null, "Fine.", signal);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(sent.map(({ call }) => call.split("?")[0])).toEqual([
      "GET /7/versions",
      "GET /8/versions",
      "POST /7/notes",
    ]);
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all(reads);
    expect(sent.slice(3).map(({ at }) => at)).toEqual([30_000, 30_000]);
  });

  it("reads code with a fresh time limit after the wait", async () => {
    const sha = "a".repeat(40);
    // A read of code may take 15 seconds, and the wait does not count.
    const { options, sent, signal } = setup(limited("40"), Response.json({ id: sha }));
    const limits = vi.spyOn(AbortSignal, "timeout");
    const opened = openGitLabRepository(options, "pay/ledger", sha, signal);
    await vi.advanceTimersByTimeAsync(40_000);
    expect((await opened).revision.sha).toBe(sha);
    expect(sent.map(({ at }) => at)).toEqual([0, 40_000]);
    expect(limits.mock.calls).toEqual([[15_000], [15_000]]);
    limits.mockRestore();
  });

  it("writes no more comments in a minute than GitLab takes", async () => {
    const { host, sent, signal } = setup();
    const all = Promise.all(
      Array.from({ length: NOTES_A_MINUTE + 2 }, (_, index) =>
        index % 2
          ? host.summarize(index, null, "Fine.", signal)
          : host.comment(index, null, "Broken.", signal).catch(() => undefined),
      ),
    );
    await vi.advanceTimersByTimeAsync(59_999);
    expect(sent).toHaveLength(NOTES_A_MINUTE);
    // Writing over the summary that is there is no new comment.
    await host.summarize(7, "1", "Fine.", signal);
    expect(sent).toHaveLength(NOTES_A_MINUTE + 1);
    await vi.advanceTimersByTimeAsync(1);
    await all;
    expect(sent).toHaveLength(NOTES_A_MINUTE + 3);
  });

  it("does not hold a review for a long wait, and asks GitLab nothing meanwhile", async () => {
    const { host, sent, signal } = setup(limited("3600"));
    const error = await host.summarize(7, null, "Fine.", signal).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimitedError);
    expect((error as RateLimitedError).seconds).toBe(3600);
    await expect(host.summarize(8, null, "Fine.", signal)).rejects.toThrow(RateLimitedError);
    expect(sent).toHaveLength(1);
  });

  it("stops waiting with its caller", async () => {
    const { host, sent, stop, signal } = setup(limited("60"));
    const written = host.summarize(7, null, "Fine.", signal).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1000);
    stop.abort();
    expect(await written).toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sent).toHaveLength(1);
  });
});
