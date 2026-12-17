import { loadEnv, RUNNER_GRANT_HEADER, RUNNER_TOKEN_HEADER } from "@af/core";
import { expect, it } from "vitest";
import { runnerCredentials } from "../src/runner-credentials";
import { RemoteStore } from "../src/remote-store";

const base = {
  AF_WORKER_MODE: "once",
  CLOUD_RUN_EXECUTION: "job-123",
  AF_STORE_URL: "https://factory.example/prefix",
  AF_RUNNER_AUDIENCE: "https://service.run.app",
  AF_RUNNER_GRANT: "a".repeat(43),
};

it("rejects database access, insecure transport and service credentials in a Cloud Run execution", () => {
  for (const extra of [
    { AF_STORE_URL: "" },
    { AF_STORE_URL: "http://factory.example" },
    { AF_WORKER_MODE: "run" },
    { AF_DB_USER: "factory" },
    { GITLAB_TOKEN: "shared" },
    { PGPASSWORD: "secret" },
    { DATABASE_URL: "postgres://unwanted" },
    { AF_SECRET_KEY: "a".repeat(32) },
    { AF_RUNNER_TOKEN: "a".repeat(32) },
    { AF_RUNNER_AUDIENCE: "" },
  ]) {
    const source = { ...base, ...extra };
    expect(() => runnerCredentials(loadEnv(source), source)).toThrow();
  }
  const source: NodeJS.ProcessEnv = { ...base };
  expect(runnerCredentials(loadEnv(source), source).grant).toBe(base.AF_RUNNER_GRANT);
  expect(source.AF_RUNNER_GRANT).toBeUndefined();
});

it("keeps the Cloud Run invocation token separate from runner identity and assignment", async () => {
  const store = new RemoteStore({
    url: base.AF_STORE_URL,
    workerId: "label",
    grant: base.AF_RUNNER_GRANT,
    token: async () => "identity",
    invocationToken: async () => "invoke",
    fetch: async (_, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get(RUNNER_GRANT_HEADER)).toBe(base.AF_RUNNER_GRANT);
      expect(headers.get(RUNNER_TOKEN_HEADER)).toBe("identity");
      expect(headers.get("X-Serverless-Authorization")).toBe("Bearer invoke");
      expect(init?.redirect).toBe("manual");
      expect(init?.body).not.toContain(base.AF_RUNNER_GRANT);
      return Response.json({ result: null });
    },
  });
  expect(await store.claimNextTask("", 1000)).toBeNull();
});
