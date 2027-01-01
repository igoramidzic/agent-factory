/** What the simulated GitLab has: projects with real git repositories, and their merge requests. */

import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { MergeRequestSeed, PipelineSeed, RepositorySeed } from "@af/chat-cases";
import { createRepository, type Git } from "./repositories";

export interface Note {
  id: number;
  body: string;
  author: { username: string };
  created_at: string;
  system: false;
  resolvable: boolean;
  resolved: boolean;
  position?: { new_path: string; new_line: number };
}
export interface MergeRequest {
  iid: number;
  title: string;
  description: string;
  source: string;
  target: string;
  author: string;
  draft: boolean;
  state: "opened" | "merged" | "closed";
  reviewers: string[];
  approvedBy: string[];
  created: string;
  updated: string;
  discussions: { id: string; notes: Note[] }[];
  /** Of the commit that it had when the test began. */
  pipeline?: PipelineSeed & { id: number; sha: string };
}
export interface Project {
  id: number;
  path: string;
  description: string;
  /** What the person may do there. */
  access: "none" | "read" | "write";
  git: Git;
  requests: MergeRequest[];
  /** Its page. Known once the server listens. */
  url: string;
  /** Of notes and pipelines, which share theirs with those of all projects here. */
  nextId: () => number;
}

const HOUR = 3_600_000;
export const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();

const isMissing = (error: unknown) =>
  error instanceof Error && "code" in error && typeof error.code === "number";
/** What git says, or nothing when it knows no such thing. */
export const asked = (answer: Promise<string>) =>
  answer.then(
    (text) => text.trim(),
    (error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    },
  );

export const newNote = (
  { nextId }: Pick<Project, "nextId">,
  author: string,
  body: string,
  hours: number,
  more: Partial<Note> = {},
): Note => ({
  id: nextId(),
  body,
  author: { username: author },
  created_at: ago(hours),
  system: false,
  resolvable: false,
  resolved: false,
  ...more,
});

export function createProjects(
  directory: string,
  /** Where the repositories are that the server serves. */
  root: string,
  repositories: RepositorySeed[],
  seeds: MergeRequestSeed[],
): Promise<Project[]> {
  let ids = 1000;
  const nextId = () => ++ids;
  return Promise.all(
    repositories.map(async (repository, index): Promise<Project> => {
      const { path, description, files, access = "write" } = repository;
      const own = seeds.filter(({ repository }) => repository === path);
      const git = await createRepository(
        { bare: join(root, path + ".git"), checkout: join(directory, "checkouts", String(index)) },
        files,
        own.map(({ source, title, changes }) => ({ name: source, message: title, changes })),
      );
      const requests = await Promise.all(
        own.map(async (seed, at): Promise<MergeRequest> => {
          const hours = 50 - at;
          return {
            iid: seed.number,
            title: seed.title,
            description: seed.description,
            source: seed.source,
            target: "main",
            author: seed.author,
            draft: seed.draft ?? false,
            state: seed.state ?? "opened",
            reviewers: seed.reviewers ?? [],
            approvedBy: seed.approvedBy ?? [],
            created: ago(hours),
            updated: ago(hours - 20),
            discussions: (seed.discussions ?? []).map((thread) => ({
              id: randomBytes(20).toString("hex"),
              notes: thread.notes.map(([author, body], place) =>
                newNote({ nextId }, author, body, hours - 10 - place, {
                  ...(thread.path && {
                    resolvable: true,
                    resolved: thread.resolved ?? false,
                    position: { new_path: thread.path, new_line: thread.line ?? 1 },
                  }),
                }),
              ),
            })),
            ...(seed.pipeline && {
              pipeline: {
                ...seed.pipeline,
                id: nextId(),
                sha: (await git("rev-parse", seed.source)).trim(),
              },
            }),
          };
        }),
      );
      return { id: index + 1, path, description, access, git, requests, url: "", nextId };
    }),
  );
}

export const requestUrl = ({ url }: Project, { iid }: MergeRequest) =>
  `${url}/-/merge_requests/${iid}`;
export const headOf = (project: Project, branch: string) =>
  asked(project.git("rev-parse", "--verify", "--quiet", `refs/heads/${branch}`));

/** One that ran for a commit before the last push says nothing about the request any more. */
export const pipelineOf = ({ pipeline }: MergeRequest, head: string | undefined) =>
  pipeline && pipeline.sha === head ? pipeline : undefined;

/** The jobs of a pipeline, each with an ID that says which one it is. */
export const jobsOf = (project: Project, { id, jobs }: { id: number } & PipelineSeed) =>
  jobs.map((job, index) => ({
    ...job,
    id: id * 100 + index,
    web_url: `${project.url}/-/jobs/${id * 100 + index}`,
  }));
