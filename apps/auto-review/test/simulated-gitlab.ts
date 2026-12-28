import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { createGitFixture } from "@af/core/testing";

export interface SimulatedPerson {
  id: number;
  username: string;
  /** GitLab's own numbers: 20 is a Reporter, 30 a Developer. 0 sees nothing. */
  level: number;
}
interface SimulatedNote {
  id: number;
  body: string;
  author: { username: string };
  created_at: string;
  system: boolean;
  resolvable: boolean;
  resolved: boolean;
  position?: Record<string, string | number>;
  reactions?: string[];
}
interface SimulatedRequest {
  iid: number;
  title: string;
  description: string;
  source: string;
  target: string;
  author: string;
  draft: boolean;
  state: "opened" | "merged" | "closed";
  /** When it was opened, last pushed to, and last changed in any way. */
  created: Date;
  pushed: Date;
  updated: Date;
  /** Reactions to the request itself. */
  awards: { id: number; name: string; user: { id: number } }[];
  discussions: { id: string; notes: SimulatedNote[] }[];
}

/**
 * One GitLab project in a group, served over HTTP from a real git repository: enough of the API to
 * read a merge request, its diff and the code, and to comment on it by GitLab's own rules.
 */
export async function simulatedGitLab(
  files: Record<string, string>,
  people: Record<string, SimulatedPerson>,
  slug = "acme/shop",
) {
  const repository = await createGitFixture(files);
  /** What was read since the last change. A process for each call would take most of a test's time. */
  const known = new Map<string, string>();
  const run = (args: string[]) =>
    execFileSync("git", args, { cwd: repository.path, encoding: "utf8", maxBuffer: 32 << 20 });
  const git = (...args: string[]) => {
    known.clear();
    return run(args);
  };
  const read = (...args: string[]) => {
    const key = args.join("\0");
    const value = known.get(key) ?? run(args);
    known.set(key, value);
    return value;
  };
  const requests = new Map<number, SimulatedRequest>();
  /** Every call, as `METHOD /path`, with who made it. */
  const calls: { call: string; by: string | undefined; body: unknown }[] = [];
  let failures: {
    start: string;
    status: number;
    times: number;
    headers: Record<string, string>;
  }[] = [];
  let ids = 100;
  let instance = "";

  const head = (request: SimulatedRequest) => read("rev-parse", request.source).trim();
  const base = (request: SimulatedRequest) =>
    read("merge-base", request.target, request.source).trim();
  /** Each file of the change, its patch without the lines that name the file. */
  function diffs(request: SimulatedRequest) {
    const text = read("diff", "--no-color", "--no-ext-diff", "-M", base(request), head(request));
    return text
      .split(/^diff --git /m)
      .slice(1)
      .map((part) => {
        const [, before, after] = /^a\/(.+?) b\/(.+)$/m.exec(part)!;
        const hunks = part.search(/^@@ /m);
        return {
          old_path: before!,
          new_path: after!,
          new_file: /^new file mode/m.test(part),
          deleted_file: /^deleted file mode/m.test(part),
          renamed_file: /^rename from/m.test(part),
          diff: hunks < 0 ? "" : part.slice(hunks),
        };
      });
  }
  /** GitLab only takes a comment on a line that the diff shows. */
  function placed(request: SimulatedRequest, position: Record<string, string | number>) {
    const file = diffs(request).find(({ new_path }) => new_path === position.new_path);
    let [old, now] = [0, 0];
    for (const line of file?.diff.split("\n") ?? []) {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
      if (hunk) {
        [old, now] = [Number(hunk[1]), Number(hunk[2])];
        continue;
      }
      const at = {
        old_line: line.startsWith("+") ? undefined : old,
        new_line: line.startsWith("-") ? undefined : now,
      };
      if (at.old_line === position.old_line && at.new_line === position.new_line) return true;
      if (!line.startsWith("+")) old++;
      if (!line.startsWith("-")) now++;
    }
    return false;
  }

  function answer(method: string, url: URL, body: Record<string, unknown>, me: SimulatedPerson) {
    const path = decodeURIComponent(url.pathname);
    const query = url.searchParams;
    const project = {
      id: 1,
      path_with_namespace: slug,
      web_url: `${instance}/${slug}`,
      default_branch: "main",
      permissions: { project_access: { access_level: me.level } },
    };
    if (path === "/user") return { id: me.id, username: me.username };
    if (path === "/projects") return me.level >= 30 ? [project] : [];
    const group = slug.slice(0, slug.lastIndexOf("/"));
    const listed = (request: SimulatedRequest) => ({
      iid: request.iid,
      project_id: 1,
      title: request.title,
      web_url: `${instance}/${slug}/-/merge_requests/${request.iid}`,
      references: { full: `${slug}!${request.iid}` },
      state: request.state,
      draft: request.draft,
      description: request.description,
      source_branch: request.source,
      target_branch: request.target,
      sha: head(request),
      source_project_id: 1,
      target_project_id: 1,
      author: { username: request.author },
      created_at: request.created.toISOString(),
      updated_at: request.updated.toISOString(),
      head_pipeline: null,
    });
    const root = `/projects/${slug}`;
    if (
      me.level >= 20 &&
      [`/groups/${group}/merge_requests`, root + "/merge_requests"].includes(path)
    )
      return [...requests.values()]
        .filter(({ updated }) => updated >= new Date(query.get("updated_after")!))
        .sort((a, b) => a.updated.getTime() - b.updated.getTime())
        .map(listed);
    if (path === "/api/graphql") {
      const { number } = body.variables as { number: string };
      const found = requests.get(Number(number));
      const nodes = found?.discussions.map(({ id, notes }) => ({
        id: "gid://gitlab/Discussion/" + id,
        resolved: notes[0]!.resolved,
        opening: {
          nodes: notes.slice(0, 1).map((note) => ({
            id: "gid://gitlab/DiffNote/" + note.id,
            awardEmoji: { nodes: (note.reactions ?? []).map((name) => ({ name })) },
          })),
        },
        replies: {
          nodes: notes.map(({ system, body, author }) => ({
            system,
            body,
            author: { ...author, bot: false },
          })),
        },
      }));
      const discussions = { pageInfo: { hasNextPage: false, endCursor: null }, nodes };
      const mergeRequest = found && {
        state: found.state,
        diffHeadSha: head(found),
        discussions,
      };
      return { data: { project: { mergeRequest: mergeRequest ?? null } } };
    }
    if (me.level < 20 || !path.startsWith(root)) return 404;
    const route = path.slice(root.length);
    if (!route) return project;
    const match = (pattern: RegExp) => pattern.exec(route)?.slice(1);

    const commit = match(/^\/repository\/(?:commits|branches)\/(.+)$/)?.[0];
    if (commit) {
      const id = read("rev-parse", commit + "^{commit}").trim();
      return { id, commit: { id }, parent_ids: [] };
    }
    if (route === "/repository/tree") {
      const directory = query.get("path") ?? "";
      const recursive = query.get("recursive") === "true" ? ["-r", "-t"] : [];
      const at = directory ? `${query.get("ref")}:${directory}` : query.get("ref")!;
      return read("ls-tree", ...recursive, at)
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [, mode, type, id, name] = /^(\d+) (\w+) (\w+)\t(.+)$/.exec(line)!;
          return { id, name, type, mode, path: directory ? `${directory}/${name}` : name };
        });
    }
    const blob = match(/^\/repository\/blobs\/(\w+)\/raw$/)?.[0];
    if (blob) return Buffer.from(read("cat-file", "blob", blob));

    const [iid, rest] = match(/^\/merge_requests\/(\d+)(.*)$/) ?? [];
    const request = requests.get(Number(iid));
    if (!request) return 404;
    if (!rest) return listed(request);
    const version = {
      id: parseInt(head(request).slice(0, 8), 16),
      merge_request_id: 70,
      base_commit_sha: base(request),
      start_commit_sha: read("rev-parse", request.target).trim(),
      head_commit_sha: head(request),
      created_at: request.pushed.toISOString(),
      state: "collected",
      real_size: String(diffs(request).length),
    };
    if (rest === "/versions") return [version];
    if (rest.startsWith("/versions/")) return { ...version, diffs: diffs(request) };
    if (rest === "/discussions" && method === "GET") return request.discussions;

    if (rest === "/award_emoji") {
      if (method === "GET") return request.awards;
      const award = { id: ++ids, name: String(body.name), user: { id: me.id } };
      if (request.awards.some(({ name, user }) => name === award.name && user.id === me.id))
        return 404;
      request.awards.push(award);
      return award;
    }
    if (rest.startsWith("/award_emoji/")) {
      const at = request.awards.findIndex(
        ({ id, user }) => rest === "/award_emoji/" + id && user.id === me.id,
      );
      if (at < 0) return 404;
      request.awards.splice(at, 1);
      return 204;
    }

    const write = (resolvable: boolean): SimulatedNote => ({
      id: ++ids,
      body: String(body.body),
      author: { username: me.username },
      created_at: new Date().toISOString(),
      system: false,
      resolvable,
      resolved: false,
    });
    if (rest === "/discussions") {
      const position = body.position as SimulatedNote["position"];
      if (position && !placed(request, position)) return 400;
      const discussion = {
        id: "d" + ++ids,
        notes: [{ ...write(true), ...(position && { position }) }],
      };
      request.discussions.push(discussion);
      return discussion;
    }
    if (rest === "/notes") {
      const note = write(false);
      request.discussions.push({ id: "d" + note.id, notes: [note] });
      return note;
    }
    const discussion = request.discussions.find(({ id }) => rest === "/discussions/" + id);
    if (discussion) {
      for (const note of discussion.notes) note.resolved = body.resolved === true;
      return discussion;
    }
    const note = request.discussions
      .flatMap(({ notes }) => notes)
      .find(({ id }) => rest === "/notes/" + id);
    if (note?.author.username !== me.username) return 404;
    note.body = String(body.body);
    return note;
  }

  const server = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      const url = new URL(incoming.url!.replace("/api/v4", ""), "http://localhost");
      const text = Buffer.concat(chunks).toString();
      const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      const me = people[incoming.headers.authorization?.replace("Bearer ", "") ?? ""];
      const call = `${incoming.method} ${decodeURIComponent(url.pathname).replace("/projects/" + slug, "")}`;
      calls.push({ call, by: me?.username, body });
      const failure = failures.find(({ start, times }) => times > 0 && call.startsWith(start));
      if (failure) failure.times--;
      const reply = failure?.status ?? (me ? answer(incoming.method!, url, body, me) : 401);
      if (reply === 204) return outgoing.writeHead(204).end();
      if (typeof reply === "number") {
        outgoing.writeHead(reply, { "content-type": "application/json", ...failure?.headers });
        return outgoing.end(JSON.stringify({ message: "refused" }));
      }
      const raw = Buffer.isBuffer(reply);
      outgoing.writeHead(200, { "content-type": raw ? "text/plain" : "application/json" });
      return outgoing.end(raw ? reply : JSON.stringify(reply));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  instance = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  /** Commits files to a branch, which starts at `main` when it is new. Null removes one. */
  function push(branch: string, changes: Record<string, string | null>, message = "Change it") {
    const exists = git("branch", "--list", branch).trim();
    git("checkout", "--quiet", ...(exists ? [branch] : ["-b", branch, "main"]));
    for (const [path, text] of Object.entries(changes)) {
      if (text === null) git("rm", "--quiet", path);
      else {
        const file = join(repository.path, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text);
        git("add", path);
      }
    }
    git("commit", "--quiet", "--message", message);
    const sha = git("rev-parse", "HEAD").trim();
    git("checkout", "--quiet", "main");
    for (const request of requests.values())
      if (request.source === branch) request.pushed = request.updated = new Date();
    return sha;
  }

  return {
    url: instance,
    slug,
    git,
    calls,
    /** Answers the next calls that start like this with a status instead. */
    fail: (start: string, status: number, times = Infinity, headers: Record<string, string> = {}) =>
      failures.push({ start, status, times, headers }),
    recover: () => (failures = []),
    push,
    open(iid: number, source: string, changes: Partial<SimulatedRequest> = {}) {
      const request: SimulatedRequest = {
        iid,
        source,
        target: "main",
        title: "Retry charges",
        description: "",
        author: "ada",
        draft: false,
        state: "opened",
        discussions: [],
        awards: [],
        created: new Date(),
        pushed: new Date(),
        updated: new Date(),
        ...changes,
      };
      requests.set(iid, request);
      return request;
    },
    /** What people see: the open and resolved threads, and the plain comments. */
    notes: (iid: number) =>
      requests.get(iid)!.discussions.flatMap(({ id, notes }) =>
        notes.map(({ body, author, resolved, position }) => ({
          thread: id,
          by: author.username,
          body,
          resolved,
          line: position && (position.new_line ?? position.old_line),
        })),
      ),
    /** The reactions to the request itself, by name. */
    awards: (iid: number) => requests.get(iid)!.awards.map(({ name }) => name),
    award: (iid: number, name: string, userId: number) =>
      requests.get(iid)!.awards.push({ id: ++ids, name, user: { id: userId } }),
    say(iid: number, thread: string, username: string, body: string) {
      const { notes } = requests.get(iid)!.discussions.find(({ id }) => id === thread)!;
      notes.push({
        id: ++ids,
        body,
        author: { username },
        created_at: new Date().toISOString(),
        system: false,
        resolvable: true,
        resolved: false,
      });
    },
    resolve(iid: number, thread: string) {
      for (const note of requests.get(iid)!.discussions.find(({ id }) => id === thread)!.notes)
        note.resolved = true;
    },
    /** Reacts to the first comment of a thread, in place of what was there. */
    react(iid: number, thread: string, ...reactions: string[]) {
      requests.get(iid)!.discussions.find(({ id }) => id === thread)!.notes[0]!.reactions =
        reactions;
    },
    remove(iid: number, thread: string) {
      const request = requests.get(iid)!;
      request.discussions = request.discussions.filter(({ id }) => id !== thread);
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await repository.cleanup();
    },
  };
}
