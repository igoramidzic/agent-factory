import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { defaultConfigPath, readConfigFile, writeConfigFile } from "@af/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildProgram, exitCodeFor } from "../src/program";
import { terminal } from "./terminal";

const url = "https://factory.example";
const user = { id: "1", displayName: "Ada", email: "ada@example.com", isAdmin: true };
const run = (...args: string[]) => buildProgram().parseAsync(["node", "af", ...args]);
const request = vi.fn<typeof fetch>();
const said = () => vi.mocked(console.log).mock.calls.flat().join("\n");
const refusal = (code: string, status: number) =>
  Response.json({ error: { code, message: "No" } }, { status });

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
  expect(said()).not.toMatch(/glpat-test|af_session/);
});

it("keeps the previous login when an API token is refused", async () => {
  const saved = { apiUrl: url, token: "af_previous" };
  await writeConfigFile(saved);
  request.mockResolvedValueOnce(refusal("unauthorized", 401));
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
  await run("whoami");
  expect(console.log).toHaveBeenLastCalledWith("Ada <ada@example.com> (admin) at " + url);
});

it("says what kind of token to use when there is none, or not the right one", async () => {
  vi.spyOn(process, "stdin", "get").mockReturnValue(Readable.from([]) as typeof process.stdin);
  await expect(run("login").catch(exitCodeFor)).resolves.toMatchObject({
    code: 2,
    message: expect.stringContaining("af login --token <token>") as string,
  });
  request.mockResolvedValueOnce(refusal("signin_disabled", 404));
  await expect(run("login", "--token", "glpat-x").catch(exitCodeFor)).resolves.toMatchObject({
    code: 1,
    message: expect.stringContaining("Ask its operator for an API token") as string,
  });
});

it.each([
  ["nobody is signed in", undefined, "You are not signed in yet."],
  ["the saved login is refused", "af_old", "Your saved login no longer works."],
])("says how to sign in when the chat is opened and %s", async (_, token, reason) => {
  if (token) await writeConfigFile({ apiUrl: url, token });
  request.mockImplementation(async () => refusal("unauthorized", 401));
  terminal();
  await run();
  expect(said()).toContain(reason);
  expect(said()).toContain("af login --token <token>");
});

it.each([
  ["a factory on this machine that asks for no sign-in", undefined, true],
  ["a saved login, though its factory does not answer", "af_saved", false],
])("opens the chat with %s", async (_, token, answers) => {
  if (token) await writeConfigFile({ apiUrl: url, token });
  request.mockImplementation(async () => {
    if (!answers) throw new TypeError("fetch failed");
    return Response.json({ user });
  });
  const tty = terminal();
  const chat = run();
  await vi.waitFor(() => expect(tty.screen()).toContain("af › "));
  expect(tty.screen()).toContain("Describe a task to start one");
  await tty.type("/exit\r");
  await chat;
});

it("shows its help where nobody can type, and refuses commands it does not have", async () => {
  vi.spyOn(process, "stdin", "get").mockReturnValue(Readable.from([]) as typeof process.stdin);
  const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  await run();
  expect(write.mock.calls.join("")).toContain("Usage: af");
  for (const line of [["frobnicate"], ["frobnicate", "x", "1"]])
    await expect(run(...line).catch(exitCodeFor)).resolves.toEqual({
      code: 2,
      message: 'Unknown command "frobnicate". See af --help.',
    });
  expect(request).not.toHaveBeenCalled();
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
