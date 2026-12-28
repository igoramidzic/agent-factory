import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PROFILES,
  chatCapabilities,
  loadDotEnv,
  restartEnv,
  loadEnv,
  loadFactoryConfig,
  parseEnvList,
  parseFactoryConfig,
  parseFileList,
  resolveConfigPath,
  resolveDataDir,
  usesPersonalGitLab,
} from "../src/config";

it.each(["cloud", "local"])("records no usage on %s until FullStory is set", (AF_PROFILE) => {
  expect(loadEnv({ AF_PROFILE }).AF_FULLSTORY_ORG_ID).toBeUndefined();
  expect(loadEnv({ AF_PROFILE, AF_FULLSTORY_ORG_ID: "" }).AF_FULLSTORY_ORG_ID).toBeUndefined();
  expect(loadEnv({ AF_PROFILE, AF_FULLSTORY_ORG_ID: "o-TEST-na1" }).AF_FULLSTORY_ORG_ID).toBe(
    "o-TEST-na1",
  );
  expect(() => loadEnv({ AF_PROFILE, AF_FULLSTORY_ORG_ID: "<your id>" })).toThrow(
    "AF_FULLSTORY_ORG_ID",
  );
});

it.each(["cloud", "local"])("sends no traces on %s until a project is named", (AF_PROFILE) => {
  const unset = loadEnv({ AF_PROFILE, AF_BRAINTRUST_PROJECT: "", BRAINTRUST_API_KEY: "" });
  expect(unset.AF_BRAINTRUST_PROJECT).toBeUndefined();
  expect(unset.BRAINTRUST_API_KEY).toBeUndefined();
  expect(unset).toMatchObject({
    AF_BRAINTRUST_CONTENT: false,
    BRAINTRUST_API_URL: "https://api.braintrust.dev",
  });
  const settings = {
    AF_BRAINTRUST_PROJECT: "factory",
    AF_BRAINTRUST_CONTENT: "true",
    BRAINTRUST_API_KEY: "key",
    BRAINTRUST_API_URL: "https://braintrust.example.com",
    BRAINTRUST_ORG_NAME: "acme",
  };
  expect(loadEnv({ AF_PROFILE, ...settings })).toMatchObject({
    ...settings,
    AF_BRAINTRUST_CONTENT: true,
  });
  expect(() => loadEnv({ AF_PROFILE, BRAINTRUST_API_URL: "braintrust" })).toThrow(
    "BRAINTRUST_API_URL",
  );
});

describe("task model configuration", () => {
  it.each(["local", "cloud"])("allows a smaller %s context budget", (AF_PROFILE) => {
    expect(loadEnv({ AF_PROFILE }).AF_CONTEXT_BUDGET).toBe(400_000);
    expect(loadEnv({ AF_PROFILE, AF_CONTEXT_BUDGET: "64000" }).AF_CONTEXT_BUDGET).toBe(64_000);
    expect(() => loadEnv({ AF_PROFILE, AF_CONTEXT_BUDGET: "0" })).toThrow();
  });
  it.each(["local", "cloud"])("normalizes the list and honors a %s default", (AF_PROFILE) => {
    const source = { AF_PROFILE, AF_AVAILABLE_MODELS: " gemini-a, claude-b, gemini-a " };
    expect(loadEnv(source)).toMatchObject({
      AF_AVAILABLE_MODELS: ["gemini-a", "claude-b"],
      AF_DEFAULT_MODEL: "gemini-a",
    });
    expect(loadEnv({ ...source, AF_DEFAULT_MODEL: "claude-b" }).AF_DEFAULT_MODEL).toBe("claude-b");
    expect(() => loadEnv({ ...source, AF_DEFAULT_MODEL: "other" })).toThrow("AF_DEFAULT_MODEL");
    expect(loadEnv({ AF_PROFILE }).AF_DEFAULT_MODEL).toBeUndefined();
  });
});

