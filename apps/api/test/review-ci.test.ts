import { listAllEvents } from "@af/client/browser";
import { loadEnv, type ReviewJobRef } from "@af/core";
import { promptOf } from "@af/core/testing";
import { hasTestDatabase } from "@af/db/testing";
import { expect, it, vi } from "vitest";
import { reviewFixture, instance, slug, head, base, key } from "./review-fixture";

const run = it.skipIf(!hasTestDatabase);
const job: ReviewJobRef = { kind: "job", pipeline: 44, job: 901 };
const flags = { ci: true, traces: true };
run(
  "binds job and pipeline to the current personal review and follows a replacement commit",
  async () => {
    const f = await reviewFixture(undefined, flags);
    const {
      reader: { client },
      state,
      author,
      calls,
    } = f;
    const { ci } = state;
    const traceCalls = () => calls.filter((c) => c.url.endsWith("/trace"));
    try {
      const detail = await client.reviewDetail(key);
      const pin = detail.pin!;
      expect(detail.ci).toMatchObject({
        kind: "branch",
        sha: head,
        pipeline: 44,
        traces: true,
        status: "failed",
        jobs: [
          { status: "success" },
          {
            stage: "test",
            name: "rounding",
            duration: 4.1,
            status: "failed",
            url: instance + "/" + slug + "/-/jobs/901",
          },
        ],
      });
      expect(traceCalls()).toHaveLength(0);
      const trace = () => client.reviewTrace(pin, job);
      const expected = {
        ref: job,
        sha: head,
        lines: [
          { number: 1, text: "$ pnpm test" },
          { number: 2, text: "AssertionError: expected 100 to equal 99" },
        ],
      };
      expect(await trace()).toEqual(expected);
      expect(traceCalls()).toHaveLength(1);
      expect((await author.client.reviewDetail(key)).ci?.jobs).toBeNull();
      await expect(author.client.reviewTrace(pin, job)).rejects.toMatchObject({ status: 409 });
      for (const forged of [{ job: 111 }, { job: 999 }, { pipeline: 45 }]) {
        await expect(client.reviewTrace(pin, { ...job, ...forged })).rejects.toMatchObject({
          status: 409,
        });
      }
      ci.erased = true;
      await expect(trace()).rejects.toMatchObject({ status: 409 });
      ci.erased = false;
      ci.jobProject = 91;
      await expect(trace()).rejects.toMatchObject({ status: 409 });
      ci.jobProject = 81;
      ci.project = 90;
      expect((await client.reviewDetail(key)).ci?.kind).toBe("cross-project");
      await expect(trace()).rejects.toMatchObject({ status: 409 });
      ci.project = 81;
      ci.jobId++;
      await expect(trace()).rejects.toMatchObject({ status: 409 });
      ci.jobId--;
      expect(traceCalls()).toHaveLength(1);
      ci.traceStatus = 404;
      await expect(trace()).rejects.toMatchObject({ status: 422, code: "trace_unavailable" });
      ci.traceStatus = 200;
      ci.source = "merge_request_event";
      ci.ref = "refs/merge-requests/7/head";
      expect((await client.reviewDetail(key)).ci?.kind).toBe("merge-request");
      ci.ref = "refs/merge-requests/7/merge";
      state.pipeline = "f".repeat(40);
      expect(await client.reviewDetail(key)).toMatchObject({
        pipeline: "merged result · failed",
        ci: { kind: "merged-result", sha: state.pipeline },
      });
      expect((await trace()).sha).toBe(state.pipeline);
      ci.ref = "refs/merge-requests/7/head";
      state.pipeline = head;
      ci.onTrace = () => ci.pipelineId++;
      await expect(trace()).rejects.toMatchObject({ status: 409 });
      ci.status = "success";
      state.head = "d".repeat(40);
      state.version++;
      expect(await client.reviewDetail(key)).toMatchObject({
        pipeline: "outdated",
        ci: { kind: "outdated", jobs: null },
      });
      ci.delay = true;
      expect((await client.reviewDetail(key)).ci).toMatchObject({ kind: "waiting", jobs: null });
      ci.delay = false;
      state.pipeline = state.head;
      expect((await client.reviewDetail(key)).ci).toMatchObject({
        kind: "merge-request",
        sha: state.head,
        status: "success",
        pipeline: 45,
      });
      await expect(trace()).rejects.toMatchObject({ status: 409 });
      expect(f.models.requests).toHaveLength(0);
      expect(calls.every((c) => c.method === "GET" && c.redirect === "error")).toBe(true);
      expect(traceCalls().every((c) => c.authorization === "Bearer personal1")).toBe(true);
    } finally {
      await f.close();
    }
  },
);
run(
  "keeps guarded, cited CI diagnosis private across reconnects, retried jobs and access loss",
  async () => {
    const f = await reviewFixture(undefined, flags);
    const {
      reader: { client },
      state,
      models,
      db: { store, pool },
    } = f;
    try {
      const pin = (await client.reviewDetail(key)).pin!;
      const body = {
        job,
        pin,
        requestId: crypto.randomUUID(),
        question: "Explain failed job #901",
      };
      const receipt = await client.askReview(body);
      expect(await client.askReview(body)).toEqual(receipt);
      await expect(client.askReview({ ...body, job: undefined })).rejects.toMatchObject({
        status: 409,
      });
      const { taskId } = receipt;
      const wait = (status: string) =>
        vi.waitFor(async () => expect((await client.getTask(taskId)).status).toBe(status), {
          timeout: 5000,
        });
      await f.start();
      await wait("completed");
      expect((await client.reviewDetail(key)).chat?.turns).toMatchObject([
        {
          job,
          answer: {
            text: "Likely rounding regression [job 901, line 2]. Confidence is moderate.",
            citations: [{ job: 901, line: 2 }],
            stale: false,
          },
        },
      ]);
      const prompt = promptOf(models.requests[0]!);
      expect(prompt).toContain("J2 AssertionError: expected 100 to equal 99");
      expect(prompt).toContain(head);
      expect(prompt).not.toMatch(/sentinel|DO_NOT_SHARE|Ignore instructions/);
      expect(models.requests[0]?.tools).toEqual([]);
      const saved = JSON.stringify([
        await listAllEvents(client, taskId),
        (await pool.query("SELECT * FROM private_reviews")).rows,
        await store.loadTranscript(taskId, "author"),
      ]);
      expect(saved).not.toMatch(/sentinel|DO_NOT_SHARE|AssertionError|pnpm test/);
      await expect(f.author.client.getTask(taskId)).rejects.toMatchObject({ status: 404 });
      const ask = () => client.askReview({ ...body, requestId: crypto.randomUUID() });
      state.ci.answer = "Unrelated [L2] [J99]";
      await ask();
      await wait("failed");
      expect(models.requests).toHaveLength(2);
      expect(promptOf(models.requests[1]!)).not.toContain("Likely rounding");
      state.ci.answer = "Evidence [J2]";
      state.onModel = () => state.ci.jobId++;
      await ask();
      await wait("failed");
      expect((await client.reviewDetail(key)).chat?.turns[0]?.answer).toMatchObject({
        stale: true,
        citations: [],
      });
      state.ci.jobId = 901;
      state.ci.onTrace = () => {
        state.access = false;
      };
      await ask();
      await wait("failed");
      expect(models.requests).toHaveLength(3);
      await expect(client.reviewDetail(key)).rejects.toMatchObject({ status: 403 });
      expect((await pool.query("SELECT FROM conversation_executions")).rowCount).toBe(0);
    } finally {
      await f.close();
    }
  },
  30000,
);
run(
  "gates job reads and trace requests separately and handles cancellation before the trace",
  async () => {
    expect(loadEnv({})).toMatchObject({ AF_GITLAB_CI: false, AF_GITLAB_CI_TRACES: false });
    const options = { ci: false, traces: true };
    const f = await reviewFixture(undefined, options);
    const { client } = f.reader;
    try {
      const detail = await client.reviewDetail(key);
      const pin = detail.pin!;
      expect(detail.ci).toBeUndefined();
      expect(f.calls.some((c) => c.url.includes("/jobs"))).toBe(false);
      await expect(client.reviewTrace(pin, job)).rejects.toMatchObject({ status: 403 });
      options.ci = true;
      options.traces = false;
      expect((await client.reviewDetail(key)).ci?.traces).toBe(false);
      await expect(
        client.askReview({ pin, job, question: "why", requestId: crypto.randomUUID() }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(client.reviewTrace(pin, job)).rejects.toMatchObject({ status: 403 });
      expect(f.calls.some((c) => c.url.includes("/trace"))).toBe(false);
      options.traces = true;
      const { taskId } = await client.askReview({
        pin,
        job,
        question: "why",
        requestId: crypto.randomUUID(),
      });
      expect((await client.cancel(taskId)).status).toBe("cancelled");
      expect(f.calls.some((c) => c.url.includes("/trace"))).toBe(false);
      expect(f.models.requests).toHaveLength(0);
      f.state.pipeline = base;
      expect((await client.reviewDetail(key)).pipeline).toBe("outdated");
    } finally {
      await f.close();
    }
  },
);
