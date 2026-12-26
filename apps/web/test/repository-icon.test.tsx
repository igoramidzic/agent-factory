// @vitest-environment jsdom
import { FolderGit2Icon } from "lucide-react";
import { expect, it } from "vitest";
import { GithubIcon } from "../src/components/github-icon";
import { GitlabIcon } from "../src/components/gitlab-icon";
import { repositoryIcon } from "../src/components/repository-link";

it("marks a repository with its host's logo, from the catalog or else its address", () => {
  expect(repositoryIcon("github", null)).toBe(GithubIcon);
  expect(repositoryIcon(undefined, "https://github.com/team/app")).toBe(GithubIcon);
  expect(repositoryIcon("gitlab", "https://code.example.org/team/app")).toBe(GitlabIcon);
  expect(repositoryIcon(undefined, "https://gitlab.example.org/team/app")).toBe(GitlabIcon);
  expect(repositoryIcon("git", "https://code.example.org/team/app")).toBe(FolderGit2Icon);
  expect(repositoryIcon(undefined, "/srv/repos/app")).toBe(FolderGit2Icon);
});
