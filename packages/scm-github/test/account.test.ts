import { AccountAuthError } from "@af/core";
import { describe, expect, it } from "vitest";
import { createGitHubAccountProvider } from "../src/account";

type Reply = { status?: number; json: unknown };

/** Answers by "METHOD path" (query included for GETs), recording what was asked. */
function fake(routes: Record<string, Reply | Reply[]>) {
  const requests: { key: string; body: string; auth: string | null }[] = [];
  const counts = new Map<string, number>();
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const key = `${method} ${url.origin}${url.pathname}${url.search}`;
    requests.push({
      key,
      body: typeof init?.body === "string" ? init.body : "",
      auth: new Headers(init?.headers).get("authorization"),
    });
    let reply = routes[key];
    if (Array.isArray(reply)) {
      const n = counts.get(key) ?? 0;
      counts.set(key, n + 1);
      reply = reply[Math.min(n, reply.length - 1)];
    }
    reply ??= { status: 404, json: { message: `no route for ${key}` } };
    return new Response(JSON.stringify(reply.json), { status: reply.status ?? 200 });
  }) as typeof fetch;
  return { fetch: fetchImpl, requests };
}

const provider = (routes: Record<string, Reply | Reply[]>) => {
  const net = fake(routes);
  return {
    ...net,
    github: createGitHubAccountProvider({
      clientId: "Iv1.abc",
      clientSecret: "shh",
      appSlug: "my-factory",
      fetch: net.fetch,
    }),
  };
};

const TOKEN = "POST https://github.com/login/oauth/access_token";

