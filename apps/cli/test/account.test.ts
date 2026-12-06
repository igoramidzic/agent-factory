import { ApiError, type AccountClient } from "@af/client";
import type { ConnectionDto, DevicePollResponse } from "@af/core";
import { describe, expect, it } from "vitest";
import { connectRepos, deviceLogin, type AccountIo } from "../src/account";

function io() {
  const lines: string[] = [];
  const opened: string[] = [];
  const sleeps: number[] = [];
  const fake: AccountIo = {
    out: (line) => lines.push(line),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    openUrl: (url) => opened.push(url),
  };
  return { io: fake, lines, opened, sleeps };
}

const connection = (repos: number): ConnectionDto => ({
  provider: "github",
  login: "ada",
  installUrl: "https://github.test/apps/factory/installations/new",
  repos,
  syncedAt: null,
});

const granted: DevicePollResponse = {
  status: "granted",
  token: "af_token",
  user: { id: "u1", email: "ada@example.com", displayName: "Ada" },
  connection: connection(0),
};

const login = {
  provider: "github",
  deviceCode: "dev-1",
  userCode: "ABCD-1234",
  verificationUri: "https://github.test/login/device",
  expiresIn: 900,
  interval: 5,
};

function loginClient(answers: (DevicePollResponse | Error)[]) {
  const polled: string[] = [];
  const client: Pick<AccountClient, "startLogin" | "pollLogin"> = {
    startLogin: async () => login,
    pollLogin: async (deviceCode) => {
      polled.push(deviceCode);
      const next = answers.shift();
      if (!next) throw new Error("polled more often than expected");
      if (next instanceof Error) throw next;
      return next;
    },
  };
  return { client, polled };
}

describe("af login", () => {
  it("shows the code, opens the page, and waits at the pace the server sets", async () => {
    const term = io();
    const { client, polled } = loginClient([
      { status: "pending" },
      { status: "pending", interval: 10 },
      new ApiError(0, "network_error", "offline for a moment"),
      granted,
    ]);
    expect(await deviceLogin(client, term.io, { browser: true })).toBe(granted);
    expect(term.lines.join("\n")).toContain("ABCD-1234");
    expect(term.lines.join("\n")).toContain("https://github.test/login/device");
    expect(term.opened).toEqual(["https://github.test/login/device"]);
    expect(polled).toEqual(["dev-1", "dev-1", "dev-1", "dev-1"]);
    expect(term.sleeps).toEqual([5000, 5000, 10000, 10000]);
  });

  it("leaves the browser alone when asked to", async () => {
    const term = io();
    await deviceLogin(loginClient([granted]).client, term.io, { browser: false });
    expect(term.opened).toEqual([]);
  });

  it("stops on a refusal instead of polling on", async () => {
    const { client, polled } = loginClient([
      new ApiError(403, "signup_not_allowed", "not on the list"),
    ]);
    await expect(deviceLogin(client, io().io, { browser: false })).rejects.toThrow(
      "not on the list",
    );
    expect(polled).toHaveLength(1);
  });

  it("returns nothing when interrupted", async () => {
    const abort = new AbortController();
    const term = io();
    term.io.sleep = async () => abort.abort();
    const { client, polled } = loginClient([]);
    expect(await deviceLogin(client, term.io, { browser: false, signal: abort.signal })).toBeNull();
    expect(polled).toEqual([]);
  });
});

describe("af connect", () => {
  function connectClient(counts: number[]) {
    let syncs = 0;
    const client: Pick<AccountClient, "connections" | "syncConnection"> = {
      connections: async () => ({ connections: [connection(counts[0]!)] }),
      syncConnection: async () => connection(counts[Math.min(syncs++, counts.length - 1)]!),
    };
    return { client, syncs: () => syncs };
  }

  it("sends the person to choose and returns once the choice arrives", async () => {
    const term = io();
    const { client, syncs } = connectClient([0, 0, 0, 3]);
    const result = await connectRepos(client, term.io, { browser: true, wait: true });
    expect(result.repos).toBe(3);
    expect(term.opened).toEqual(["https://github.test/apps/factory/installations/new"]);
    expect(term.lines.join("\n")).toContain("https://github.test/apps/factory/installations/new");
    expect(syncs()).toBe(4);
  });

  it("only re-reads the choice with --no-wait", async () => {
    const term = io();
    const { client, syncs } = connectClient([2]);
    expect((await connectRepos(client, term.io, { browser: true, wait: false })).repos).toBe(2);
    expect(term.opened).toEqual([]);
    expect(syncs()).toBe(1);
  });

  it("gives up waiting after the timeout, with the choice as it is", async () => {
    const term = io();
    const { client } = connectClient([1]);
    const result = await connectRepos(client, term.io, {
      browser: false,
      wait: true,
      timeoutMs: 0,
    });
    expect(result.repos).toBe(1);
  });

  it("explains itself to someone who logged in with an operator token", async () => {
    const client: Pick<AccountClient, "connections" | "syncConnection"> = {
      connections: async () => ({ connections: [] }),
      syncConnection: async () => connection(0),
    };
    await expect(connectRepos(client, io().io, { browser: false, wait: true })).rejects.toThrow(
      /af login/,
    );
  });
});
