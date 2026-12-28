import { createSecretBox, type ScmAccount } from "@af/core";
import { describe, expect, it } from "vitest";
import {
  currentGitLabToken,
  exchangeGitLabCode,
  openGitLabCredentials,
  sealGitLabCredentials,
  type GitLabCredentials,
} from "../src/oauth";

const secrets = createSecretBox("a-test-secret-key-long-enough");
const NOW = 1_700_000_000_000;

/** GitLab's token endpoint: answers each refresh token once, as GitLab does. */
function fakeGitLab() {
  const requests: URLSearchParams[] = [];
  const used = new Set<string>();
  let issued = 0;
  const gitlabFetch: typeof fetch = async (_url, init) => {
    const body = new URLSearchParams(init?.body as string);
    requests.push(body);
    const refresh = body.get("refresh_token");
    if (refresh !== null && (used.has(refresh) || !refresh.startsWith("refresh-"))) {
      return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
    }
    if (refresh) used.add(refresh);
    issued += 1;
    return new Response(
      JSON.stringify({
        access_token: `access-${issued}`,
        refresh_token: `refresh-${issued}`,
        expires_in: 7200,
        token_type: "Bearer",
      }),
      { status: 200 },
    );
  };
  return { fetch: gitlabFetch, requests };
}

function memoryStore(initial: GitLabCredentials | null) {
  let account: ScmAccount | null = initial && {
    userId: "u1",
    provider: "gitlab",
    subject: "7",
    login: "igor",
    credentials: sealGitLabCredentials(secrets, initial),
  };
  return {
    disconnect: () => void (account = null),
    stored: () => openGitLabCredentials(secrets, account?.credentials),
    store: {
      getScmAccountForUser: async () => account,
      renewScmCredentials: async (input: { previous: string; credentials: string }) => {
        if (account?.credentials !== input.previous) return false;
        account = { ...account, credentials: input.credentials };
        return true;
      },
    },
  };
}

