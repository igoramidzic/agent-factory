import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_API_URL,
  resolveConfig,
  resolveConnection,
  resolveCredentials,
  writeConfigFile,
} from "../src";

async function tempConfig() {
  const dir = await mkdtemp(path.join(tmpdir(), "af-config-"));
  return path.join(dir, "nested", "config.json");
}

describe("config", () => {
  it("writes the file with mode 0600 and round-trips", async () => {
    const file = await tempConfig();
    await writeConfigFile({ apiUrl: "http://x", token: "tok" }, file);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ apiUrl: "http://x", token: "tok" });
  });

  it("prefers options, then env, then file, then the default", async () => {
    const file = await tempConfig();
    await writeConfigFile({ apiUrl: "http://file/", token: "file-token" }, file);

    expect(await resolveConfig({ configPath: file, env: {} })).toEqual({
      baseUrl: "http://file",
      token: "file-token",
    });
    expect(
      await resolveConfig({
        configPath: file,
        env: { AF_API_URL: "http://env", AF_API_TOKEN: "e" },
      }),
    ).toEqual({ baseUrl: "http://env", token: "e" });
    expect(
      await resolveConfig({
        apiUrl: "http://opt",
        token: "o",
        configPath: file,
        env: { AF_API_URL: "http://env", AF_API_TOKEN: "e" },
      }),
    ).toEqual({ baseUrl: "http://opt", token: "o" });
    expect(await resolveConfig({ configPath: `${file}.missing`, env: {} })).toEqual({
      baseUrl: DEFAULT_API_URL,
      token: undefined,
    });
  });

  it("explains how to log in when there is no token", async () => {
    await expect(
      resolveCredentials({ configPath: "/nonexistent/x.json", env: {} }),
    ).rejects.toThrow(/af login/);
  });

  describe("resolveConnection", () => {
    const answering =
      (status: number, body: unknown): typeof fetch =>
      () =>
        Promise.resolve(
          new Response(JSON.stringify(body), {
            status,
            headers: { "content-type": "application/json" },
          }),
        );
    const me = {
      user: { id: "u1", email: "dev@example.com", displayName: "Dev", isAdmin: true },
    };
    const nothingSaved = { configPath: "/nonexistent/x.json", env: {} };

    it("uses a saved token without asking the API anything", async () => {
      const fetch = (() => Promise.reject(new Error("not called"))) as typeof globalThis.fetch;
      expect(
        await resolveConnection({ ...nothingSaved, env: { AF_API_TOKEN: "tok" }, fetch }),
      ).toEqual({ baseUrl: DEFAULT_API_URL, token: "tok" });
    });

    it("connects without a token to an API that asks for none", async () => {
      expect(await resolveConnection({ ...nothingSaved, fetch: answering(200, me) })).toEqual({
        baseUrl: DEFAULT_API_URL,
        token: undefined,
      });
    });

    it("explains how to log in when the API wants a token", async () => {
      const refused = answering(401, { error: { code: "unauthorized", message: "no" } });
      await expect(resolveConnection({ ...nothingSaved, fetch: refused })).rejects.toThrow(
        /af login/,
      );
    });

    it("says so when nothing answers", async () => {
      const down = (() => Promise.reject(new TypeError("fetch failed"))) as typeof fetch;
      await expect(resolveConnection({ ...nothingSaved, fetch: down })).rejects.toThrow(
        /nothing answers at/,
      );
    });
  });
});
