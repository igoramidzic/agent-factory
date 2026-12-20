import { expect, it } from "vitest";
import { readJobExcerpt, reviewCi, type HeadPipeline } from "../src/review-ci";
import { ScmError } from "../src/api";

const url = "https://example.test/gitlab";
const sha = "a".repeat(40);
const pin = {
  project: 8,
  iid: 5,
  head: sha,
  base: sha,
  start: sha,
  version: 3,
  source: "feature",
  target: "main",
  state: "opened",
};
const pipeline: HeadPipeline = {
  id: 11,
  project_id: 8,
  sha,
  ref: "feature",
  status: "failed",
  source: "push",
};
const ref = { kind: "job", pipeline: 11, job: 1 } as const;
const read = (response: Response) =>
  readJobExcerpt(
    {
      url,
      token: "local-account",
      fetch: async (u, o) => {
        expect(u).toBe(url + "/api/v4/projects/8/jobs/1/trace");
        expect(o).toMatchObject({
          method: "GET",
          redirect: "error",
          headers: { Authorization: "Bearer local-account" },
        });
        expect(o?.signal).toBeInstanceOf(AbortSignal);
        return response;
      },
    },
    8,
    ref,
    sha,
  );

it("keeps only bounded diagnostic lines after control and credential filtering", async () => {
  const log = [
    "env",
    "password=foo",
    "$ export CI_TOKEN=sensitive",
    "$ pnpm run check",
    "Error: Bearer abc",
    "Error: glpat-sentinel",
    "Error: local-account",
    "Error: socks://user:pass@host",
    "Error: CI_TOKEN=masked",
    "Error: GH\u001b[31mP_sentinel_secret",
    "Error: " + "a".repeat(9000),
    "error: 1234\u202E",
    "error: \u000bthing",
    ...Array.from(
      { length: 14 },
      (_, i) => "\u001b[31mAssertionError: wrong total " + i + "\u001b[0m",
    ),
  ].join("\n");
  const trace = await read(new Response(log));
  expect(trace.lines).toHaveLength(12);
  expect(trace.lines[0]).toEqual({ number: 4, text: "$ pnpm run check" });
  expect(trace.lines[1]).toMatchObject({ text: "AssertionError: wrong total 3" });
  expect(trace.lines[11]).toMatchObject({ text: "AssertionError: wrong total 13" });
  expect(JSON.stringify(trace)).not.toMatch(/pass|secret|env|sentinel|masked|account|token/i);
});
it("discards uncertain, non-text, oversize and secret-only responses", async () => {
  for (const response of [
    new Response("Error: glpat-sentinel\npassword=BAD\nError: secret-value"),
    new Response("Error: bad\n-----BEGIN OPENSSH PRIVATE KEY-----"),
    new Response("Error: bad\n\0"),
    new Response("Error: " + " ".repeat(512 * 1024)),
    new Response("Error: 1", { headers: { "Content-Length": "540000" } }),
    new Response("Error: 1", { headers: { "Content-Type": "text/html" } }),
    new Response("Error: 1", { status: 206 }),
    new Response("Error: denied", { status: 403 }),
  ])
    await expect(read(response)).rejects.toMatchObject({ status: 422 });
  for (const status of [401, 429])
    await expect(read(new Response("private", { status }))).rejects.toMatchObject({ status });
  await expect(
    read(new Response(new Uint8Array([0xc3]), { headers: { "Content-Type": "text/plain" } })),
  ).rejects.toThrow();
});
it("bounds pages, rejects unverifiable runs and treats access loss separately", async () => {
  let page = 0;
  const get = async <T>() => ({
    data: [
      {
        id: ++page,
        pipeline,
        commit: { id: sha },
        name: "token=sensitive",
        stage: "build",
        status: "?",
        allow_failure: true,
      },
    ] as T,
    more: true,
  });
  expect(await reviewCi(get, url, pin, pipeline, true)).toMatchObject({
    partial: true,
    jobs: [
      { id: 1, status: "unknown", name: "[protected]", duration: null, optional: true },
      { id: 2 },
      { id: 3 },
    ],
  });
  for (const change of [{ ref: "other" }, { tag: true }, { id: -1 }])
    expect((await reviewCi(get, url, pin, { ...pipeline, ...change }, true)).kind).toBe(
      "unsupported",
    );
  expect(page).toBe(3);
  const merge = { ...pipeline, ref: "refs/merge-requests/5/merge", source: "merge_request_event" };
  const wrong = async <T>() => ({ data: { id: sha, parent_ids: [] } as T, more: false });
  expect((await reviewCi(wrong, url, pin, merge, true)).kind).toBe("outdated");
  const unavailable = async () => {
    throw new ScmError("denied", 404);
  };
  expect((await reviewCi(unavailable, url, pin, merge, true)).kind).toBe("unsupported");
  const rate = async () => {
    throw new ScmError("rate", 429);
  };
  await expect(reviewCi(rate, url, pin, pipeline, true)).rejects.toMatchObject({ status: 429 });
});
