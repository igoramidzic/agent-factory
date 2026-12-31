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
export type ChatTrialTab = "chat" | "grades" | "details";

/** A page whose filters can be in its address. */
const list = (path: string) => (query?: Record<string, string | undefined>) => address(path, query);

/** Commas are fine in an address, and easier to read as they are. */
const reportOn = (path: string, evaluations: string[]) =>
  `${path}/reports/new${evaluations.length ? `?of=${evaluations.join(",")}` : ""}`;

export const to = {
  overview: "/",
  index: "/index",
  repositories: list("/index/repositories"),
  repository: (id: string, tab?: RepositoryTab) => address(`/index/repositories/${id}`, { tab }),
  names: list("/index/names"),
  name: ({ kind, key }: { kind: SharedKind; key: string }) => address("/index/name", { kind, key }),
  answers: list("/index/answers"),
  runs: "/index/runs",
  indexSettings: "/index/settings",
  autoReview: "/reviews",
  queue: "/reviews/queue",
  reviews: list("/reviews/all"),
  review: (id: string) => `/reviews/request/${id}`,
  findings: list("/reviews/findings"),
  feedback: "/reviews/feedback",
  reviewUsage: "/reviews/usage",
  reviewFailures: "/reviews/failures",
  watchedRepositories: "/reviews/repositories",
  reviewSettings: "/reviews/settings",
  evaluations: list("/reviews/evaluations"),
  newEvaluation: list("/reviews/evaluations/new"),
  evaluation: (id: string) => `/reviews/evaluations/${id}`,
  /** Where a judge was wrong, all of it or one kind of mistake. */
  mistakes: (id: string, kind?: string) => address(`/reviews/evaluations/${id}/mistakes`, { kind }),
  trial: (id: string) => `/reviews/evaluations/trial/${id}`,
  reports: list("/reviews/evaluations/reports"),
  report: (id: string) => `/reviews/evaluations/reports/${id}`,
  /** A report on one evaluation, or on several beside each other. */
  newReport: (...evaluations: string[]) => reportOn("/reviews/evaluations", evaluations),
  models: "/reviews/evaluations/models",
  instructions: list("/reviews/evaluations/instructions"),
  instructionsVersion: (version: string, against?: string) =>
    address(`/reviews/evaluations/instructions/${version}`, { against }),
  tests: list("/reviews/evaluations/tests"),
  /** Its ID has a slash in it. */
  test: (id: string) => address("/reviews/evaluations/test", { id }),
  grading: list("/reviews/evaluations/grading"),
  chats: "/chats",
  activity: list("/chats/activity"),
  usage: "/chats/usage",
  chatFailures: "/chats/failures",
  chatEvaluations: list("/chats/evaluations"),
  newChatEvaluation: list("/chats/evaluations/new"),
  chatEvaluation: (id: string) => `/chats/evaluations/${id}`,
  /** One part of an evaluation: an area of the test chats, or `tools`. */
  chatArea: (id: string, area: string) => `/chats/evaluations/${id}/${area}`,
  chatTrial: (id: string, tab?: ChatTrialTab) => address(`/chats/evaluations/trial/${id}`, { tab }),
  chatReports: list("/chats/evaluations/reports"),
  chatReport: (id: string) => `/chats/evaluations/reports/${id}`,
  newChatReport: (...evaluations: string[]) => reportOn("/chats/evaluations", evaluations),
  testChats: list("/chats/evaluations/tests"),
  chatGrading: list("/chats/evaluations/grading"),
};
