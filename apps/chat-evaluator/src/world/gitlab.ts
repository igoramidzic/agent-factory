/**
 * A GitLab of made-up projects for one test chat: real git repositories over HTTPS, and as much of the
 * API as chats and the codebase index ask for. What it is asked besides is refused and noted, so that a
 * test never passes on an answer that nobody thought of.
 */

import { randomBytes } from "node:crypto";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { PERSON, type MergeRequestSeed, type RepositorySeed } from "@af/chat-cases";
import type { Certificate } from "./certificate";
import { serveGit } from "./git-http";
import { graphql } from "./gitlab-graphql";
import { createProjects, type Project } from "./gitlab-projects";
import { NOT_FOUND, rest, type Answer } from "./gitlab-rest";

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
  const projects = await createProjects(directory, root, repositories, seeds);

  /** `projects` are those that whoever asks can see. */
  async function answer(
    projects: Project[],
    method: string,
    path: string,
    query: URLSearchParams,
    body: Record<string, unknown>,
  ): Promise<Answer> {
    if (path === "/api/graphql") {
      const text = String(body.query);
      const found = await graphql(
        projects,
        text,
        (body.variables ?? {}) as Record<string, unknown>,
      );
      if (found) return found;
      unknown.push("GraphQL " + text.replace(/\s+/g, " ").slice(0, 200));
      return { json: { errors: [{ message: "The simulated GitLab has no answer for this." }] } };
    }
    const found = await rest(projects, method, path, query, body);
    if (found) return found;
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
  const url = `https://localhost:${(server.address() as AddressInfo).port}`;
  for (const project of projects) project.url = `${url}/${project.path}`;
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
