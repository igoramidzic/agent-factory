/** The REST API of the simulated GitLab, as far as chats and the codebase index use it. */

import { randomBytes } from "node:crypto";
import { PERSON } from "@af/chat-cases";
import {
  ago,
  asked,
  headOf,
  jobsOf,
  newNote,
  pipelineOf,
  requestUrl,
  type MergeRequest,
  type Project,
} from "./gitlab-projects";

export const NOT_FOUND = { status: 404 } as const;
export type Answer =
  { status: number } | { json: unknown; status?: number } | { text: string | Buffer };

/** What it answers, or nothing for what it does not know. `projects`: those that whoever asks can see. */
export async function rest(
  projects: Project[],
  method: string,
  path: string,
  query: URLSearchParams,
  body: Record<string, unknown>,
): Promise<Answer | undefined> {
  // The slashes of a project's path come encoded, which tells them from those of the route.
  const [, encoded, route] = /^\/api\/v4\/projects\/([^/]+)(\/.*)?$/.exec(path) ?? [];
  if (encoded) {
    const name = decodeURIComponent(encoded);
    const project = projects.find((entry) => entry.path === name || String(entry.id) === name);
    if (!project) return NOT_FOUND;
    const decoded = decodeURIComponent(route ?? "");
    const found = await ofProject(project, method, decoded, query, body);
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
  return;
}

/** What it answers about one project. */
async function ofProject(
  project: Project,
  method: string,
  route: string,
  query: URLSearchParams,
  body: Record<string, unknown>,
): Promise<Answer | undefined> {
  if (!route) return { json: projectJson(project) };
  if (method === "GET" && route.startsWith("/repository/"))
    return repository(project, route, query);
  return pipelines(project, route) ?? mergeRequests(project, method, route, query, body);
}

/** The parts of a route that a pattern names, or none. */
const parts = (route: string, pattern: RegExp) => pattern.exec(route)?.slice(1) ?? [];

/** Its files, branches and commits. */
async function repository(
  project: Project,
  route: string,
  query: URLSearchParams,
): Promise<Answer | undefined> {
  const { git } = project;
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
  const [branch] = parts(route, /^\/repository\/branches\/(.+)$/);
  if (branch) {
    const id = await headOf(project, branch);
    return id ? { json: { name: branch, commit: { id } } } : NOT_FOUND;
  }
  const [commit] = parts(route, /^\/repository\/commits\/(.+)$/);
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
  const [blob] = parts(route, /^\/repository\/blobs\/(\w+)\/raw$/);
  if (blob) {
    const text = await git("cat-file", "blob", blob).catch(() => undefined);
    return text === undefined ? NOT_FOUND : { text };
  }
  return;
}

/** What its pipelines did. */
function pipelines(project: Project, route: string): Answer | undefined {
  const [pipelineId] = parts(route, /^\/pipelines\/(\d+)\/jobs$/);
  const ran = project.requests.flatMap(({ pipeline }) => (pipeline ? [pipeline] : []));
  if (pipelineId) {
    const found = ran.find(({ id }) => id === Number(pipelineId));
    return found
      ? {
          json: jobsOf(project, found).map(({ log: _, ...job }) => ({
            ...job,
            allow_failure: false,
          })),
        }
      : NOT_FOUND;
  }
  const [jobId] = parts(route, /^\/jobs\/(\d+)\/trace$/);
  if (jobId) {
    const job = ran
      .flatMap((pipeline) => jobsOf(project, pipeline))
      .find(({ id }) => id === Number(jobId));
    return job ? { text: job.log ?? "Job succeeded\n" } : NOT_FOUND;
  }
  return;
}

/** Its merge requests, with their versions and discussions. */
async function mergeRequests(
  project: Project,
  method: string,
  route: string,
  query: URLSearchParams,
  body: Record<string, unknown>,
): Promise<Answer | undefined> {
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
  const [iid, rest] = parts(route, /^\/merge_requests\/(\d+)(.*)$/);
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
  const written = newNote(project, PERSON.username, String(body.body), 0);
  if (rest === "/notes") {
    request.discussions.push({ id: randomBytes(20).toString("hex"), notes: [written] });
    return { json: written, status: 201 };
  }
  const thread = request.discussions.find(({ id }) => rest === `/discussions/${id}/notes`);
  if (!thread) return;
  thread.notes.push({ ...written, resolvable: thread.notes[0]!.resolvable });
  return { json: written, status: 201 };
}

const projectJson = (project: Project) => ({
  id: project.id,
  path_with_namespace: project.path,
  description: project.description,
  default_branch: "main",
  web_url: project.url,
  archived: false,
  // A developer pushes. A reporter only reads.
  permissions: {
    project_access: { access_level: project.access === "write" ? 30 : 20 },
    group_access: null,
  },
});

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
          web_url: `${project.url}/-/pipelines/${pipeline.id}`,
        }
      : null,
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