describe("profiles", () => {
  it.each(["local", "cloud"])("keeps GitLab review opt-in on %s", (AF_PROFILE) => {
    expect(loadEnv({ AF_PROFILE }).AF_GITLAB_REVIEWS).toBe(false);
    expect(loadEnv({ AF_PROFILE, AF_GITLAB_REVIEWS: "true" }).AF_GITLAB_REVIEWS).toBe(true);
  });
  it.each([
    "AF_GITLAB_DISCUSSIONS",
    "AF_GITLAB_CI",
    "AF_GITLAB_REVIEW_FIXES",
    "AF_GITLAB_CI_TRACES",
    "AF_PUBLIC_DEPENDENCIES",
    "AF_AUTOMATIC_SERVICES",
    "AF_DEV_PROCESS_COMMAND_REPOS",
    "AF_CONVERSATION_EXECUTION",
    "AF_CONVERSATION_EDITS",
    "AF_CONVERSATION_PUBLICATION",
    "AF_GITLAB_DRAFTS_ONLY",
    "AF_PNPM_MIRROR_POLICY",
    "AF_PREPARED_CACHE_HOURS",
    "AF_PREPARED_CACHE_MAX",
    "AF_PREPARED_CACHE_BUCKET",
  ])("rejects retired %s without exposing values", (flag) => {
    const load = () => loadEnv({ [flag]: "private-value" });
    expect(load).toThrow(flag);
    expect(load).not.toThrow("private-value");
  });
  it("only allows an unisolated chat shell by explicit dev opt-in", () => {
    const processEnv = { AF_SANDBOX_PROVIDER: "process" };
    expect(chatCapabilities(loadEnv(processEnv))).toMatchObject({
      shell: false,
      unisolated: false,
    });
    const enabled = { ...processEnv, AF_CHAT_SHELL: "true" };
    expect(() => loadEnv(enabled)).toThrow("AF_DEPLOYMENT_ENV");
    expect(() => loadEnv({ ...enabled, AF_DEPLOYMENT_ENV: "prod" })).toThrow("AF_DEPLOYMENT_ENV");
    expect(chatCapabilities(loadEnv({ ...enabled, AF_DEPLOYMENT_ENV: "dev" }))).toMatchObject({
      shell: true,
      unisolated: true,
    });
    expect(() => loadEnv({ AF_SANDBOX_PROVIDER: "typo" })).toThrow(/AF_SANDBOX_PROVIDER/);
  });
  it("treats Cloud Run sandboxes as isolated: a shell by default, outside dev too", () => {
    const env = loadEnv({ AF_SANDBOX_PROVIDER: "cloud-run", AF_DEPLOYMENT_ENV: "prod" });
    expect(chatCapabilities(env)).toMatchObject({ shell: true, unisolated: false });
    expect(env.AF_VERIFY_TIMEOUT_SECONDS).toBe(300);
    expect(env.AF_SANDBOX_CLOUD_RUN_EGRESS).toBe(false);
    expect(
      chatCapabilities(loadEnv({ AF_SANDBOX_PROVIDER: "cloud-run", AF_CHAT_SHELL: "true" })),
    ).toMatchObject({ shell: true, unisolated: false });
    expect(
      chatCapabilities(loadEnv({ AF_SANDBOX_PROVIDER: "cloud-run", AF_CHAT_SHELL: "false" })),
    ).toMatchObject({ shell: false, unisolated: false });
  });
  it("uses the deployment's own hosts, write policy and shell and web overrides", () => {
    expect(chatCapabilities(loadEnv({ AF_PROFILE: "local" }))).toEqual({
      shell: true,
      web: true,
      autoPublish: true,
      unisolated: false,
      publishes: ["git", "github"],
    });
    expect(
      chatCapabilities(
        loadEnv({
          AF_CHAT_WEB: "false",
          AF_CHAT_SHELL: "0",
          AF_CHAT_AUTO_PUBLISH: "false",
          AF_SCM_GIT_MODE: "read-only",
        }),
      ),
    ).toEqual({
      shell: false,
      web: false,
      autoPublish: false,
      unisolated: false,
      publishes: ["gitlab"],
    });
    expect(chatCapabilities(loadEnv({ AF_SCM_GITLAB_MODE: "read-only" })).publishes).not.toContain(
      "gitlab",
    );
    expect(
      chatCapabilities(
        loadEnv({ AF_SCM_GITLAB_GIT_URL_TEMPLATE: "https://mirror.example.com/{slug}" }),
      ).publishes,
    ).not.toContain("gitlab");
  });
  it("looks at open requests every two minutes unless told otherwise", () => {
    for (const AF_PROFILE of ["local", "cloud"])
      expect(loadEnv({ AF_PROFILE }).AF_SUGGESTIONS_MINUTES).toBe(2);
    expect(loadEnv({ AF_SUGGESTIONS_MINUTES: "0" }).AF_SUGGESTIONS_MINUTES).toBe(0);
    expect(() => loadEnv({ AF_SUGGESTIONS_MINUTES: "-1" })).toThrow();
    expect(() => loadEnv({ AF_SUGGESTIONS_MINUTES: "often" })).toThrow();
  });
  it("keeps web pages off a proxy unless the deployment allows it", () => {
    for (const AF_PROFILE of ["cloud", "local"])
      expect(loadEnv({ AF_PROFILE }).AF_CHAT_WEB_PROXY).toBe(false);
    expect(loadEnv({ AF_CHAT_WEB_PROXY: "true" }).AF_CHAT_WEB_PROXY).toBe(true);
  });
  it("defaults to the cloud setup: tokens, the model API, GitLab", () => {
    const env = loadEnv({});
    expect(env).toMatchObject({
      AF_PROFILE: "cloud",
      AF_GITHUB_ENABLED: false,
      AF_GITLAB_ENABLED: true,
      AF_AUTH_PROVIDER: "token",
      AF_SANDBOX_PROVIDER: "docker",
      AF_SANDBOX_RUNTIME: "docker",
      AF_SANDBOX_IMAGE: "node:24-bookworm",
    });
    expect(PROFILES.cloud).toEqual({});
  });

  it("reads GitLab groups as paths, with or without slashes and a wildcard", () => {
    expect(loadEnv({}).AF_SCM_GITLAB_GROUPS).toEqual([]);
    expect(
      loadEnv({ AF_SCM_GITLAB_GROUPS: "/bank/*, tools/cli/ ,," }).AF_SCM_GITLAB_GROUPS,
    ).toEqual(["bank", "tools/cli"]);
  });

  it("the local profile uses Podman with no sign-in", () => {
    expect(loadEnv({ AF_PROFILE: "local" })).toMatchObject({
      AF_PROFILE: "local",
      AF_GITHUB_ENABLED: true,
      AF_GITLAB_ENABLED: false,
      AF_AUTH_PROVIDER: "local",
      AF_SANDBOX_PROVIDER: "docker",
      AF_SANDBOX_RUNTIME: "podman",
      AF_SANDBOX_IMAGE: "agent-factory-sandbox:latest",
    });
  });

  it.each(["local", "cloud"])(
    "allows service titles by default on %s and honors opt-out",
    (AF_PROFILE) => {
      expect(loadEnv({ AF_PROFILE }).AF_TITLE_MODEL).toBeUndefined();
      expect(loadEnv({ AF_PROFILE, AF_TITLE_MODEL: "off" }).AF_TITLE_MODEL).toBe("off");
    },
  );

  it.each(["local", "cloud"])(
    "leaves dictation off on %s until a model is chosen",
    (AF_PROFILE) => {
      const env = loadEnv({ AF_PROFILE });
      expect(env.AF_TRANSCRIPTION_MODEL).toBeUndefined();
      expect(env.AF_TRANSCRIPTION_CLEANUP_MODEL).toBeUndefined();
      const chosen = {
        AF_TRANSCRIPTION_MODEL: "vertex:gemini-transcribe-live-1",
        AF_TRANSCRIPTION_LOCATION: "eu",
      };
      expect(loadEnv({ AF_PROFILE, ...chosen })).toMatchObject(chosen);
      // Vertex AI transcribes in two places only.
      expect(() => loadEnv({ AF_PROFILE, AF_TRANSCRIPTION_LOCATION: "global" })).toThrow();
    },
  );

  it.each(["cloud", "local"])("configures workspace bounds on the %s profile", (AF_PROFILE) => {
    expect(loadEnv({ AF_PROFILE })).toMatchObject({
      AF_CHAT_WORKSPACES: 8,
      AF_CHAT_WORKSPACE_IDLE_MINUTES: 30,
    });
    expect(
      loadEnv({ AF_PROFILE, AF_CHAT_WORKSPACES: "1", AF_CHAT_WORKSPACE_IDLE_MINUTES: "5" }),
    ).toMatchObject({ AF_CHAT_WORKSPACES: 1, AF_CHAT_WORKSPACE_IDLE_MINUTES: 5 });
    for (const key of ["AF_CHAT_WORKSPACES", "AF_CHAT_WORKSPACE_IDLE_MINUTES"])
      expect(() => loadEnv({ AF_PROFILE, [key]: "0" })).toThrow();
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

  it("rejects ambiguous team keys and case-insensitive names within a team", () => {
    expect(() => parseFactoryConfig("tlas: [{key: APP, name: A}, {key: APP, name: B}]")).toThrow(
      "duplicate TLA key APP",
    );
    expect(() =>
      parseFactoryConfig(`
      tlas:
        - key: APP
          name: App
          repos:
            - {name: api, slug: group/service}
            - {name: API, slug: other/service}
    `),
    ).toThrow("duplicate repo API in APP");
  });
});

describe("sandbox settings", () => {
  it("copies only named non-empty values and preserves embedded equals signs", () => {
    const source = { PROXY: "proxy", EMPTY: "", WORKER_SECRET: "private" };
    expect(parseEnvList(" PROXY, EMPTY, MISSING,\nTOKEN=a=b, NO_VALUE=", source)).toEqual({
      PROXY: "proxy",
      TOKEN: "a=b",
    });
    expect(() => parseEnvList("INVALID-NAME=value", source)).toThrow(/environment variable name/);
  });

  it("resolves host files from the workspace or home and requires absolute targets", () => {
    const root = tmpdir();
    expect(parseFileList(" certs/ca:/etc/ca,\n~/.config/cli:/home/cli, ", root)).toEqual([
      { source: join(root, "certs/ca"), target: "/etc/ca" },
      { source: join(homedir(), ".config/cli"), target: "/home/cli" },
    ]);
    expect(() => parseFileList("settings:relative", root)).toThrow(/must be absolute/);
  });
});

describe("discovering configuration from a nested directory", () => {
  let root: string;
  let nested: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "af-config-"));
    nested = join(root, "apps", "worker");
    mkdirSync(nested, { recursive: true });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it("anchors relative data paths at the workspace root and respects an absolute override", () => {
    const data = { AF_DATA_DIR: "mirrors" };
    expect(resolveDataDir(data, nested)).toBe(join(nested, "mirrors"));
    writeFileSync(join(root, "pnpm-workspace.yaml"), "");
    expect(resolveDataDir(data, nested)).toBe(join(root, "mirrors"));
    const custom = join(root, "custom");
    expect(resolveDataDir({ AF_DATA_DIR: custom }, nested)).toBe(custom);
  });

  it("finds the nearest catalog unless given an absolute path", () => {
    const outer = join(root, "factory.yaml");
    const inner = join(root, "apps", "factory.yaml");
    expect(resolveConfigPath(outer, nested)).toBeNull();
    writeFileSync(outer, "");
    writeFileSync(inner, "defaults: {scmProvider: git}");
    expect(resolveConfigPath("factory.yaml", nested)).toBe(inner);
    expect(resolveConfigPath(outer, nested)).toBe(outer);
    expect(loadFactoryConfig(inner).defaults.scmProvider).toBe("git");
    expect(loadFactoryConfig(outer).tlas).toEqual([]);
  });

  it("loads local defaults without overwriting injected environment variables", () => {
    vi.stubEnv("AF_TEST_INJECTED", "injected");
    vi.stubEnv("AF_TEST_DEFAULT", undefined);
    const file = join(root, ".env");
    writeFileSync(file, "AF_TEST_INJECTED=local\nAF_TEST_DEFAULT=local\n");
    expect(loadDotEnv(nested)).toBe(file);
    expect(process.env.AF_TEST_INJECTED).toBe("injected");
    expect(process.env.AF_TEST_DEFAULT).toBe("local");
  });
});

