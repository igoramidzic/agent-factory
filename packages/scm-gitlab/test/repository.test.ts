import { expect, it, vi } from "vitest";
import { listGitLabBranches, openGitLabRepository } from "../src";

const sha = "a".repeat(40);
const id = "b".repeat(40);
const signal = new AbortController().signal;
const slug = "team/sub/repo";
const url = "https://host.test/gitlab/";
const token = "test-access";
it("paginates GitLab tree reads by commit and reads blobs only from the configured instance", async () => {
  const entry = { id, path: "src/a.ts", mode: "100644" };
  const get = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ default_branch: "feature/one" }))
    .mockResolvedValueOnce(Response.json({ commit: { id: sha } }))
    .mockResolvedValueOnce(Response.json(Array(100).fill(entry)))
    .mockResolvedValueOnce(Response.json([entry]))
    .mockResolvedValueOnce(new Response("content"));
  const snapshot = await openGitLabRepository({ url, token, fetch: get }, slug, undefined, signal);
  expect(snapshot.revision).toEqual({ provider: "gitlab", ref: "feature/one", sha });
  const tree = await snapshot.tree("src", true);
  expect(tree.entries).toHaveLength(101);
  expect(tree.truncated).toBe(false);
  expect((await snapshot.blob(id)).toString()).toBe("content");
  const base = url + "api/v4/projects/team%2Fsub%2Frepo";
  for (const [target, options] of get.mock.calls) {
    expect(typeof target === "string" && target.startsWith(base)).toBe(true);
    expect(options).toMatchObject({
      method: "GET",
      redirect: "error",
      headers: { Authorization: "Bearer " + token },
    });
  }
  expect(get.mock.calls[1]![0]).toBe(base + "/repository/branches/feature%2Fone");
  expect(get.mock.calls[3]![0]).toBe(
    base + "/repository/tree?ref=" + sha + "&path=src&recursive=true&per_page=100&page=2",
  );
  expect(get.mock.calls[4]![0]).toBe(base + "/repository/blobs/" + id + "/raw");
});

it("checks full SHA resolution, rejects upstream errors and bounds streamed bytes and tree pages", async () => {
  const get = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ id }))
    .mockResolvedValueOnce(Response.json({ id: sha }))
    .mockResolvedValueOnce(new Response("private detail", { status: 403 }))
    .mockResolvedValueOnce(new Response("echo " + token))
    .mockResolvedValueOnce(new Response(new Uint8Array(300000)))
    .mockResolvedValueOnce(new Response("x", { headers: { "Content-Length": "300000" } }))
    .mockImplementation(async () => Response.json(Array(100).fill({ id })));
  const config = { url, token, fetch: get };
  await expect(openGitLabRepository(config, slug, sha, signal)).rejects.toMatchObject({
    code: "unavailable",
  });
  const reader = await openGitLabRepository(config, slug, sha, signal);
  await expect(reader.blob(id)).rejects.toMatchObject({ code: "unavailable" });
  for (let i = 0; i < 3; i++) await expect(reader.blob(id)).rejects.toMatchObject({ code: "size" });
  expect((await reader.tree("", true)).truncated).toBe(true);
  expect(get).toHaveBeenCalledTimes(16);
});

it("searches branches by their latest commit, with the project's default", async () => {
  const get = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ default_branch: "main" }))
    .mockResolvedValueOnce(Response.json([{ name: "feature/one" }, { name: "fix(api)" }]))
    .mockResolvedValueOnce(Response.json({ default_branch: "main" }))
    .mockResolvedValueOnce(Response.json(Array(50).fill({ name: "one" })))
    .mockResolvedValueOnce(Response.json({ default_branch: null }))
    .mockResolvedValueOnce(Response.json([]));
  const config = { url, token, fetch: get };
  expect(await listGitLabBranches(config, slug, "a&b", signal)).toEqual({
    default: "main",
    branches: ["feature/one"],
    more: false,
  });
  expect(get.mock.calls[1]![0]).toBe(
    url +
      "api/v4/projects/team%2Fsub%2Frepo/repository/branches?sort=updated_desc&per_page=50&search=a%26b",
  );
  expect((await listGitLabBranches(config, slug, "", signal)).more).toBe(true);
  // Nothing was ever pushed to it.
  await expect(listGitLabBranches(config, slug, "", signal)).rejects.toMatchObject({
    code: "unavailable",
  });
});
