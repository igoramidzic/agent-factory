import { expect, it, vi } from "vitest";
import { githubBrowser } from "../src";

const signal = new AbortController().signal;
const project = (slug: string, archived = false) => ({
  ...{ slug, archived, description: "", defaultBranch: "main", canPush: true },
});

it("shows owners with their repositories, and asks GitHub once for all of them", async () => {
  const projects = [project("me/shop"), project("acme/web"), project("acme/api")];
  const status = vi.fn(async () => ({
    ...{ login: "me", projects: [...projects, project("acme/old", true)] },
  }));
  const github = githubBrowser({ status });
  expect(await github.open(null, signal)).toMatchObject({ groups: ["acme", "me"] });
  expect(await github.open("Acme", signal)).toEqual({
    ...{ groups: [], repositories: ["acme/api", "acme/web"], partial: false },
  });
  expect(await github.find("ME", signal)).toMatchObject({
    ...{ groups: ["acme", "me"], repositories: ["acme/api", "acme/web", "me/shop"] },
  });
  expect(status).toHaveBeenCalledOnce();
});

it("asks again after a failure", async () => {
  const status = vi
    .fn()
    .mockRejectedValueOnce(new Error("gh is not signed in"))
    .mockResolvedValue({ login: "me", projects: [project("me/shop")] });
  const github = githubBrowser({ status });
  await expect(github.open(null, signal)).rejects.toThrow("not signed in");
  expect(await github.open(null, signal)).toMatchObject({ groups: ["me"] });
});
