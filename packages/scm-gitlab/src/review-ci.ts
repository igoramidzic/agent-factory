import { stripVTControlCharacters } from "node:util";
import {
  commitShaSchema,
  sensitive,
  type ReviewCi,
  type ReviewJob,
  type ReviewJobRef,
  type ReviewPin,
  type ReviewTrace,
} from "@af/core";
import { ScmError, type GitLabApiOptions } from "./api";

export interface HeadPipeline {
  id: number;
  project_id: number;
  sha: string;
  ref: string;
  status: string;
  source: string;
  tag?: boolean;
}
interface Job {
  id: number;
  name: string;
  stage: string;
  status: string;
  duration?: number | null;
  erased_at?: string | null;
  allow_failure?: boolean;
  commit: { id: string };
  pipeline: Pick<HeadPipeline, "id" | "sha" | "project_id">;
}
type Read = <T>(path: string) => Promise<{ data: T; more: boolean }>;
const status = (s: string) =>
  /^(created|waiting_for_resource|preparing|pending|running|success|failed|canceled|canceling|skipped|manual|scheduled|blocked)$/.test(
    s,
  )
    ? s
    : "unknown";
const unsafe = (value: string) =>
  sensitive.test(value) ||
  /[\p{Cc}\p{Cf}]|(?:password|passwd|secret|token|credentials?|api[ _-]?key|private[ _-]?key|authorization|bearer|basic\s|cookie|access[ _-]?key|\/\/|gl[a-z]+-|xox[baprs]-|[\w+/-]{32,})/iu.test(
    value,
  );

export async function reviewCi(
  get: Read,
  projectUrl: string,
  pin: ReviewPin,
  pipeline: HeadPipeline | undefined,
  traces: boolean,
): Promise<ReviewCi> {
  const empty: ReviewCi = {
    kind: "waiting",
    status: "unavailable",
    jobs: null,
    partial: false,
    traces: false,
  };
  if (!pipeline) return empty;
  const { id, project_id, ref, sha } = pipeline;
  if (!Number.isSafeInteger(id) || id <= 0 || !commitShaSchema.safeParse(sha).success)
    return { ...empty, kind: "unsupported" };
  if (project_id !== pin.project) return { ...empty, kind: "cross-project" };
  const details = { ...empty, pipeline: id, sha, url: projectUrl + "/-/pipelines/" + id };
  const mr = "refs/merge-requests/" + pin.iid + "/";
  const merge = pipeline.source === "merge_request_event" && ref === mr + "merge";
  if (sha !== pin.head && !merge) return { ...details, kind: "outdated" };
  // A synthetic merge commit can only be attributed to this MR after checking
  // the actual source parent. Never equate its green result with a branch run.
  const kind = merge
    ? "merged-result"
    : pipeline.source === "merge_request_event" && (ref === mr + "head" || ref === pin.source)
      ? "merge-request"
      : ref === pin.source && !pipeline.tag && pipeline.source !== "merge_request_event"
        ? "branch"
        : null;
  if (!kind) return { ...details, kind: "unsupported" };
  const root = "/projects/" + pin.project;
  const jobs = new Map<number, ReviewJob>();
  const summary: ReviewCi = { ...details, kind, status: status(pipeline.status) };
  let partial = false;
  try {
    if (merge) {
      const { data } = await get<{ id: string; parent_ids: string[] }>(
        root + "/repository/commits/" + sha,
      );
      if (data.id !== sha || !data.parent_ids.includes(pin.head))
        return { ...details, kind: "outdated" };
    }
    // GitLab excludes superseded attempts. Bound the work even if pagination
    // metadata is incorrect and authorize only jobs actually in this result.
    for (let page = 1; page <= 3; page++) {
      const { data, more } = await get<Job[]>(
        root + "/pipelines/" + id + "/jobs?include_retried=false&per_page=100&page=" + page,
      );
      if (data.length > 100) throw new ScmError("Unexpected jobs page");
      for (const job of data) {
        if (
          job.pipeline?.project_id !== pin.project ||
          job.pipeline.id !== id ||
          job.pipeline.sha !== sha ||
          job.commit?.id !== sha ||
          !Number.isSafeInteger(job.id) ||
          job.id <= 0 ||
          jobs.has(job.id)
        )
          throw new ScmError("Unverified job");
        jobs.set(job.id, {
          id: job.id,
          name: unsafe(job.name) ? "[protected]" : job.name.slice(0, 160),
          stage: unsafe(job.stage) ? "[protected]" : job.stage.slice(0, 80),
          status: status(job.status),
          erased: !!job.erased_at,
          duration:
            typeof job.duration === "number" && Number.isFinite(job.duration) && job.duration >= 0
              ? job.duration
              : null,
          url: projectUrl + "/-/jobs/" + job.id,
          optional: job.allow_failure === true,
        });
      }
      partial = more;
      if (!more) break;
    }
  } catch (error) {
    if (error instanceof ScmError && [401, 429].includes(error.status ?? 0)) throw error;
    return merge ? { ...details, kind: "unsupported" } : summary;
  }
  return { ...summary, jobs: [...jobs.values()], partial, traces };
}

