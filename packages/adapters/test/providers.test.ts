import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadEnv } from "@af/core";
import { describe, expect, it } from "vitest";
import {
  createSandboxProvider,
  createScmRegistry,
  sandboxCommandEnv,
  sandboxNetworkNotice,
} from "../src/providers";

describe("service configuration", () => {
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
    expect(() => createSandboxProvider(loadEnv({ AF_SANDBOX_PROVIDER: "typo" }))).toThrow(
      /AF_SANDBOX_PROVIDER/,
    );
    expect(createSandboxProvider(loadEnv({ AF_SANDBOX_PROVIDER: "process" }), {})).toMatchObject({
      id: "process",
      ignoresImages: true,
    });
  });

  it("builds the Cloud Run provider with a template per toolchain, or the one named", () => {
    const cloudRun = { AF_SANDBOX_PROVIDER: "cloud-run" };
    expect(createSandboxProvider(loadEnv(cloudRun), {})).toMatchObject({
      id: "cloud-run",
      ignoresImages: false,
    });
    const named = { ...cloudRun, AF_SANDBOX_CLOUD_RUN_TEMPLATE: "workspace" };
    expect(createSandboxProvider(loadEnv(named), {})).toMatchObject({
      id: "cloud-run",
      ignoresImages: true,
    });
    expect(() =>
      createSandboxProvider(loadEnv({ ...named, AF_SANDBOX_VOLUMES: "cache:/cache" }), {}),
    ).toThrow(/template's image/);
    expect(() =>
      createSandboxProvider(loadEnv({ ...named, AF_SANDBOX_CLOUD_RUN_TEMPLATE: "--rootfs" }), {}),
    ).toThrow(/Invalid sandbox template/);
  });

  it("tells package managers to stay offline exactly where boxes have no network", () => {
    const config = (values: Record<string, string>) => {
      const env = loadEnv(values);
      return {
        offline: createSandboxProvider(env, {}).offline === true,
        env: sandboxCommandEnv(env, { PIP_RETRIES: "2" }),
      };
    };
    const cloudRun = { AF_SANDBOX_PROVIDER: "cloud-run" };
    const docker = { AF_SANDBOX_PROVIDER: "docker" };
    const offline = { npm_config_offline: "true", pnpm_config_offline: "true", PIP_RETRIES: "0" };
    expect(config(cloudRun)).toMatchObject({ offline: true, env: offline });
    expect(config({ ...docker, AF_SANDBOX_NETWORK: "none" })).toMatchObject({
      offline: true,
      env: offline,
    });
    for (const online of [
      { ...cloudRun, AF_SANDBOX_CLOUD_RUN_EGRESS: "true" },
      docker,
      { AF_SANDBOX_PROVIDER: "process" },
    ])
      expect(config(online)).toEqual({ offline: false, env: {} });
    // What the operator names wins.
    expect(config({ ...cloudRun, AF_SANDBOX_ENV: "PIP_RETRIES" }).env).toMatchObject({
      ...offline,
      PIP_RETRIES: "2",
    });
  });

  it("says at startup when boxes lack the network or the proxy the service has", () => {
    const notice = (values: Record<string, string>, source: Record<string, string> = {}) =>
      sandboxNetworkNotice(loadEnv({ AF_SANDBOX_PROVIDER: "cloud-run", ...values }), source);
    const proxy = { HTTPS_PROXY: "http://user:hidden@proxy.example.com:80" };
    const on = { AF_SANDBOX_CLOUD_RUN_EGRESS: "true" };
    expect(notice({}, proxy)).toMatch(/without network/);
    expect(notice(on, proxy)).toMatch(/proxy.*AF_SANDBOX_ENV/);
    expect(notice(on, proxy)).not.toContain("hidden");
    expect(notice({ ...on, AF_SANDBOX_ENV: "HTTPS_PROXY,NO_PROXY" }, proxy)).toBeUndefined();
    expect(notice(on)).toBeUndefined();
    expect(notice({ AF_SANDBOX_PROVIDER: "process" }, proxy)).toMatch(/AF_SANDBOX_ENV/);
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

  it("keeps inline service credentials out of the sandbox even when host values are absent", () => {
    const env = loadEnv({ AF_SANDBOX_ENV: "LANG=C,AF_RUNNER_TOKEN=test-only" });
    expect(() => createSandboxProvider(env, {})).toThrow(/AF_RUNNER_TOKEN/);
  });

  it("keeps Jira credentials out of task commands", () => {
    const env = loadEnv({ AF_SANDBOX_ENV: "AF_JIRA_CLIENT_SECRET=test-only" });
    expect(() => createSandboxProvider(env, {})).toThrow(/AF_JIRA_CLIENT_SECRET/);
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

it("keeps credential paths out of workspace files and volume targets", () => {
  for (const settings of [
    { AF_SANDBOX_FILES: "/tmp/.ssh/config:/etc/config" },
    { AF_SANDBOX_FILES: "/tmp/config:/root/.config/gh/hosts.yml" },
    { AF_SANDBOX_VOLUMES: "env:/root/.aws" },
    { AF_SANDBOX_FILES: "/tmp/key:/etc/key" },
  ])
    expect(() =>
      createSandboxProvider(loadEnv(settings), { GOOGLE_APPLICATION_CREDENTIALS: "/tmp/key" }),
    ).toThrow("credential mounts");
});
