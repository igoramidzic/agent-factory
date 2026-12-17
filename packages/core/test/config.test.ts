import { describe, expect, it } from "vitest";
import { PROFILES, loadEnv, parseFactoryConfig } from "../src/config";

describe("profiles", () => {
  it("defaults to the cloud setup: tokens, the model API, GitLab", () => {
    const env = loadEnv({});
    expect(env).toMatchObject({
      AF_PROFILE: "cloud",
      AF_AUTH_PROVIDER: "token",
      AF_SANDBOX_PROVIDER: "docker",
      AF_SANDBOX_RUNTIME: "docker",
      AF_SANDBOX_IMAGE: "node:24-bookworm",
    });
    expect(PROFILES.cloud).toEqual({});
  });

  it("the local profile uses Podman with no sign-in", () => {
    expect(loadEnv({ AF_PROFILE: "local" })).toMatchObject({
      AF_PROFILE: "local",
      AF_AUTH_PROVIDER: "local",
      AF_TITLE_MODEL: "off",
      AF_SANDBOX_PROVIDER: "docker",
      AF_SANDBOX_RUNTIME: "podman",
      AF_SANDBOX_IMAGE: "agent-factory-sandbox:latest",
    });
  });

  it.each(["cloud", "local"])("configures retention on the %s profile", (AF_PROFILE) => {
    expect(loadEnv({ AF_PROFILE })).toMatchObject({
      AF_RUNNER_IDLE_SECONDS: 300,
      AF_RUNNER_MAX_WARM: 2,
    });
    expect(
      loadEnv({ AF_PROFILE, AF_RUNNER_IDLE_SECONDS: "0", AF_RUNNER_MAX_WARM: "1" }),
    ).toMatchObject({ AF_RUNNER_IDLE_SECONDS: 0, AF_RUNNER_MAX_WARM: 1 });
    expect(() => loadEnv({ AF_PROFILE, AF_RUNNER_IDLE_SECONDS: "-1" })).toThrow();
  });

  it("a variable set by hand wins over the profile", () => {
    const env = loadEnv({
      AF_PROFILE: "local",
      AF_SANDBOX_RUNTIME: "docker",
      AF_TITLE_MODEL: "vertex:fast",
    });
    expect(env.AF_TITLE_MODEL).toBe("vertex:fast");
    expect(env.AF_SANDBOX_RUNTIME).toBe("docker");
    expect(env.AF_AUTH_PROVIDER).toBe("local");
  });

  it("an empty variable counts as unset", () => {
    expect(loadEnv({ AF_PROFILE: "", AF_AUTH_PROVIDER: "" }).AF_AUTH_PROVIDER).toBe("token");
    expect(loadEnv({ AF_PROFILE: "local", AF_AUTH_PROVIDER: "" }).AF_AUTH_PROVIDER).toBe("local");
  });

  it("rejects retired settings without printing their contents or changing providers silently", () => {
    for (const AF_PROFILE of ["cloud", "local"]) {
      expect(() => loadEnv({ AF_PROFILE, AF_AGENT_ENV: "TOKEN=secret" })).toThrow(
        /^Remove retired AF_AGENT_.*docs\/pi-sdk\.md\.$/,
      );
      expect(() => loadEnv({ AF_PROFILE, AF_AGENT_ENGINE: "cli" })).toThrow(/retired/);
    }
  });

  it("refuses a profile it does not know", () => {
    expect(() => loadEnv({ AF_PROFILE: "laptop" })).toThrow();
  });
});

describe("catalog", () => {
  const catalog = (extra = "") =>
    parseFactoryConfig(
      `${extra}tlas:\n  - key: APP\n    name: App\n    repos:\n      - name: app\n        slug: acme/app\n  - key: KEY\n    name: Key\n    scmProvider: git\n`,
    );

  it("puts TLAs on GitLab unless the catalog says otherwise", () => {
    expect(catalog().defaults.scmProvider).toBe("gitlab");
    expect(catalog().tlas[0]?.scmProvider).toBeUndefined();
  });

  it("lets one TLA push plain git branches while the others open pull requests", () => {
    expect(catalog().tlas[1]?.scmProvider).toBe("git");
  });

  it("can put every TLA on plain git", () => {
    expect(catalog("defaults:\n  scmProvider: git\n").defaults.scmProvider).toBe("git");
  });
});
