import { createHash } from "node:crypto";
import {
  commitShaSchema,
  discussionPageSchema,
  discussionSelectionSchema,
  type DiscussionWrite,
  type DiscussionSelection,
  gitlabProjectPathSchema,
  reviewPinSchema,
  sameReviewPin,
  safePath,
  sensitive,
  type DiscussionPage,
  type ReviewDetail,
  type ReviewDetailQuery,
  type ReviewDiff,
  type ReviewKey,
  type ReviewList,
  type ReviewPin,
} from "@af/core";
import { reviewCi, readJobExcerpt, type HeadPipeline } from "./review-ci";
import type { ReviewJobRef } from "@af/core";
import { ScmError, type GitLabApiOptions } from "./api";

interface Person {
  id: number;
  username: string;
}
interface MR {
  id: number;
  project_id: number;
  iid: number;
  web_url: string;
  title: string;
  draft: boolean;
  author: Person;
  updated_at: string;
  created_at: string;
  state: string;
  source_project_id: number | null;
  target_project_id: number;
  source_branch: string;
  target_branch: string;
  sha: string;
  diff_refs?: { base_sha: string; start_sha: string; head_sha: string };
  reviewers?: Person[];
  has_conflicts?: boolean;
  detailed_merge_status?: string;
  head_pipeline?: HeadPipeline;
}
interface Version {
  id: number;
  merge_request_id: number;
  base_commit_sha: string;
  start_commit_sha: string;
  head_commit_sha: string;
  state: string;
  real_size: string;
}
interface Change {
  old_path: string;
  new_path: string;
  new_file: boolean;
  deleted_file: boolean;
  renamed_file: boolean;
  diff: string;
  collapsed?: boolean;
  too_large?: boolean;
  binary?: boolean;
}
interface Note {
  id: number;
  author: Person;
  body: string;
  created_at: string;
  system: boolean;
  internal?: boolean;
  confidential?: boolean;
  updated_at?: string;
  resolvable?: boolean;
  resolved?: boolean;
  resolved_at?: string | null;
  position?: {
    base_sha: string;
    start_sha: string;
    head_sha: string;
    old_path: string;
    new_path: string;
    old_line?: number;
    new_line?: number;
  };
}
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
type Thread = { id: string; notes: Note[] };
type Approvals = { approved?: boolean; approvals_left?: number; approved_by?: { user: Person }[] };
function fail(status = 502): never {
  throw new ScmError("GitLab review unavailable.", status);
}
const size = 25;
const positive = (id: number) => Number.isSafeInteger(id) && id > 0;
const clean = (value: string) => (sensitive.test(value) ? "[protected]" : value);
const login = (person: Person) => clean(person.username);
const pathFor = ({ project, iid }: ReviewKey) => `/projects/${project}/merge_requests/${iid}`;

function parseLink(instance: string, url: string) {
  // Match raw characters first. URL normalization can erase traversal and backslashes.
  if (!url.startsWith(instance + "/")) fail(400);
  const match = /^([\w./-]+)\/-\/merge_requests\/([1-9]\d*)\/?$/.exec(
    url.slice(instance.length + 1),
  );
  const slug = gitlabProjectPathSchema.safeParse(match?.[1]).data;
  const iid = Number(match?.[2]);
  if (!slug || !positive(iid) || sensitive.test(slug)) fail(400);
  return { slug, iid };
}
function matches(mr: MR, v: Version) {
  const refs = mr.diff_refs;
  return (
    v.merge_request_id === mr.id &&
    v.head_commit_sha === mr.sha &&
    refs?.head_sha === mr.sha &&
    refs.base_sha === v.base_commit_sha &&
    refs.start_sha === v.start_commit_sha
  );
}
function pinFor(mr: MR, v?: Version): ReviewPin | null {
  if (!v || !matches(mr, v)) return null;
  return (
    reviewPinSchema.safeParse({
      project: mr.project_id,
      iid: mr.iid,
      source: mr.source_branch,
      target: mr.target_branch,
      state: mr.state,
      version: v.id,
      base: v.base_commit_sha,
      start: v.start_commit_sha,
      head: v.head_commit_sha,
    }).data ?? null
  );
}
function discussions(
  threads: Thread[],
  pin: ReviewPin | null,
  next: number | null,
): DiscussionPage {
  let remaining = 64000;
  let partial = false;
  const result: DiscussionPage["threads"] = [];
  for (const thread of threads) {
    let complete = true;
    const notes: DiscussionPage["threads"][number]["notes"] = [];
    let unresolved: boolean | null = null;
    for (const n of thread.notes) {
      if (n.system || n.internal || n.confidential) {
        if (thread.notes[0] === n) complete = false;
        continue;
      }
      if (remaining <= 0) {
        complete = false;
        partial = true;
        break;
      }
      const p = n.position;
      const side = p?.new_line ? "new" : "old";
      const path = side === "new" ? p?.new_path : p?.old_path;
      const line = side === "new" ? p?.new_line : p?.old_line;
      const anchor =
        path && safePath(path) && line && positive(line) ? ({ path, line, side } as const) : null;
      const current =
        pin && p?.head_sha === pin.head && p.base_sha === pin.base && p.start_sha === pin.start;
      const body = clean(n.body);
      const excerpt = body.slice(0, Math.min(remaining, 4000));
      remaining -= excerpt.length + 100;
      if (body !== excerpt) partial = true;
      if (
        body !== excerpt ||
        body === "[protected]" ||
        (p && !anchor) ||
        (n.resolvable && typeof n.resolved !== "boolean")
      )
        complete = false;
      if (n.resolvable) unresolved = !!unresolved || n.resolved !== true;
      notes.push({
        id: n.id,
        author: login(n.author),
        created: n.created_at,
        body: excerpt + (body === excerpt ? "" : "…"),
        anchor,
        placement: !anchor ? "unplaced" : current ? "current" : "outdated",
      });
    }
    if (notes.length) {
      // A version covers the entire visible thread, never just a shortened excerpt.
      // Edited notes invalidate the selection even when their IDs do not change.
      const version =
        complete && /^[A-Za-z0-9_-]{1,128}$/.test(thread.id)
          ? digest(
              JSON.stringify([
                thread.id,
                unresolved,
                notes,
                thread.notes
                  .filter((n) => !n.system && !n.internal && !n.confidential)
                  .map((n) => [n.author.id, n.updated_at, n.resolved, n.resolved_at]),
              ]),
            )
          : undefined;
      result.push({ id: thread.id, unresolved, notes, version });
    }
  }
  return { threads: result, next, partial };
}

