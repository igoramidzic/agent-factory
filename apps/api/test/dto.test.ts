import { expect, it } from "vitest";
import { repositoryUrl } from "../src/dto";

it("links a nested project on the configured GitLab instance", () => {
  const repo = { scmProvider: "gitlab", slug: "team/Subgroup/tools" };
  expect(repositoryUrl(repo, "https://gitlab.example.test/code/")).toBe(
    "https://gitlab.example.test/code/team/Subgroup/tools",
  );
  expect(repositoryUrl(repo)).toBeNull();
  expect(
    repositoryUrl({ ...repo, slug: "../tools" }, "https://gitlab.example.test/code"),
  ).toBeNull();
  expect(repositoryUrl(repo, "file:///code")).toBeNull();
});

it("keeps credentials and local paths out of repository links", () => {
  expect(
    repositoryUrl({
      scmProvider: "git",
      slug: "https://user:pass@example.test/group/tools.git?token=value#ref",
    }),
  ).toBe("https://example.test/group/tools");
  expect(repositoryUrl({ scmProvider: "git", slug: "~/code/tools" })).toBeNull();
});
