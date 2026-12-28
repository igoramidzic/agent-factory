import { IndexStore } from "@af/codebase-index";
import { hasTestDatabase } from "@af/db/testing";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  cloudRunJob,
  Failed,
  type AdminParts,
  type AppInfo,
  type StartedRun,
  type StartJob,
} from "../src";
import { adminOn, databaseWith } from "../src/testing";

const JOB = "projects/acme/locations/us-east4/jobs/index";
const token = async () => "ya29.secret";

describe("the job on Cloud Run", () => {
  const asked = (answer: () => Response | Promise<Response>) => {
    const fetch = vi.fn(async (_url: unknown, _init?: RequestInit) => answer());
    return { fetch, start: cloudRunJob({ job: JOB, token, fetch }) };
  };

  it("is started as it is, or with settings on top of its own", async () => {
    const log = "https://console.example.test/logs";
    const { fetch, start } = asked(() => Response.json({ name: "op", metadata: { logUri: log } }));
    expect(await start({})).toBe(log);
    await start({ AF_X: "1" });
    const [plain, more] = fetch.mock.calls;
    expect(plain![0]).toBe(`https://run.googleapis.com/v2/${JOB}:run`);
    expect(plain![1]).toMatchObject({
      method: "POST",
      body: "{}",
      headers: { authorization: "Bearer ya29.secret" },
    });
    expect(JSON.parse(more![1]!.body as string)).toEqual({
      overrides: { containerOverrides: [{ env: [{ name: "AF_X", value: "1" }] }] },
    });
  });

  it.each(["no JSON", "{}", '{"metadata":{"logUri":"javascript:alert(1)"}}'])(
    "was started, although nobody knows where its log is: %s",
    async (body) => expect(await asked(() => new Response(body)).start({})).toBeNull(),
  );

  it.each([
    [403, {}, /may not start the job\. .* the role Cloud Run Invoker on the job/],
    [403, { AF_X: "1" }, /may not reset the index\. .*Cloud Run Jobs Executor With Overrides/],
    [404, {}, /no such job\. AF_CODEBASE_INDEX_JOB/],
    [500, {}, /did not start the job \(500\)/],
  ])("says what is wrong when it answers %i to %o", async (status, settings, message) => {
    const { start } = asked(() => new Response("internal details", { status }));
    const error = await start(settings).catch((error: unknown) => error as Failed);
    expect(error).toBeInstanceOf(Failed);
    expect((error as Failed).message).toMatch(message);
    // Only the log has what Google said.
    expect((error as Failed).message).not.toContain("internal details");
    expect((error as Failed).said).toContain("internal details");
  });

  it("may be out of reach", async () => {
    const { start } = asked(() => Promise.reject(new Error("tunnel refused")));
    await expect(start({})).rejects.toMatchObject({
      message: expect.stringContaining("could not be asked") as string,
      said: expect.stringContaining("tunnel refused") as string,
    });
  });
});

describe.skipIf(!hasTestDatabase)("a run that is started in a deployment", () => {
  afterEach(() => void vi.useRealTimers());

  async function setup({
    tables = true,
    ...runs
  }: Pick<AdminParts, "startJob" | "who"> & { tables?: boolean } = {}) {
    const { databaseUrl, pools, close } = await databaseWith(...(tables ? ["index" as const] : []));
    const startJob = vi.fn(async (_settings: Record<string, string>) => "https://logs.test/1");
    const who = () => ({ id: "u1", name: "Ada" });
    const admin = adminOn(databaseUrl, { startJob, who, ...runs });
    onTestFinished(async () => {
      await admin.close();
      await close();
    });
    return {
      admin,
      startJob,
      store: new IndexStore(pools.index),
      start: (reset = false) => admin.ask("/index/start", { reset }),
      pending: () => admin.get<StartedRun | null>("/index/start"),
    };
  }

  it("is shown until the index knows of it, and then nothing else can start", async () => {
    const { admin, start, pending, startJob, store } = await setup();
    await store.startRun();
    expect((await admin.get<AppInfo>("/app")).startsRuns).toBe(true);
    expect(await pending()).toBeNull();
    const other = {
      status: 409,
      body: { message: expect.stringMatching(/in progress/) as string },
    };
    expect(await start()).toEqual(other);
    await store.saveRun("1", 1, { ...counts }, { finished: true });

    const run = { by: "Ada", reset: false, log: "https://logs.test/1", late: false };
    expect(await start()).toMatchObject({ status: 202, body: run });
    expect(startJob).toHaveBeenCalledExactlyOnceWith({});
    expect(await pending()).toMatchObject(run);
    expect(await start(true)).toMatchObject({
      status: 409,
      body: { message: "Ada has just started a run. Wait until it has ended." },
    });
    await store.startRun();
    expect(await pending()).toBeNull();
    expect(await start()).toEqual(other);
    expect(startJob).toHaveBeenCalledOnce();
  });

  it("resets the index by the time of the database", async () => {
    const { start, startJob } = await setup();
    expect(await start(true)).toMatchObject({ status: 202, body: { reset: true } });
    const { AF_CODEBASE_INDEX_RESET_BEFORE: before } = startJob.mock.calls[0]![0];
    expect(Math.abs(Date.parse(before!) - Date.now())).toBeLessThan(60_000);
  });

  it("can be the first one, which makes the tables", async () => {
    const { start, pending } = await setup({ tables: false });
    expect((await start()).status).toBe(202);
    expect(await pending()).toMatchObject({ by: "Ada" });
  });

  it("is late when it says nothing for minutes, and another one may be started", async () => {
    const { start, pending } = await setup();
    await start();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 4 * 60_000 });
    expect(await pending()).toMatchObject({ late: true });
    expect((await start()).status).toBe(202);
  });

  it("is asked for once when two people do it at the same time", async () => {
    const { start, startJob } = await setup();
    const all = await Promise.all([start(), start(true)]);
    expect(all.map(({ status }) => status).sort()).toEqual([202, 409]);
    expect(startJob).toHaveBeenCalledOnce();
  });

  it("says why it could not start, and can be tried again", async () => {
    const startJob = vi
      .fn<StartJob>()
      .mockRejectedValueOnce(new Failed("It may not.", "403"))
      .mockResolvedValue(null);
    const { start, pending } = await setup({ startJob });
    expect(await start()).toEqual({ status: 502, body: { message: "It may not." } });
    expect(await pending()).toBeNull();
    expect((await start()).status).toBe(202);
  });

  it("needs to be told whether it resets the index", async () => {
    const { admin, startJob } = await setup();
    for (const body of [{}, { reset: "yes" }, { reset: false, job: "another" }])
      expect((await admin.ask("/index/start", body)).status).toBe(400);
    expect(startJob).not.toHaveBeenCalled();
  });
});

const counts = { listed: 0, read: 0, failed: 0, removed: 0, summarized: 0, problem: null };
