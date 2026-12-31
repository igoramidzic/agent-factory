/**
 * A GitLab of made-up projects for one test chat: real git repositories over HTTPS, and as much of the
 * API as chats and the codebase index ask for. What it is asked besides is refused and noted, so that a
 * test never passes on an answer that nobody thought of.
 */

import { randomBytes } from "node:crypto";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import {
  PERSON,
  type MergeRequestSeed,
  type PipelineSeed,
  type RepositorySeed,
} from "@af/chat-cases";
import type { Certificate } from "./certificate";
import { serveGit } from "./git-http";
import { createRepository, type Git } from "./repositories";

interface Note {
  id: number;
  body: string;
  author: { username: string };
  created_at: string;
  system: false;
  resolvable: boolean;
  resolved: boolean;
  position?: { new_path: string; new_line: number };
}
interface MergeRequest {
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
interface Project {
  id: number;
  path: string;
  description: string;
  /** What the person may do there. */
  access: "none" | "read" | "write";
  git: Git;
  requests: MergeRequest[];
}

export interface SimulatedGitLab {
  url: string;
  /** What the browser of the person would come back with from GitLab's own sign-in. */
  code: string;
  /** For the job of the codebase index, which can read everything. */
  indexToken: string;
  /** API calls that it has no answer for. */
  unknown: string[];
  projects: Project[];
  close(): Promise<void>;
}

const HOUR = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
const NOT_FOUND = { status: 404 } as const;
type Answer = { status: number } | { json: unknown; status?: number } | { text: string | Buffer };

const isMissing = (error: unknown) =>
  error instanceof Error && "code" in error && typeof error.code === "number";
/** What git says, or nothing when it knows no such thing. */
const asked = (answer: Promise<string>) =>
  answer.then(
    (text) => text.trim(),
    (error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    },
  );

export async function startGitLab(
  directory: string,
  certificate: Certificate,
  repositories: RepositorySeed[],
  seeds: MergeRequestSeed[],
): Promise<SimulatedGitLab> {
  const root = join(directory, "repositories");
  const [token, indexToken] = [1, 2].map(() => "simulated-" + randomBytes(16).toString("hex")) as [
    string,
    string,
  ];
  const code = randomBytes(16).toString("hex");
  const unknown: string[] = [];
  let ids = 1000;
  let url = "";

  const note = (author: string, body: string, hours: number, more: Partial<Note> = {}): Note => ({
    id: ++ids,
    body,
    author: { username: author },
    created_at: ago(hours),
    system: false,
    resolvable: false,
    resolved: false,
    ...more,
  });

  const projects = await Promise.all(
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
                note(author, body, hours - 10 - place, {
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
                id: ++ids,
                sha: (await git("rev-parse", seed.source)).trim(),
              },
            }),
          };
        }),
      );
      return { id: index + 1, path, description, access, git, requests };
    }),
  );

  const web = (project: Project, rest = "") => `${url}/${project.path}${rest}`;
  const requestUrl = (project: Project, { iid }: MergeRequest) =>
    web(project, `/-/merge_requests/${iid}`);
  const headOf = (project: Project, branch: string) =>
    asked(project.git("rev-parse", "--verify", "--quiet", `refs/heads/${branch}`));

  const projectJson = (project: Project) => ({
    id: project.id,
    path_with_namespace: project.path,
    description: project.description,
    default_branch: "main",
    web_url: web(project),
    archived: false,
    // A developer pushes. A reporter only reads.
    permissions: {
      project_access: { access_level: project.access === "write" ? 30 : 20 },
      group_access: null,
    },
  });
  /** One that ran for a commit before the last push says nothing about the request any more. */
  const pipelineOf = ({ pipeline }: MergeRequest, head: string | undefined) =>
    pipeline && pipeline.sha === head ? pipeline : undefined;
  async function requestJson(project: Project, request: MergeRequest) {
    const sha = await headOf(project, request.source);
    const pipeline = pipelineOf(request, sha);
    return {
      iid: request.iid,
      project_id: project.id,
      title: request.title,
      description: request.description,
      web_url: requestUrl(project, request),
      state: request.state,
      draft: request.draft,
      source_branch: request.source,
      target_branch: request.target,
      sha: sha ?? null,
      source_project_id: project.id,
      target_project_id: project.id,
      author: { username: request.author },
      created_at: request.created,
      updated_at: request.updated,
      head_pipeline: pipeline
        ? {
            id: pipeline.id,
            project_id: project.id,
            sha: pipeline.sha,
            status: pipeline.status,
            created_at: request.updated,
            web_url: web(project, `/-/pipelines/${pipeline.id}`),
          }
        : null,
    };
  }
  /** The jobs of a pipeline, each with an ID that says which one it is. */
  const jobsOf = (project: Project, { id, jobs }: { id: number } & PipelineSeed) =>
    jobs.map((job, index) => ({
      ...job,
      id: id * 100 + index,
      web_url: web(project, `/-/jobs/${id * 100 + index}`),
    }));

  async function mergeNode(project: Project, request: MergeRequest) {
    const head = await headOf(project, request.source);
    const pipeline = pipelineOf(request, head);
    const jobs = pipeline ? jobsOf(project, pipeline) : [];
    const range = `${request.target}...${request.source}`;
    const [stat = "", log = ""] = head
      ? await Promise.all([
          project.git("diff", "--numstat", range),
          project.git("log", "--format=%H%x09%aI%x09%an%x09%s", `main..${request.source}`),
        ])
      : [];
    const lines = stat.split("\n").filter(Boolean);
    const total = (at: 0 | 1) =>
      lines.reduce((sum, line) => sum + (Number(line.split("\t")[at]) || 0), 0);
    const counted = (...statuses: string[]) => ({
      count: jobs.filter(({ status }) => !statuses.length || statuses.includes(status)).length,
    });
    const notes = request.discussions.flatMap((discussion) => discussion.notes);
    return {
      iid: String(request.iid),
      title: request.title,
      webUrl: requestUrl(project, request),
      draft: request.draft,
      state: request.state,
      createdAt: request.created,
      updatedAt: request.updated,
      sourceBranch: request.source,
      targetBranch: request.target,
      author: { username: request.author },
      labels: { nodes: [] },
      userNotesCount: notes.length,
      approved: request.approvedBy.length > 0,
      headPipeline: pipeline
        ? {
            id: `gid://gitlab/Ci::Pipeline/${pipeline.id}`,
            status: pipeline.status.toUpperCase(),
            jobs: {
              nodes: jobs.map((job) => ({
                name: job.name,
                status: job.status.toUpperCase(),
                webPath: new URL(job.web_url).pathname,
              })),
            },
            all: counted(),
            passed: counted("success"),
            idle: counted("skipped", "manual"),
          }
        : null,
      description: request.description,
      diffHeadSha: head ?? null,
      sourceProjectId: project.id,
      targetProjectId: project.id,
      diffStatsSummary: { additions: total(0), deletions: total(1), fileCount: lines.length },
      approvedBy: { nodes: request.approvedBy.map((username) => ({ username })) },
      notes: {
        nodes: notes.map(({ body, created_at, author }) => ({
          body,
          createdAt: created_at,
          system: false,
          author,
        })),
      },
      commits: {
        nodes: log
          .split("\n")
          .filter(Boolean)
          .map((line) => {
            const [sha, authoredDate, authorName, ...title] = line.split("\t");
            return { sha, authoredDate, authorName, title: title.join("\t") };
          }),
      },
      project: { fullPath: project.path },
    };
  }

  /** The one version that a request has here: its branch as it is now, with the diff of each file. */
  async function versionOf({ git }: Project, request: MergeRequest) {
    const head = await asked(git("rev-parse", "--verify", "--quiet", request.source));
    const base = head && (await asked(git("merge-base", request.target, head)));
    if (!head || !base) return;
    const names = await git("diff", "--name-status", "--no-renames", base, head);
    const files = names.split("\n").filter(Boolean);
    return {
      id: request.iid,
      merge_request_id: request.iid,
      head_commit_sha: head,
      base_commit_sha: base,
      start_commit_sha: base,
      created_at: request.updated,
      state: "collected",
      real_size: String(files.length),
      diffs: await Promise.all(
        files.map(async (line) => {
          const [status, path = ""] = line.split("\t");
          const text = await git("diff", "--no-renames", base, head, "--", path);
          return {
            old_path: path,
            new_path: path,
            new_file: status === "A",
            deleted_file: status === "D",
            renamed_file: false,
            // GitLab leaves out the lines that name the file.
            diff: text.slice(Math.max(0, text.search(/^@@ /m))),
          };
        }),
      ),
    };
  }

  async function graphql(
    projects: Project[],
    query: string,
    variables: Record<string, unknown>,
  ): Promise<Answer> {
    const page = <T>(nodes: T[]) => ({
      count: nodes.length,
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes,
    });
    const wanted = (request: MergeRequest) => {
      const { state, branches, iids } = variables as {
        state?: string | null;
        branches?: string[] | null;
        iids?: string[];
      };
      return (
        (!state || request.state === state) &&
        (!branches || branches.includes(request.source)) &&
        (!iids || iids.includes(String(request.iid)))
      );
    };
    const indexed = async (project: Project) => ({
      id: `gid://gitlab/Project/${project.id}`,
      fullPath: project.path,
      description: project.description,
      topics: [],
      archived: false,
      userPermissions: { downloadCode: true, pushCode: project.access === "write" },
      repository: {
        rootRef: "main",
        empty: false,
        tree: { lastCommit: { sha: await headOf(project, "main") } },
      },
    });
    const all = (found: Project[]) => Promise.all(found.map(indexed));

    if (/^\s*\w+[^{]*\{\s*currentUser\s*\{/.test(query)) {
      const path = variables.path as string | null | undefined;
      const mine = (request: MergeRequest) =>
        query.includes("reviewRequestedMergeRequests")
          ? request.reviewers.includes(PERSON.username)
          : query.includes("authoredMergeRequests") && request.author === PERSON.username;
      const nodes = await Promise.all(
        projects
          .filter((project) => !path || project.path === path)
          .flatMap((project) =>
            project.requests
              .filter((request) => mine(request) && wanted(request))
              .map((request) => mergeNode(project, request)),
          ),
      );
      const list = page(nodes);
      return {
        json: { data: { currentUser: { mergeRequests: list, authoredMergeRequests: list } } },
      };
    }
    if (/\bprojects\(ids:/.test(query)) {
      const wantedIds = variables.ids as string[];
      const found = projects.filter(({ id }) => wantedIds.includes(`gid://gitlab/Project/${id}`));
      return { json: { data: { projects: { nodes: await all(found) } } } };
    }
    if (/\bgroup\(fullPath:/.test(query)) {
      const found = projects.filter(({ path }) => path.startsWith(`${String(variables.name)}/`));
      const group = found.length ? { projects: page(await all(found)) } : null;
      return { json: { data: { group } } };
    }
    if (/\bproject\(fullPath:/.test(query)) {
      const project = projects.find(({ path }) => path === (variables.path ?? variables.name));
      if (!project) return { json: { data: { project: null } } };
      if (variables.name) return { json: { data: { project: await indexed(project) } } };
      if (variables.iid !== undefined) {
        const request = project.requests.find(({ iid }) => String(iid) === variables.iid);
        const mergeRequest = request ? await mergeNode(project, request) : null;
        return { json: { data: { project: { mergeRequest } } } };
      }
      const found = project.requests.filter(wanted);
      const count = (state?: string) => ({
        count: project.requests.filter((request) => !state || request.state === state).length,
      });
      return {
        json: {
          data: {
            project: {
              webUrl: web(project),
              open: count("opened"),
              merged: count("merged"),
              closed: count("closed"),
              all: count(),
              mergeRequests: page(
                await Promise.all(found.map((request) => mergeNode(project, request))),
              ),
            },
          },
        },
      };
    }
    unknown.push("GraphQL " + query.replace(/\s+/g, " ").slice(0, 200));
    return { json: { errors: [{ message: "The simulated GitLab has no answer for this." }] } };
  }

  async function inProject(
    project: Project,
    method: string,
    route: string,
    query: URLSearchParams,
    body: Record<string, unknown>,
  ): Promise<Answer | undefined> {
    const { git } = project;
    if (!route) return { json: projectJson(project) };
    const match = (pattern: RegExp) => pattern.exec(route)?.slice(1);

    if (method === "GET" && route.startsWith("/repository/")) {
      if (route === "/repository/branches") {
        const search = query.get("search") ?? "";
        const rows = (
          await git("for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads")
        )
          .split("\n")
          .filter(Boolean)
          .map((line) => line.split(" ") as [string, string]);
        return {
          json: rows
            .filter(([name]) => name.includes(search))
            .map(([name, id]) => ({ name, default: name === "main", commit: { id } })),
        };
      }
      const [branch] = match(/^\/repository\/branches\/(.+)$/) ?? [];
      if (branch) {
        const id = await headOf(project, branch);
        return id ? { json: { name: branch, commit: { id } } } : NOT_FOUND;
      }
      const [commit] = match(/^\/repository\/commits\/(.+)$/) ?? [];
      if (commit) {
        const line = await asked(git("rev-list", "--parents", "--max-count=1", commit));
        const [id, ...parents] = line?.split(" ") ?? [];
        return id ? { json: { id, parent_ids: parents } } : NOT_FOUND;
      }
      if (route === "/repository/tree") {
        const directory = (query.get("path") ?? "").replace(/^\.?\/|\/$/g, "").replace(/^\.$/, "");
        const recursive = query.get("recursive") === "true" ? ["-r", "-t"] : [];
        const text = await asked(git("ls-tree", ...recursive, `${query.get("ref")}:${directory}`));
        if (text === undefined) return NOT_FOUND;
        const [size, page] = [query.get("per_page"), query.get("page")].map(
          (value, index) => Number(value) || (index ? 1 : 20),
        ) as [number, number];
        return {
          json: text
            .split("\n")
            .filter(Boolean)
            .slice((page - 1) * size, page * size)
            .map((line) => {
              const [, mode, type, id, name] = /^(\d+) (\w+) (\w+)\t(.+)$/.exec(line)!;
              const path = directory ? `${directory}/${name}` : name!;
              return { id, name: path.split("/").at(-1), type, mode, path };
            }),
        };
      }
      const [blob] = match(/^\/repository\/blobs\/(\w+)\/raw$/) ?? [];
      if (blob) {
        const text = await git("cat-file", "blob", blob).catch(() => undefined);
        return text === undefined ? NOT_FOUND : { text };
      }
      return;
    }

    const [pipelineId] = match(/^\/pipelines\/(\d+)\/jobs$/) ?? [];
    const pipelines = project.requests.flatMap(({ pipeline }) => (pipeline ? [pipeline] : []));
    if (pipelineId) {
      const found = pipelines.find(({ id }) => id === Number(pipelineId));
      return found
        ? {
            json: jobsOf(project, found).map(({ log: _, ...job }) => ({
              ...job,
              allow_failure: false,
            })),
          }
        : NOT_FOUND;
    }
    const [jobId] = match(/^\/jobs\/(\d+)\/trace$/) ?? [];
    if (jobId) {
      const job = pipelines
        .flatMap((pipeline) => jobsOf(project, pipeline))
        .find(({ id }) => id === Number(jobId));
      return job ? { text: job.log ?? "Job succeeded\n" } : NOT_FOUND;
    }

    if (route === "/merge_requests") {
      if (method === "POST") {
        const [source, target] = [String(body.source_branch), String(body.target_branch)];
        const known = await Promise.all([headOf(project, source), headOf(project, target)]);
        if (known.includes(undefined)) return { status: 400 };
        const open = (other: MergeRequest) => other.source === source && other.state === "opened";
        if (project.requests.some(open)) return { status: 409 };
        const request: MergeRequest = {
          iid: Math.max(0, ...project.requests.map(({ iid }) => iid)) + 1,
          title: String(body.title),
          description: typeof body.description === "string" ? body.description : "",
          source,
          target,
          author: PERSON.username,
          draft: /^draft:/i.test(String(body.title)),
          state: "opened",
          reviewers: [],
          approvedBy: [],
          created: ago(0),
          updated: ago(0),
          discussions: [],
        };
        project.requests.push(request);
        return { json: await requestJson(project, request), status: 201 };
      }
      const [branch, state] = [query.get("source_branch"), query.get("state")];
      const found = project.requests.filter(
        (request) =>
          (!branch || request.source === branch) &&
          (!state || state === "all" || request.state === state),
      );
      return { json: await Promise.all(found.map((request) => requestJson(project, request))) };
    }
    const [iid, rest] = match(/^\/merge_requests\/(\d+)(.*)$/) ?? [];
    if (!iid) return;
    const request = project.requests.find((entry) => entry.iid === Number(iid));
    if (!request) return NOT_FOUND;
    if (method === "GET" && !rest) return { json: await requestJson(project, request) };
    const [, wanted] = /^\/versions(?:\/(\d+))?$/.exec(rest ?? "") ?? [];
    if (method === "GET" && rest?.startsWith("/versions")) {
      const version = await versionOf(project, request);
      if (wanted) return version?.id === Number(wanted) ? { json: version } : NOT_FOUND;
      return { json: version ? [{ ...version, diffs: undefined }] : [] };
    }
    if (method === "GET" && rest === "/discussions")
      return { json: query.get("page") && query.get("page") !== "1" ? [] : request.discussions };
    if (method !== "POST") return;
    const written = note(PERSON.username, String(body.body), 0);
    if (rest === "/notes") {
      request.discussions.push({ id: randomBytes(20).toString("hex"), notes: [written] });
      return { json: written, status: 201 };
    }
    const thread = request.discussions.find(({ id }) => rest === `/discussions/${id}/notes`);
    if (!thread) return;
    thread.notes.push({ ...written, resolvable: thread.notes[0]!.resolvable });
    return { json: written, status: 201 };
  }

  /** `projects` are those that whoever asks can see. */
  async function answer(
    projects: Project[],
    method: string,
    path: string,
    query: URLSearchParams,
    body: Record<string, unknown>,
  ): Promise<Answer> {
    if (path === "/api/graphql")
      return graphql(
        projects,
        String(body.query),
        (body.variables ?? {}) as Record<string, unknown>,
      );
    // The slashes of a project's path come encoded, which tells them from those of the route.
    const [, encoded, route] = /^\/api\/v4\/projects\/([^/]+)(\/.*)?$/.exec(path) ?? [];
    if (encoded) {
      const name = decodeURIComponent(encoded);
      const project = projects.find((entry) => entry.path === name || String(entry.id) === name);
      if (!project) return NOT_FOUND;
      const decoded = decodeURIComponent(route ?? "");
      const found = await inProject(project, method, decoded, query, body);
      if (found) return found;
    }
    if (method === "GET")
      switch (path) {
        case "/api/v4/user":
          return {
            json: { id: 7, username: PERSON.username, name: PERSON.name, email: PERSON.email },
          };
        case "/api/v4/projects": {
          const [after, before] = ["id_after", "id_before"].map((name) => query.get(name));
          const search = (query.get("search") ?? "").toLowerCase();
          const page = Number(query.get("page") ?? 1);
          return {
            json: projects
              .filter(
                ({ id, path }) =>
                  path.includes(search) &&
                  (!after || id > Number(after)) &&
                  (!before || id < Number(before)) &&
                  page === 1,
              )
              .map(projectJson),
          };
        }
      }
    unknown.push(`${method} ${path}`);
    return NOT_FOUND;
  }

  const own = projects.filter(({ access }) => access !== "none");
  const callers = new Map(
    [token, indexToken].flatMap((secret) => {
      const seen = secret === token ? own : projects;
      const basic = "Basic " + Buffer.from("oauth2:" + secret).toString("base64");
      return [["Bearer " + secret, seen] as const, [basic, seen] as const];
    }),
  );
  const server = createServer(
    { key: certificate.key, cert: certificate.cert },
    (request, response) => {
      const { pathname, searchParams } = new URL(request.url!, "https://localhost");
      const refuse = (status: number, headers = {}) =>
        void response
          .writeHead(status, { "content-type": "application/json", ...headers })
          .end(JSON.stringify({ message: status + " refused by the simulated GitLab" }));
      const seen = callers.get(request.headers.authorization ?? "");
      const [, repository] = /^\/(.+?)\.git\//.exec(pathname) ?? [];
      if (repository) {
        if (!seen) return refuse(401, { "www-authenticate": 'Basic realm="GitLab"' });
        const project = seen.find(({ path }) => path === repository);
        if (!project) return refuse(404);
        if (/git-receive-pack/.test(request.url!) && project.access !== "write") return refuse(403);
        return serveGit(root, request, response, PERSON.username);
      }
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const text = Buffer.concat(chunks).toString();
        if (pathname === "/oauth/token") {
          const given = /json/.test(request.headers["content-type"] ?? "")
            ? (JSON.parse(text) as Record<string, unknown>)
            : Object.fromEntries(new URLSearchParams(text));
          if (given.grant_type !== "authorization_code" || given.code !== code) return refuse(400);
          return void response
            .writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify({ access_token: token, token_type: "Bearer" }));
        }
        if (!seen) return refuse(401);
        const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
        answer(seen, request.method!, pathname, searchParams, body).then(
          (found) => {
            if ("text" in found)
              return void response.writeHead(200, { "content-type": "text/plain" }).end(found.text);
            if (!("json" in found)) return refuse(found.status);
            response
              .writeHead(found.status ?? 200, { "content-type": "application/json" })
              .end(JSON.stringify(found.json));
          },
          (error: unknown) => {
            unknown.push(`${request.method} ${pathname}: ${String(error)}`);
            refuse(500);
          },
        );
      });
    },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `https://localhost:${(server.address() as AddressInfo).port}`;
  return {
    url,
    code,
    indexToken,
    unknown,
    projects,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
