/** Where things are: in this app and on the code hosts. */

import type { CodePlace, SharedKind } from "@af/core";
import type { RepositoryRef } from "@af/admin-api";
import { address } from "./api";

type Repository = Pick<RepositoryRef, "provider" | "slug">;

const encoded = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/** Addresses come from code hosts and from the settings. Only these two kinds are links. */
export const webUrl = (url: string | null | undefined) =>
  url && /^https?:\/\//i.test(url) ? url : undefined;

export const repositoryUrl = ({ provider, slug }: Repository, gitlabUrl: string) =>
  `${provider === "github" ? "https://github.com" : gitlabUrl.replace(/\/+$/, "")}/${encoded(slug)}`;

/** A commit of a repository, or one line of a file as it was then. */
export function codeUrl(
  repository: Repository & { sha: string | null },
  gitlabUrl: string,
  place?: CodePlace,
): string {
  const home = repositoryUrl(repository, gitlabUrl);
  const { sha } = repository;
  if (!sha) return home;
  const inside = repository.provider === "github" ? home : home + "/-";
  if (!place) return `${inside}/tree/${sha}`;
  return `${inside}/blob/${sha}/${encoded(place.path)}#L${place.line}`;
}

export const HOSTS = { github: "GitHub", gitlab: "GitLab" } as const;

export type RepositoryTab = "names" | "answers";

export const to = {
  overview: "/",
  repositories: (query?: Record<string, string | undefined>) =>
    address("/index/repositories", query),
  repository: (id: string, tab?: RepositoryTab) => address(`/index/repositories/${id}`, { tab }),
  names: (query?: Record<string, string | undefined>) => address("/index/names", query),
  name: ({ kind, key }: { kind: SharedKind; key: string }) => address("/index/name", { kind, key }),
  answers: (query?: Record<string, string | undefined>) => address("/index/answers", query),
  runs: "/index/runs",
  indexSettings: "/index/settings",
  queue: "/reviews",
  reviews: (query?: Record<string, string | undefined>) => address("/reviews/all", query),
  review: (id: string) => `/reviews/request/${id}`,
  findings: (query?: Record<string, string | undefined>) => address("/reviews/findings", query),
  feedback: "/reviews/feedback",
  reviewUsage: "/reviews/usage",
  reviewFailures: "/reviews/failures",
  watchedRepositories: "/reviews/repositories",
  reviewSettings: "/reviews/settings",
  experiments: (query?: Record<string, string | undefined>) =>
    address("/reviews/experiments", query),
  newExperiment: (query?: Record<string, string | undefined>) =>
    address("/reviews/experiments/new", query),
  experiment: (id: string) => `/reviews/experiments/${id}`,
  trial: (id: string) => `/reviews/experiments/trial/${id}`,
  models: "/reviews/experiments/models",
  tests: (query?: Record<string, string | undefined>) =>
    address("/reviews/experiments/tests", query),
  /** Its ID has a slash in it. */
  test: (id: string) => address("/reviews/experiments/test", { id }),
  grading: (query?: Record<string, string | undefined>) =>
    address("/reviews/experiments/grading", query),
  chats: "/chats",
  usage: "/chats/usage",
  chatFailures: "/chats/failures",
};
