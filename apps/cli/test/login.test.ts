import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { defaultConfigPath, readConfigFile, writeConfigFile } from "@af/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildProgram, exitCodeFor } from "../src/program";

const url = "https://factory.example";
const user = { id: "1", displayName: "Ada", email: "ada@example.com", isAdmin: true };
const run = (...args: string[]) => buildProgram().parseAsync(["node", "af", ...args]);
const request = vi.fn<typeof fetch>();

beforeEach(async ({ onTestFinished }) => {
  const home = await mkdtemp(join(tmpdir(), "af-login-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("AF_API_URL", undefined);
  vi.stubEnv("AF_API_TOKEN", undefined);
  // Never read or overwrite the machine's actual saved login.
  expect(defaultConfigPath()).toBe(join(home, ".config", "agent-factory", "config.json"));
  vi.stubGlobal("fetch", request.mockReset());
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("exchanges a GitLab token, verifies the factory login and only saves that login", async () => {
  request
    .mockResolvedValueOnce(Response.json({ token: "af_session", user, login: "ada" }))
    .mockResolvedValueOnce(Response.json({ user }));
  await run("login", "--url", url + "/", "--token", " glpat-test ");
  expect(request.mock.calls[0]).toMatchObject([
    url + "/v1/auth/gitlab",
    {
      method: "POST",
      body: JSON.stringify({ token: "glpat-test" }),
    },
  ]);
  expect(request.mock.calls[1]).toMatchObject([
    url + "/v1/me",
    {
      headers: { authorization: "Bearer af_session" },
    },
  ]);
  expect(await readConfigFile()).toEqual({ apiUrl: url, token: "af_session" });
  expect(vi.mocked(console.log).mock.calls.flat().join(" ")).not.toMatch(/glpat-test|af_session/);
});

it("keeps the previous login when an API token is refused", async () => {
  const saved = { apiUrl: url, token: "af_previous" };
  await writeConfigFile(saved);
  request.mockResolvedValueOnce(
    Response.json({ error: { code: "unauthorized", message: "No" } }, { status: 401 }),
  );
  await expect(run("login", "--token", "af_invalid").catch(exitCodeFor)).resolves.toMatchObject({
    code: 1,
    message: "No (run `af login`)",
  });
  expect(request.mock.calls[0]).toMatchObject([
    url + "/v1/me",
    {
      headers: { authorization: "Bearer af_invalid" },
    },
  ]);
  expect(await readConfigFile()).toEqual(saved);
});

it("accepts a piped factory token and uses it for subsequent commands", async () => {
  const pipe = Readable.from(["af_", "from-stdin\n"]);
  vi.spyOn(process, "stdin", "get").mockReturnValue(pipe as typeof process.stdin);
  request.mockImplementation(() => Promise.resolve(Response.json({ user })));
  await run("login", "--url", url);
  expect(await readConfigFile()).toEqual({ apiUrl: url, token: "af_from-stdin" });
  await run("whoami", "--json");
  expect(request.mock.calls[1]).toMatchObject([
    url + "/v1/me",
    { headers: { authorization: "Bearer af_from-stdin" } },
  ]);
  expect(JSON.parse(String(vi.mocked(console.log).mock.calls.at(-1)?.[0]))).toMatchObject({ user });
});

it("forgets a saved token even when the service cannot revoke it", async () => {
  await writeConfigFile({ apiUrl: url, token: "af_saved" });
  request.mockRejectedValueOnce(new TypeError("offline"));
  await run("logout");
  expect(request.mock.calls[0]).toMatchObject([
    url + "/v1/auth/logout",
    {
      headers: { authorization: "Bearer af_saved" },
    },
  ]);
  expect(await readConfigFile()).toEqual({ apiUrl: url });
  await run("logout");
  expect(request).toHaveBeenCalledTimes(1);
});