const traceLimit = 512 * 1024;
const command =
  /^\$ (?:pnpm|npm|yarn|node|bun|npx|vitest|jest|pytest|python3?|go|cargo|make|mvn|gradle|dotnet)\b[\w ./@:-]*$/;
const failure =
  /(?:^|\s)(?:(?:[\w.]+Error|Error|Assertion|Expected|Received|actual|error TS\d+)\s*[:(]|FAIL(?:ED)?\b|panic:|fatal:|cannot find module|command not found|out of memory|timed out|timeout|connection refused|ECONN\w+|exit (?:code|status) [1-9]|\d+ failed\b)/i;

/** Never stream raw bytes into the API. Drop suspect and unrecognized lines
 * as units. Reject partial reads, malformed UTF-8 and non-text responses. */
export async function readJobExcerpt(
  options: GitLabApiOptions,
  project: number,
  ref: ReviewJobRef,
  sha: string,
): Promise<ReviewTrace> {
  const unavailable = () => new ScmError("Job excerpt unavailable", 422);
  const response = await (options.fetch ?? fetch)(
    options.url.replace(/\/+$/, "") + "/api/v4/projects/" + project + "/jobs/" + ref.job + "/trace",
    {
      method: "GET",
      headers: { Authorization: "Bearer " + options.token },
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    },
  );
  if (
    response.status !== 200 ||
    !/^text\/plain(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "") ||
    Number(response.headers.get("content-length")) > traceLimit ||
    !response.body
  ) {
    await response.body?.cancel();
    if ([401, 429].includes(response.status))
      throw new ScmError("Job unavailable", response.status);
    throw unavailable();
  }
  const stream = response.body.getReader();
  const bytes = Buffer.alloc(traceLimit);
  let offset = 0;
  for (;;) {
    const part = await stream.read();
    if (part.done) break;
    if (!(part.value instanceof Uint8Array) || offset + part.value.length > traceLimit) {
      await stream.cancel();
      throw unavailable();
    }
    bytes.set(part.value, offset);
    offset += part.value.length;
  }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, offset));
  if (text.includes("\0") || /-----BEGIN [^\n]*PRIVATE KEY-----/.test(text)) throw unavailable();
  const lines: ReviewTrace["lines"] = [];
  let lastCommand;
  for (const [index, raw] of text.split("\n").entries()) {
    if (raw.length > 1024) continue;
    const clean = stripVTControlCharacters(raw).trim();
    if (clean.length > 256 || unsafe(clean) || clean.includes(options.token)) continue;
    const line = { number: index + 1, text: clean };
    if (command.test(clean)) lastCommand = line;
    else if (failure.test(clean)) {
      lines.push(line);
      if (lines.length > 11) lines.shift();
    }
  }
  if (!lines.length) throw unavailable();
  if (lastCommand && lastCommand.number < lines[0]!.number) lines.unshift(lastCommand);
  return { ref, sha, lines };
}