describe("restarting for what Node.js reads at its start", () => {
  const proxy = { HTTPS_PROXY: "http://proxy:80" };

  it("uses a proxy that .env adds, and then goes on", () => {
    const env = restartEnv({ A: "1" }, { A: "1", ...proxy });
    expect(env).toEqual({ A: "1", ...proxy, NODE_USE_ENV_PROXY: "1" });
    expect(restartEnv(env!, env!)).toBeUndefined();
  });
  it("restarts for a proxy of the shell that Node.js was not told to use", () => {
    expect(restartEnv(proxy, proxy)).toMatchObject({ NODE_USE_ENV_PROXY: "1" });
    const off = { ...proxy, NODE_USE_ENV_PROXY: "0" };
    expect(restartEnv(off, off)).toBeUndefined();
  });
  it("restarts for certificates, and for nothing else", () => {
    expect(restartEnv({}, { NODE_USE_SYSTEM_CA: "1" })).toBeDefined();
    expect(restartEnv({}, { AF_PROFILE: "local" })).toBeUndefined();
  });
});

describe("Codebase Analyst", () => {
  const configured = {
    AF_GITLAB_SIGNIN: "true",
    AF_CODEBASE_ANALYST_URL: "https://graph.example.test/services/code///",
    AF_CODEBASE_ANALYST_OIDC_ISSUER: "https://auth.example.test/oauth2/default",
    AF_CODEBASE_ANALYST_OIDC_CLIENT_ID: "analyst-client",
    AF_SECRET_KEY: "test-only-secret-key",
  };
  it("keeps both profiles off by default and preserves the gateway path", () => {
    for (const AF_PROFILE of ["cloud", "local"])
      expect(loadEnv({ AF_PROFILE }).AF_CODEBASE_ANALYST_URL).toBeUndefined();
    const target = "https://graph.example.test/services/code/chat/stream";
    expect(loadEnv(configured)).toMatchObject({
      AF_CODEBASE_ANALYST_URL: target,
      AF_CODEBASE_ANALYST_TIMEOUT_MS: 60000,
      AF_GITLAB_SIGNIN: true,
    });
    const explicit = loadEnv({
      ...configured,
      AF_CODEBASE_ANALYST_URL: target,
      AF_CODEBASE_ANALYST_TIMEOUT_MS: "2500",
    });
    expect(explicit.AF_CODEBASE_ANALYST_URL).toBe(target);
    expect(explicit.AF_CODEBASE_ANALYST_TIMEOUT_MS).toBe(2500);
    expect(explicit.AF_OIDC_ISSUER).toBeUndefined();
  });

  it.each([
    "https://app.example.test",
    "https://app.example.test/",
    "https://app.example.test/login/callback",
  ])("preserves the registered spelling of the Okta redirect URI %s", (value) => {
    expect(
      loadEnv({ ...configured, AF_CODEBASE_ANALYST_ROOT_REDIRECT_URI: value })
        .AF_CODEBASE_ANALYST_ROOT_REDIRECT_URI,
    ).toBe(value);
  });

  it.each([
    "http://app.example.test/",
    "https://user:pass@app.example.test/",
    "https://app.example.test/callback?a=1",
    "https://app.example.test/path/..",
    "https://app.example.test/?a=1",
    "https://app.example.test/#",
  ])("requires an exact HTTPS redirect URI (%#)", (value) => {
    expect(() => loadEnv({ ...configured, AF_CODEBASE_ANALYST_ROOT_REDIRECT_URI: value })).toThrow(
      "AF_CODEBASE_ANALYST_ROOT_REDIRECT_URI",
    );
  });

  it.each([
    "http://graph.test",
    "file:///etc",
    "https://user:secret@graph.test",
    "https://graph.test?q=1",
    "https://graph.test/#url",
  ])("rejects unsafe endpoints (%#)", (AF_CODEBASE_ANALYST_URL) => {
    expect(() => loadEnv({ ...configured, AF_CODEBASE_ANALYST_URL })).toThrow(
      "AF_CODEBASE_ANALYST_URL",
    );
  });
  it.each([
    { AF_SECRET_KEY: "" },
    { AF_CODEBASE_ANALYST_OIDC_CLIENT_ID: "" },
    { AF_CODEBASE_ANALYST_OIDC_ISSUER: "http://insecure.test" },
    { AF_GITLAB_SIGNIN: "false" },
    { AF_PROFILE: "local" },
    { AF_CODEBASE_ANALYST_TIMEOUT_MS: "0" },
  ])("refuses incomplete or unsafe Analyst settings (%#)", (override) => {
    expect(() => loadEnv({ ...configured, ...override })).toThrow();
  });
});