// Only hunk contents get line numbers. Keep the old side of deletions and renames.
function patch(changes: Change[], version: Version): ReviewDiff {
  const files: ReviewDiff["files"] = [];
  let budget = 256000;
  let remainingLines = 5000;
  let partial =
    version.state !== "collected" ||
    Number(version.real_size) !== changes.length ||
    changes.length > 200;
  for (const file of changes.slice(0, 200)) {
    const oldPath = clean(file.old_path),
      newPath = clean(file.new_path);
    const diff = file.diff || "";
    const omitted =
      !safePath(oldPath) || !safePath(newPath) || sensitive.test(diff)
        ? "protected"
        : file.too_large || !remainingLines || diff.length > 64000 || diff.length > budget
          ? "too large"
          : file.collapsed
            ? "collapsed"
            : file.binary || /^(Binary files |GIT binary patch)/m.test(diff)
              ? "binary"
              : !diff
                ? "unavailable"
                : null;
    const lines: ReviewDiff["files"][number]["lines"] = [];
    if (!omitted) {
      budget -= diff.length;
      let before = 0,
        after = 0,
        inside = false;
      for (const text of diff.split("\n")) {
        if (!remainingLines) {
          partial = true;
          break;
        }
        remainingLines--;
        const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
        if (hunk) {
          before = Number(hunk[1]);
          after = Number(hunk[2]);
          inside = true;
          lines.push({ old: null, new: null, text });
        } else if (inside && /^[ +-]/.test(text)) {
          lines.push({
            old: text.startsWith("+") ? null : before++,
            new: text.startsWith("-") ? null : after++,
            text,
          });
        }
      }
    }
    if (!lines.length) partial = true;
    files.push({
      oldPath,
      newPath,
      omitted: omitted ?? (lines.length ? null : "unavailable"),
      status: file.new_file
        ? "added"
        : file.deleted_file
          ? "removed"
          : file.renamed_file
            ? "renamed"
            : "modified",
      lines,
    });
  }
  return { files, partial };
}

