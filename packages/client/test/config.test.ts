import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_API_URL, resolveConfig, resolveCredentials, writeConfigFile } from "../src";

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

  it("connects without a token when nothing provides one", async () => {
    expect(await resolveCredentials({ configPath: "/nonexistent/x.json", env: {} })).toEqual({
      baseUrl: DEFAULT_API_URL,
      token: undefined,
    });
  });
});
