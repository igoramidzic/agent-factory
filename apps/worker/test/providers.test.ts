import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadEnv } from "@af/core";
import { describe, expect, it } from "vitest";
import { createSandboxProvider, createScmRegistry, pipelineConfig } from "../src/providers";

describe("worker configuration", () => {
  it("does not require GitLab credentials for plain git, and respects each host's write policy", () => {
    const env = loadEnv({ AF_SCM_GIT_MODE: "read-only" });
    const factory = createScmRegistry(env);
    expect(factory.get("git")).toMatchObject({ canWrite: false, opensPullRequests: false });
    expect(() => factory.get("gitlab")).toThrow(/GITLAB_TOKEN/);
    expect(() => factory.get("unknown")).toThrow(/Unknown SCM provider/);

    const personal = createScmRegistry(env, { gitlabToken: "requester-token" });
    expect(personal.get("gitlab")).toMatchObject({ canWrite: true, opensPullRequests: true });
    expect(personal.get("gitlab")).toBe(personal.get("gitlab"));
    expect(() => factory.get("gitlab")).toThrow(/GITLAB_TOKEN/);
  });

  it("blocks disabled providers even with credentials and honors local overrides", () => {
    const env = loadEnv({ AF_PROFILE: "local", GITLAB_TOKEN: "unused", AF_GITLAB_SIGNIN: "true" });
    expect(env.GITLAB_TOKEN).toBeUndefined();
    expect(env.AF_GITLAB_SIGNIN).toBe(false);
    expect(() => createScmRegistry(env, { gitlabToken: "personal" }).get("gitlab")).toThrow(
      /disabled/,
    );
    const alternate = createScmRegistry(
      loadEnv({
        AF_PROFILE: "local",
        AF_GITHUB_ENABLED: "false",
        AF_GITLAB_ENABLED: "true",
        GITLAB_TOKEN: "test",
      }),
    );
    expect(alternate.get("gitlab").opensPullRequests).toBe(true);
    expect(() => alternate.get("github")).toThrow(/disabled/);
    expect(loadEnv({ AF_GITHUB_ENABLED: "true" }).AF_GITHUB_ENABLED).toBe(false);
  });

  it("rejects invalid sandboxes instead of silently running on the host", () => {
    const local = loadEnv({ AF_PROFILE: "local", AF_SANDBOX_VOLUMES: "cache:/cache" });
    expect(createSandboxProvider(local, {}).id).toBe("docker");
    expect(() => createSandboxProvider({ ...local, AF_SANDBOX_PROVIDER: "process" })).toThrow(
      /AF_SANDBOX_VOLUMES/,
    );
    expect(() => createSandboxProvider({ ...local, AF_SANDBOX_PROVIDER: "typo" })).toThrow(
      /Unknown sandbox provider/,
    );
    expect(createSandboxProvider(loadEnv({ AF_SANDBOX_PROVIDER: "process" }), {})).toMatchObject({
      id: "process",
      ignoresImages: true,
    });
  });

  it("keeps factories in separate database schemas out of each other's sandbox sweeps", async () => {
    const dir = await mkdtemp(join(tmpdir(), "af-runtime-"));
    try {
      // A container runtime that lists nothing and records the filter it was given.
      const runtime = join(dir, "runtime");
      const seen = join(dir, "seen");
      await writeFile(runtime, `#!/bin/sh\necho "$*" >> "${seen}"\n`);
      await chmod(runtime, 0o755);
      const sweptBy = async (schema?: string) => {
        await rm(seen, { force: true });
        const env = loadEnv({
          AF_PROFILE: "local",
          AF_SANDBOX_RUNTIME: runtime,
          ...(schema && { AF_DB_SCHEMA: schema }),
        });
        await createSandboxProvider(env, {}).cleanup(0);
        return (await readFile(seen, "utf8")).match(/label=(\S+)/)?.[1];
      };
      // The default stays as it was, so existing deployments keep sweeping their own.
      expect(await sweptBy()).toBe("agent-factory=1");
      expect(await sweptBy("af_main")).toBe("agent-factory=af_main");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps inline worker credentials out of the sandbox even when host values are absent", () => {
    const env = loadEnv({ AF_SANDBOX_ENV: "LANG=C,AF_RUNNER_TOKEN=test-only" });
    expect(() => createSandboxProvider(env, {})).toThrow(/AF_RUNNER_TOKEN/);
  });

  it("keeps Jira credentials out of task commands", () => {
    const env = loadEnv({ AF_SANDBOX_ENV: "AF_JIRA_CLIENT_SECRET=test-only" });
    expect(() => createSandboxProvider(env, {})).toThrow(/AF_JIRA_CLIENT_SECRET/);
  });

  it("honors local verification and model overrides", () => {
    const env = loadEnv({
      AF_PROFILE: "local",
      AF_AUTHOR_MODEL: "google:author",
      AF_REVIEWER_MODEL: "vertex:reviewer",
      AF_VERIFY_TIMEOUT_SECONDS: "20",
      AF_VERIFY_BASELINE: "off",
      AF_VERIFY_PARALLEL: "true",
      AF_TICKET_PATTERN: "ABC-\\d+",
    });
    expect(pipelineConfig(env)).toMatchObject({
      authorModel: "google:author",
      reviewerModel: "vertex:reviewer",
      verifyTimeoutMs: 20_000,
      baseline: "off",
      parallelChecks: true,
      ticketPattern: "ABC-\\d+",
    });
  });
});

it("reserves the GitHub CLI for a local user and keeps tokens on the host", () => {
  expect(() => createScmRegistry(loadEnv({})).get("github")).toThrow(/local/);
  const local = loadEnv({ AF_PROFILE: "local", AF_SCM_GIT_MODE: "read-only" });
  expect(createScmRegistry(local).get("github")).toMatchObject({
    canWrite: false,
    opensPullRequests: true,
  });
  for (const key of ["GH_TOKEN", "GITHUB_TOKEN"]) {
    expect(() => createSandboxProvider({ ...local, AF_SANDBOX_ENV: key + "=secret" }, {})).toThrow(
      key,
    );
  }
});