/** One linked personal identity. No redirects or response cache. */
export async function personalReviews(options: GitLabApiOptions, subject: string) {
  const instance = options.url.replace(/\/+$/, "");
  async function get<T>(path: string): Promise<{ data: T; more: boolean }> {
    const response = await (options.fetch ?? fetch)(instance + "/api/v4" + path, {
      method: "GET",
      headers: { Authorization: "Bearer " + options.token },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      fail(response.status);
    }
    const stream = (response.body as ReadableStream<Uint8Array> | null)?.getReader();
    if (!stream) fail();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const { value, done } = await stream.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 6 * 1024 * 1024) {
        await stream.cancel();
        fail(413);
      }
      chunks.push(value);
    }
    const data = JSON.parse(Buffer.concat(chunks).toString()) as T;
    const next = response.headers.get("x-next-page");
    return { data, more: next === null ? Array.isArray(data) && data.length >= size : !!next };
  }
  const me = (await get<Person>("/user")).data;
  if (!positive(me.id) || String(me.id) !== subject) fail(403);
  function row(m: MR) {
    const { slug, iid } = parseLink(instance, m.web_url);
    if (m.iid !== iid || !positive(m.project_id)) fail();
    return {
      slug,
      iid,
      project: m.project_id,
      title: clean(m.title),
      updated: m.updated_at,
      author: login(m.author),
      draft: m.draft,
    };
  }
  async function project(id: string | number) {
    const { data } = await get<{
      id: number;
      path_with_namespace: string;
      web_url: string;
      archived?: boolean;
      permissions?: {
        project_access?: { access_level: number } | null;
        group_access?: { access_level: number } | null;
      };
    }>("/projects/" + encodeURIComponent(id));
    if (
      !positive(data.id) ||
      data.web_url !== instance + "/" + data.path_with_namespace ||
      (typeof id === "string" ? id !== data.path_with_namespace : id !== data.id)
    )
      fail(404);
    return data;
  }
  async function read(key: ReviewKey, slug?: string) {
    const { data: m } = await get<MR>(pathFor(key));
    if (
      m.project_id !== key.project ||
      m.target_project_id !== key.project ||
      m.iid !== key.iid ||
      !positive(m.id) ||
      (row(m).slug !== slug && slug !== undefined) ||
      sensitive.test(m.source_branch) ||
      sensitive.test(m.target_branch)
    )
      fail(404);
    return m;
  }
  const latest = async (key: ReviewKey) =>
    (await get<Version[]>(pathFor(key) + "/versions?per_page=1")).data[0];
  async function verify(pin: ReviewPin) {
    const [v, m] = await Promise.all([latest(pin), read(pin)]);
    const current = pinFor(m, v);
    if (!current || m.source_project_id !== pin.project || !sameReviewPin(current, pin)) fail(409);
    return m;
  }
  async function notes(key: ReviewKey, page: number) {
    const { data, more } = await get<Thread[]>(
      pathFor(key) + `/discussions?per_page=${size}&page=${page}`,
    );
    return { data, next: more ? page + 1 : null };
  }
  async function discussion(key: ReviewKey, id: string, pin: ReviewPin | null = null) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) fail(409);
    const { data } = await get<Thread>(pathFor(key) + "/discussions/" + id);
    if (data.id !== id) fail(409);
    const thread = discussionPageSchema.parse(discussions([data], pin, null)).threads[0];
    if (!thread) fail(409);
    const mine = data.notes
      .filter((n) => !n.system && !n.internal && !n.confidential && n.author.id === me.id)
      .map((n) => ({ id: n.id, digest: digest(n.body) }));
    return { thread, mine };
  }
  return {
    instance,
    discussion,
    async selected(pin: ReviewPin, selection: DiscussionSelection) {
      if (pin.state !== "opened" || !discussionSelectionSchema.safeParse(selection).success)
        fail(409);
      const threads: DiscussionPage["threads"] = [];
      let length = 0;
      for (const { id, version } of selection) {
        const { thread } = await discussion(pin, id, pin);
        length += JSON.stringify(thread).length;
        if (
          thread.version !== version ||
          !thread.unresolved ||
          thread.notes.some((n) => n.placement === "outdated")
        )
          fail(409);
        if (length > 24000) fail(413);
        threads.push(thread);
      }
      await verify(pin);
      return threads;
    },
    async discussionAccess(pin: ReviewPin, slug: string) {
      const p = await project(pin.project);
      const mr = await verify(pin);
      if (row(mr).slug !== slug || p.path_with_namespace !== slug || mr.state !== "opened")
        fail(409);
      const level = Math.max(
        p.permissions?.project_access?.access_level ?? 0,
        p.permissions?.group_access?.access_level ?? 0,
      );
      if (p.archived || !(level >= 20)) return null;
      return { actor: me.id, login: login(me), canResolve: level >= 30 || mr.author.id === me.id };
    },
    async sendDiscussion(input: DiscussionWrite) {
      const reply = input.action === "reply";
      const path = pathFor(input.pin) + "/discussions/" + input.thread.id + (reply ? "/notes" : "");
      const response = await (options.fetch ?? fetch)(instance + "/api/v4" + path, {
        method: reply ? "POST" : "PUT",
        headers: { Authorization: "Bearer " + options.token, "Content-Type": "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify(
          input.action === "reply"
            ? { body: input.body }
            : { resolved: input.action === "resolve" },
        ),
      });
      await response.body?.cancel();
      if (response.status === (reply ? 201 : 200)) return "confirmed" as const;
      if ([400, 401, 403, 404, 409, 422, 429].includes(response.status)) return "rejected" as const;
      return "uncertain" as const;
    },
    async list(role: "authored" | "requested", page: number): Promise<ReviewList> {
      const filter = role === "authored" ? "author_id" : "reviewer_id";
      const { data, more } = await get<MR[]>(
        `/merge_requests?scope=all&state=opened&${filter}=${me.id}&order_by=updated_at&sort=desc&per_page=${size}&page=${page}`,
      );
      const items = new Map<string, ReviewList["items"][number]>();
      for (const mr of data) {
        if (
          mr.state !== "opened" ||
          (role === "authored"
            ? mr.author.id !== me.id
            : mr.reviewers && !mr.reviewers.some((r) => r.id === me.id))
        )
          continue;
        const item = row(mr);
        items.set(item.project + "/" + item.iid, item);
      }
      return { items: [...items.values()], next: more ? page + 1 : null };
    },
    async open(url: string) {
      const { slug, iid } = parseLink(instance, url);
      const key = { project: (await project(slug)).id, iid };
      await read(key, slug);
      return key;
    },
    async detail(
      key: ReviewDetailQuery,
      features: { ci?: boolean; traces?: boolean } = {},
    ): Promise<ReviewDetail> {
      const p = await project(key.project);
      const m = await read(key, p.path_with_namespace);
      const fork = m.source_project_id !== key.project;
      const [v, threads, approvals] = await Promise.all([
        fork ? undefined : latest(key),
        notes(key, 1),
        get<Approvals>(pathFor(key) + "/approvals")
          .then(({ data: a }) => ({
            approved: a.approved ?? null,
            remaining: a.approvals_left ?? null,
            by: a.approved_by?.map((r) => login(r.user)) ?? [],
          }))
          .catch((error: unknown) => {
            if (error instanceof ScmError && [401, 429].includes(error.status ?? 0)) throw error;
            return null;
          }),
      ]);
      const pin = pinFor(m, v);
      const ci =
        features.ci && pin
          ? await reviewCi(get, p.web_url, pin, m.head_pipeline, features.traces === true)
          : undefined;
      const page = discussions(threads.data, pin, threads.next);
      if (key.thread && pin && !page.threads.some((t) => t.id === key.thread)) {
        const extra = await discussion(key, key.thread, pin);
        page.threads.push(extra.thread);
      }
      const last = await read(key, p.path_with_namespace);
      if (
        last.id !== m.id ||
        (ci &&
          (last.head_pipeline?.id !== m.head_pipeline?.id ||
            last.head_pipeline?.sha !== m.head_pipeline?.sha ||
            last.head_pipeline?.project_id !== m.head_pipeline?.project_id ||
            last.head_pipeline?.ref !== m.head_pipeline?.ref ||
            last.head_pipeline?.source !== m.head_pipeline?.source ||
            last.head_pipeline?.tag !== m.head_pipeline?.tag ||
            last.head_pipeline?.status !== m.head_pipeline?.status)) ||
        last.state !== m.state ||
        last.sha !== m.sha ||
        last.target_branch !== m.target_branch ||
        last.source_branch !== m.source_branch ||
        last.source_project_id !== m.source_project_id ||
        (pin && !pinFor(last, v))
      )
        fail(409);
      const head = commitShaSchema.safeParse(last.sha).data ?? null;
      const pipeline = last.head_pipeline;
      const mergeStatus = last.detailed_merge_status ?? "unknown";
      return {
        ...row(last),
        url: last.web_url,
        created: last.created_at,
        state: last.state,
        source: last.source_branch,
        target: last.target_branch,
        reviewers: last.reviewers?.map(login) ?? null,
        fork,
        head,
        pin,
        mergeStatus,
        ...(ci && { ci }),
        pipeline: ci
          ? ci.kind === "merged-result"
            ? "merged result · " + ci.status
            : ci.pipeline && ci.kind === "outdated"
              ? "outdated"
              : ci.status
          : !pipeline
            ? "unavailable"
            : !head || pipeline.sha !== head
              ? "outdated"
              : pipeline.status || "unknown",
        conflicts:
          last.has_conflicts === true
            ? true
            : ["checking", "unchecked", "preparing", "unknown"].includes(mergeStatus)
              ? null
              : (last.has_conflicts ?? null),
        approvals,
        discussions: page,
        chat: null,
      };
    },
    async discussions(pin: ReviewPin, page: number) {
      const { data, next } = await notes(pin, page);
      await verify(pin);
      return discussions(data, pin, next);
    },
    // The service authorizes the selected job against this reader's current
    // non-retried jobs before this call and checks again after it.
    excerpt: (project: number, ref: ReviewJobRef, sha: string) =>
      readJobExcerpt(options, project, ref, sha),
    async diff(pin: ReviewPin) {
      const { data: v } = await get<Version & { diffs: Change[] }>(
        pathFor(pin) + "/versions/" + pin.version,
      );
      const m = await verify(pin);
      if (v.id !== pin.version || !matches(m, v)) fail(409);
      return patch(v.diffs, v);
    },
  };
}