describe("GitHub account provider", () => {
  it("points people at the App's installation page", () => {
    expect(provider({}).github.installUrl).toBe(
      "https://github.com/apps/my-factory/installations/new",
    );
  });

  it("starts a device sign-in with the client id only", async () => {
    const { github, requests } = provider({
      "POST https://github.com/login/device/code": {
        json: {
          device_code: "dev-1",
          user_code: "ABCD-1234",
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 5,
        },
      },
    });
    expect(await github.startDeviceLogin()).toEqual({
      deviceCode: "dev-1",
      userCode: "ABCD-1234",
      verificationUri: "https://github.com/login/device",
      expiresIn: 900,
      interval: 5,
    });
    expect(requests[0]!.body).toBe("client_id=Iv1.abc");
  });

  it("says why when the App has device flow turned off", async () => {
    const { github } = provider({
      "POST https://github.com/login/device/code": {
        json: { error: "device_flow_disabled", error_description: "Device Flow must be enabled." },
      },
    });
    await expect(github.startDeviceLogin()).rejects.toThrow(/Device Flow must be enabled/);
  });

  it("maps each polling answer", async () => {
    const { github } = provider({
      [TOKEN]: [
        { json: { error: "authorization_pending" } },
        { json: { error: "slow_down", interval: 10 } },
        { json: { error: "access_denied" } },
        { json: { error: "expired_token" } },
        { json: { access_token: "ghu_1", refresh_token: "ghr_1", expires_in: 28800 } },
        { json: { access_token: "ghu_2" } },
      ],
    });
    expect(await github.pollDeviceLogin("d")).toEqual({ status: "pending" });
    expect(await github.pollDeviceLogin("d")).toEqual({ status: "slow_down", interval: 10 });
    expect(await github.pollDeviceLogin("d")).toEqual({ status: "denied" });
    expect(await github.pollDeviceLogin("d")).toEqual({ status: "expired" });
    const granted = await github.pollDeviceLogin("d");
    expect(granted).toMatchObject({
      status: "granted",
      tokens: { accessToken: "ghu_1", refreshToken: "ghr_1" },
    });
    if (granted.status === "granted") {
      const left = Date.parse(granted.tokens.expiresAt!) - Date.now();
      expect(left).toBeGreaterThan(28_700_000);
      expect(left).toBeLessThanOrEqual(28_800_000);
    }
    // An App whose user tokens do not expire sends neither field.
    expect(await github.pollDeviceLogin("d")).toEqual({
      status: "granted",
      tokens: { accessToken: "ghu_2" },
    });
  });

  it("refreshes with the secret, and treats a refused refresh as a lapsed sign-in", async () => {
    const { github, requests } = provider({
      [TOKEN]: [
        { json: { access_token: "ghu_2", refresh_token: "ghr_2", expires_in: 28800 } },
        { json: { error: "bad_refresh_token" } },
      ],
    });
    const renewed = await github.refresh({ accessToken: "ghu_1", refreshToken: "ghr_1" });
    expect(renewed).toMatchObject({ accessToken: "ghu_2", refreshToken: "ghr_2" });
    expect(requests[0]!.body).toContain("client_secret=shh");
    expect(requests[0]!.body).toContain("grant_type=refresh_token");
    await expect(
      github.refresh({ accessToken: "ghu_2", refreshToken: "ghr_2" }),
    ).rejects.toBeInstanceOf(AccountAuthError);
    await expect(github.refresh({ accessToken: "ghu_2" })).rejects.toBeInstanceOf(AccountAuthError);
  });

  it("uses only an address GitHub has verified", async () => {
    const { github } = provider({
      "GET https://api.github.com/user": { json: { id: 42, login: "Ada-L", name: null } },
      "GET https://api.github.com/user/emails": {
        json: [
          { email: "old@example.com", primary: false, verified: true },
          { email: "ada@example.com", primary: true, verified: true },
        ],
      },
    });
    expect(await github.getProfile("ghu_1")).toEqual({
      subject: "42",
      login: "Ada-L",
      name: "Ada-L",
      email: "ada@example.com",
    });

    const unverified = provider({
      "GET https://api.github.com/user": { json: { id: 42, login: "ada", name: "Ada" } },
      "GET https://api.github.com/user/emails": {
        json: [{ email: "ada@example.com", primary: true, verified: false }],
      },
    });
    expect((await unverified.github.getProfile("t")).email).toBeNull();

    // The App was not given the email permission: no address, not a failure.
    const forbidden = provider({
      "GET https://api.github.com/user": { json: { id: 42, login: "ada", name: "Ada" } },
      "GET https://api.github.com/user/emails": { status: 403, json: {} },
    });
    expect((await forbidden.github.getProfile("t")).email).toBeNull();
  });

  it("lists repositories the person can push to, across installations", async () => {
    const { github, requests } = provider({
      "GET https://api.github.com/user/installations?per_page=100&page=1": {
        json: { installations: [{ id: 1 }, { id: 2 }] },
      },
      "GET https://api.github.com/user/installations/1/repositories?per_page=100&page=1": {
        json: {
          repositories: [
            {
              full_name: "ada/tools",
              description: "Bits",
              default_branch: "main",
              permissions: { push: true },
            },
            {
              full_name: "ada/attic",
              description: null,
              default_branch: "main",
              archived: true,
              permissions: { push: true },
            },
          ],
        },
      },
      "GET https://api.github.com/user/installations/2/repositories?per_page=100&page=1": {
        json: {
          repositories: [
            {
              full_name: "acme/web",
              description: null,
              default_branch: "develop",
              permissions: { push: true },
            },
            // Readable, not writable: the App must not push here on this person's say-so.
            {
              full_name: "acme/payroll",
              description: null,
              default_branch: "main",
              permissions: { push: false, pull: true },
            },
          ],
        },
      },
    });
    expect(await github.listRepos("ghu_1")).toEqual([
      { slug: "acme/web", description: "", defaultBranch: "develop" },
      { slug: "ada/tools", description: "Bits", defaultBranch: "main" },
    ]);
    expect(requests.every((request) => request.auth === "Bearer ghu_1")).toBe(true);
  });

  it("reports a rejected token as a lapsed sign-in", async () => {
    const { github } = provider({
      "GET https://api.github.com/user/installations?per_page=100&page=1": {
        status: 401,
        json: { message: "Bad credentials" },
      },
    });
    await expect(github.listRepos("ghu_old")).rejects.toBeInstanceOf(AccountAuthError);
  });
});
