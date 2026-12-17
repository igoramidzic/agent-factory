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

  it("keeps inline worker credentials out of the sandbox even when host values are absent", () => {
    const env = loadEnv({ AF_SANDBOX_ENV: "LANG=C,AF_RUNNER_TOKEN=test-only" });
    expect(() => createSandboxProvider(env, {})).toThrow(/AF_RUNNER_TOKEN/);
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