describe("signing in with Okta and GitLab as a plugin", () => {
  const okta = {
    AF_OIDC_ISSUER: "https://auth.example.test/oauth2/default",
    AF_OIDC_CLIENT_ID: "root-client",
  };

  it("makes GitLab a plugin unless it signs people in or they share a token", () => {
    const plugin = (env: Record<string, string>) => {
      const read = loadEnv(env);
      expect(usesPersonalGitLab(read)).toBe(!!read.AF_GITLAB_PLUGIN || read.AF_GITLAB_SIGNIN);
      return read.AF_GITLAB_PLUGIN;
    };
    expect(plugin(okta)).toBe(true);
    expect(plugin({})).toBe(true);
    expect(plugin({ ...okta, GITLAB_TOKEN: "shared" })).toBe(false);
    // Explicit choices win.
    expect(plugin({ ...okta, GITLAB_TOKEN: "shared", AF_GITLAB_PLUGIN: "true" })).toBe(true);
    expect(plugin({ ...okta, AF_GITLAB_PLUGIN: "false" })).toBe(false);
    expect(plugin({ AF_GITLAB_SIGNIN: "true" })).toBe(false);
    expect(plugin({ ...okta, AF_GITLAB_ENABLED: "false", AF_GITLAB_PLUGIN: "true" })).toBe(false);
    // The local profile has no GitLab until it is asked for.
    expect(plugin({ AF_PROFILE: "local" })).toBe(false);
    expect(plugin({ AF_PROFILE: "local", AF_GITLAB_ENABLED: "true" })).toBe(true);
  });

  it.each([
    "https://app.example.test",
    "https://app.example.test/",
    "https://app.example.test/login/callback",
  ])(
    "keeps the redirect URI as the site around it has it registered: %s",
    (AF_OIDC_REDIRECT_URI) => {
      expect(loadEnv({ ...okta, AF_OIDC_REDIRECT_URI })).toMatchObject({ AF_OIDC_REDIRECT_URI });
      expect(loadEnv(okta).AF_OIDC_REDIRECT_URI).toBeUndefined();
    },
  );

  it("connects the analyst for people who sign in with Okta", () => {
    const analyst = {
      AF_CODEBASE_ANALYST_URL: "https://graph.example.test/services/code",
      AF_CODEBASE_ANALYST_OIDC_ISSUER: okta.AF_OIDC_ISSUER,
      AF_CODEBASE_ANALYST_OIDC_CLIENT_ID: "analyst-client",
      AF_SECRET_KEY: "test-only-secret-key",
    };
    expect(loadEnv({ ...okta, ...analyst }).AF_CODEBASE_ANALYST_URL).toContain("/chat/stream");
    expect(() => loadEnv(analyst)).toThrow("requires that people sign in");
  });

  it.each([
    [{ AF_OIDC_ISSUER: okta.AF_OIDC_ISSUER }, "go together"],
    [{ AF_OIDC_CLIENT_ID: okta.AF_OIDC_CLIENT_ID }, "go together"],
    [{ AF_OIDC_REDIRECT_URI: "https://app.example.test/" }, "needs AF_OIDC_ISSUER"],
    [{ ...okta, AF_OIDC_REDIRECT_URI: "https://app.example.test/?a=1" }, "AF_OIDC_REDIRECT_URI"],
    [{ ...okta, AF_OIDC_REDIRECT_URI: "http://app.example.test/" }, "AF_OIDC_REDIRECT_URI"],
    [{ ...okta, AF_GITLAB_SIGNIN: "true" }, "People sign in one way"],
    [{ AF_GITLAB_PLUGIN: "true", AF_GITLAB_SIGNIN: "true" }, "People sign in one way"],
    [{ GITLAB_TOKEN: "shared", AF_GITLAB_OAUTH_CLIENT_ID: "app" }, "AF_GITLAB_PLUGIN=true"],
  ])("refuses settings that contradict each other (%#)", (env, message) => {
    expect(() => loadEnv(env)).toThrow(message);
  });
});