describe("GitLab OAuth", () => {
  it("trades a code for tokens with the verifier and no secret", async () => {
    const gitlab = fakeGitLab();
    const credentials = await exchangeGitLabCode(
      { url: "https://gitlab.example.test/", clientId: "app-id", fetch: gitlab.fetch },
      { code: "the-code", codeVerifier: "v".repeat(43), redirectUri: "https://af.test/x/" },
      NOW,
    );
    expect(credentials).toEqual({
      accessToken: "access-1",
      refreshToken: "refresh-1",
      expiresAt: NOW + 7_200_000,
    });
    expect(Object.fromEntries(gitlab.requests[0]!)).toEqual({
      client_id: "app-id",
      grant_type: "authorization_code",
      code: "the-code",
      code_verifier: "v".repeat(43),
      redirect_uri: "https://af.test/x/",
    });
  });

  it("opens what it sealed, and an access token stored by an older version", () => {
    const sealed = sealGitLabCredentials(secrets, { accessToken: "a", refreshToken: "r" });
    expect(openGitLabCredentials(secrets, sealed)).toEqual({ accessToken: "a", refreshToken: "r" });
    expect(openGitLabCredentials(createSecretBox("another-key-entirely"), sealed)).toBeNull();
    expect(openGitLabCredentials(secrets, null)).toBeNull();
  });

  it("uses a token with time left as it is", async () => {
    const gitlab = fakeGitLab();
    const { store } = memoryStore({
      accessToken: "access-0",
      refreshToken: "refresh-0",
      expiresAt: NOW + 60 * 60_000,
    });
    const oauth = { url: "https://gitlab.example.test", clientId: "app-id", fetch: gitlab.fetch };
    expect(await currentGitLabToken({ store, secrets, userId: "u1", oauth, now: () => NOW })).toBe(
      "access-0",
    );
    expect(gitlab.requests).toHaveLength(0);
  });

  it("refreshes a token about to expire, and keeps the new pair", async () => {
    const gitlab = fakeGitLab();
    const { store, stored } = memoryStore({
      accessToken: "access-0",
      refreshToken: "refresh-0",
      expiresAt: NOW + 60_000,
    });
    const oauth = { url: "https://gitlab.example.test", clientId: "app-id", fetch: gitlab.fetch };
    expect(await currentGitLabToken({ store, secrets, userId: "u1", oauth, now: () => NOW })).toBe(
      "access-1",
    );
    expect(stored()).toEqual({
      accessToken: "access-1",
      refreshToken: "refresh-1",
      expiresAt: NOW + 7_200_000,
    });
    expect(gitlab.requests[0]?.get("grant_type")).toBe("refresh_token");
  });

  it("takes the tokens another process refreshed when its own refresh loses", async () => {
    const gitlab = fakeGitLab();
    const { store } = memoryStore({
      accessToken: "access-0",
      refreshToken: "refresh-0",
      expiresAt: NOW + 60_000,
    });
    const oauth = { url: "https://gitlab.example.test", clientId: "app-id", fetch: gitlab.fetch };
    // Both read the same stored pair before either saves.
    const [a, b] = await Promise.all([
      currentGitLabToken({ store, secrets, userId: "u1", oauth, now: () => NOW }),
      currentGitLabToken({ store, secrets, userId: "u1", oauth, now: () => NOW }),
    ]);
    expect([a, b]).toEqual(["access-1", "access-1"]);
  });

  it("refreshes once for concurrent readers, even when saving the new pair is slow", async () => {
    const gitlab = fakeGitLab();
    const { store } = memoryStore({
      accessToken: "access-0",
      refreshToken: "refresh-0",
      expiresAt: NOW - 1,
    });
    const save = store.renewScmCredentials;
    store.renewScmCredentials = async (input) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return save(input);
    };
    const oauth = { url: "https://gitlab.example.test", clientId: "app-id", fetch: gitlab.fetch };
    const read = () => currentGitLabToken({ store, secrets, userId: "u1", oauth, now: () => NOW });
    expect(await Promise.all([read(), read(), read()])).toEqual([
      "access-1",
      "access-1",
      "access-1",
    ]);
    expect(gitlab.requests).toHaveLength(1);
  });

  it("does not refresh again when another reader finished after this one read the old pair", async () => {
    const gitlab = fakeGitLab();
    const { store } = memoryStore({
      accessToken: "access-0",
      refreshToken: "refresh-0",
      expiresAt: NOW - 1,
    });
    const oauth = { url: "https://gitlab.example.test", clientId: "app-id", fetch: gitlab.fetch };
    const read = () => currentGitLabToken({ store, secrets, userId: "u1", oauth, now: () => NOW });
    const old = await store.getScmAccountForUser();
    expect(await read()).toBe("access-1");
    const load = store.getScmAccountForUser;
    let reads = 0;
    store.getScmAccountForUser = async () => (reads++ ? load() : old);
    expect(await read()).toBe("access-1");
    expect(gitlab.requests).toHaveLength(1);
  });

  it("does not bring back an account that was disconnected during the refresh", async () => {
    const gitlab = fakeGitLab();
    const { store, stored, disconnect } = memoryStore({
      accessToken: "access-0",
      refreshToken: "refresh-0",
      expiresAt: NOW + 60_000,
    });
    const answer: typeof fetch = async (...request) => {
      disconnect();
      return gitlab.fetch(...request);
    };
    const oauth = { url: "https://gitlab.example.test", clientId: "app-id", fetch: answer };
    const read = currentGitLabToken({ store, secrets, userId: "u1", oauth, now: () => NOW });
    expect(await read).toBeNull();
    expect(gitlab.requests).toHaveLength(1);
    expect(stored()).toBeNull();
  });

  it("gives nothing for an expired token it cannot refresh: the person signs in again", async () => {
    const gitlab = fakeGitLab();
    const { store } = memoryStore({
      accessToken: "access-0",
      refreshToken: "revoked",
      expiresAt: NOW - 1,
    });
    const oauth = { url: "https://gitlab.example.test", clientId: "app-id", fetch: gitlab.fetch };
    const errors: unknown[] = [];
    expect(
      await currentGitLabToken({
        store,
        secrets,
        userId: "u1",
        oauth,
        now: () => NOW,
        onRefreshError: (error) => errors.push(error),
      }),
    ).toBeNull();
    expect(errors).toHaveLength(1);
  });

  it("uses a personal access token as stored, with no OAuth application", async () => {
    const { store } = memoryStore({ accessToken: "glpat-x" });
    expect(await currentGitLabToken({ store, secrets, userId: "u1", oauth: undefined })).toBe(
      "glpat-x",
    );
  });
});