describe("Jira Cloud OAuth", () => {
  const configured = {
    AF_JIRA_CLIENT_ID: "client",
    AF_JIRA_CLIENT_SECRET: "test-secret",
    AF_JIRA_REDIRECT_URI: "https://app.example.test/boxes/v1/plugins/jira/callback",
  };
  it.each(["local", "cloud"])(
    "is independent of the %s demo board and SCM profile",
    (AF_PROFILE) => {
      expect(loadEnv({ AF_PROFILE }).AF_JIRA_CLIENT_ID).toBeUndefined();
      expect(
        loadEnv({ AF_PROFILE, ...configured, AF_JIRA_SITE: "https://site.example.test/" }),
      ).toMatchObject({ ...configured, AF_JIRA_SITE: "https://site.example.test" });
    },
  );
  it("selects the local board without credentials and preserves existing OAuth setups", () => {
    expect(loadEnv({}).AF_JIRA_PLUGIN_MODE).toBe("cloud");
    expect(loadEnv({ AF_PROFILE: "local" }).AF_JIRA_PLUGIN_MODE).toBe("demo");
    expect(loadEnv({ AF_PROFILE: "local", ...configured }).AF_JIRA_PLUGIN_MODE).toBe("cloud");
    expect(loadEnv({ AF_PROFILE: "local", AF_JIRA_DEMO: "false" }).AF_JIRA_PLUGIN_MODE).toBe(
      "cloud",
    );
    expect(loadEnv({ AF_JIRA_DEMO: "true" }).AF_JIRA_PLUGIN_MODE).toBe("cloud");
  });
  it("lets one explicit mode select the demo or cloud, including in a shared deployment", () => {
    expect(loadEnv({ AF_JIRA_PLUGIN_MODE: "demo", ...configured })).toMatchObject({
      AF_JIRA_PLUGIN_MODE: "demo",
      AF_JIRA_DEMO: true,
    });
    expect(loadEnv({ AF_PROFILE: "local", AF_JIRA_PLUGIN_MODE: "cloud" })).toMatchObject({
      AF_JIRA_PLUGIN_MODE: "cloud",
      AF_JIRA_DEMO: false,
    });
    expect(() => loadEnv({ AF_JIRA_PLUGIN_MODE: "demo", AF_JIRA_DEMO: "false" })).toThrow(
      "AF_JIRA_DEMO",
    );
    expect(() => loadEnv({ AF_JIRA_PLUGIN_MODE: "other" })).toThrow();
  });
  it("allows loopback and rejects partial or unsafe settings", () => {
    const local = "http://localhost:5173/v1/plugins/jira/callback";
    expect(loadEnv({ ...configured, AF_JIRA_REDIRECT_URI: local }).AF_JIRA_REDIRECT_URI).toBe(
      local,
    );
    expect(() => loadEnv({ ...configured, AF_JIRA_CLIENT_ID: "" })).toThrow("AF_JIRA_CLIENT_ID");
    expect(() => loadEnv({ ...configured, AF_JIRA_SITE: "https://bad@site.test" })).toThrow(
      "AF_JIRA_SITE",
    );
    for (const AF_JIRA_REDIRECT_URI of [
      "http://remote.test/v1/plugins/jira/callback",
      "https://remote.test/redirect",
      configured.AF_JIRA_REDIRECT_URI + "?next=evil",
      "https://user@remote.test/v1/plugins/jira/callback",
    ])
      expect(() => loadEnv({ ...configured, AF_JIRA_REDIRECT_URI })).toThrow(
        "AF_JIRA_REDIRECT_URI",
      );
  });
});
