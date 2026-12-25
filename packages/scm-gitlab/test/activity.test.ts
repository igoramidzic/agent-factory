import { expect, it, vi } from "vitest";
import { ownGitLabRequests, readGitLabActivity, readGitLabLog, replyOnGitLab } from "../src";

const signal = AbortSignal.timeout(60_000);
const root = "https://code.test/gitlab/api/v4/projects/pay%2Fledger";
const web = "https://code.test/gitlab/pay/ledger/-/merge_requests/14";
type Reply = unknown;

/** A GitLab that answers by path. A number is an HTTP status. */
function gitlab(replies: Record<string, Reply>) {
  const send = vi.fn<typeof fetch>(async (input, init) => {
    const url = (input as string).replace(root, "").replace("https://code.test/gitlab", "");
    const reply = replies[`${init?.method} ${url}`] ?? replies[url] ?? 404;
    if (typeof reply === "number") return Response.json({ message: "no" }, { status: reply });
    if (typeof reply === "string")
      return new Response(reply, { headers: { "content-type": "text/plain" } });
    return Response.json(reply);
  });
  return { send, options: { url: "https://code.test/gitlab/", token: "personal", fetch: send } };
}

it("lists the token owner's requests with something that changes when they do", async () => {
  const node = {
    iid: "14",
    updatedAt: "2026-12-25T10:00:00Z",
    diffHeadSha: "abc",
    draft: false,
    approved: true,
    userNotesCount: 2,
    sourceProjectId: 1,
    targetProjectId: 1,
    headPipeline: { id: "gid://gitlab/Ci::Pipeline/5", status: "FAILED" },
  };
  const own = (nodes: unknown[]) => ({
    data: { currentUser: { authoredMergeRequests: { nodes } } },
  });
  const nodes = [
    node,
    { ...node, iid: "15", sourceProjectId: 2 },
    { ...node, iid: "16", headPipeline: null },
  ];
  const { options, send } = gitlab({ "/api/graphql": own(nodes) });
  const listed = await ownGitLabRequests(options, "pay/ledger", signal);
  expect(listed.map(({ number }) => number)).toEqual([14, 16]);
  expect(listed[0]!.fingerprint).toContain("FAILED");
  const body = JSON.parse(send.mock.calls[0]![1]!.body as string) as { variables: unknown };
  expect(body.variables).toEqual({ path: "pay/ledger" });
  const signedOut = gitlab({ "/api/graphql": { data: { currentUser: null } } });
  await expect(ownGitLabRequests(signedOut.options, "pay/ledger", signal)).rejects.toThrow(
    /could not list/,
  );
});

const mr = {
  iid: 14,
  title: "Add retries",
  web_url: web,
  state: "opened",
  draft: false,
  description: null,
  source_branch: "retries",
  target_branch: "main",
  sha: "abc",
  source_project_id: 1,
  target_project_id: 1,
  author: { username: "ada" },
  head_pipeline: {
    id: 5,
    project_id: 1,
    sha: "abc",
    status: "failed",
    created_at: "2026-12-25T09:00:00Z",
    web_url: "https://code.test/p/5",
  },
};
const note = (id: number, username: string, body: string, changes: object = {}) => ({
  id,
  body,
  created_at: `2026-12-25T10:00:0${id}Z`,
  system: false,
  author: { username },
  ...changes,
});
const jobs = (project: number, list: unknown[]) => ({
  [`https://code.test/gitlab`]: 404,
  [`/api/v4/projects/${project}/pipelines/5/jobs?include_retried=false&per_page=100`]: list,
});
const job = (id: number, name: string, status: string, allow_failure = false) => ({
  id,
  name,
  status,
  allow_failure,
  web_url: "https://code.test/j/" + id,
});
const talk = [
  {
    id: "d1",
    notes: [
      note(1, "sam", "Cap it", {
        resolvable: true,
        resolved: false,
        position: { new_path: "a.ts", new_line: 3 },
      }),
      note(2, "ada", "Where?", { resolvable: true, resolved: false }),
    ],
  },
  { id: "d2", notes: [note(3, "sam", "Done", { resolvable: true, resolved: true })] },
  { id: "d3", notes: [note(5, "sam", "Looks good")] },
  { id: "d4", notes: [note(4, "sam", "approved this merge request", { system: true })] },
  { id: "d5", notes: [note(6, "sam", "Internal", { internal: true })] },
];
const reads = (changes: Record<string, Reply> = {}) => ({
  "/merge_requests/14": mr,
  "/merge_requests/14/discussions?per_page=100&page=1": talk,
  "/api/v4/user": { username: "ada" },
  ...jobs(1, [
    job(9, "test", "failed"),
    job(10, "audit", "failed", true),
    job(11, "deploy", "created"),
    job(12, "release", "manual"),
  ]),
  ...changes,
});

it("reads the pipeline's jobs, the threads and the plain comments", async () => {
  const { options } = gitlab(reads());
  const activity = (await readGitLabActivity(options, "pay/ledger", 14, signal))!;
  expect(activity).toMatchObject({
    number: 14,
    state: "open",
    mine: true,
    sameRepo: true,
    description: "",
    headSha: "abc",
    headAt: "2026-12-25T09:00:00Z",
  });
  expect(
    activity.checks.map(({ name, status, optional, log }) => [name, status, optional, log]),
  ).toEqual([
    ["test", "failed", false, "1/9"],
    ["audit", "failed", true, "1/10"],
    // The pipeline is over, so this one never starts.
    ["deploy", "skipped", false, "1/11"],
    ["release", "manual", false, "1/12"],
  ]);
  expect(activity.threads).toMatchObject([
    { id: "d1", resolved: false, path: "a.ts", line: 3, notes: [{ id: "1" }, { mine: true }] },
    { id: "d2", resolved: true, path: null },
  ]);
  expect(activity.comments).toMatchObject([{ id: "5", author: "sam", url: web + "#note_5" }]);
});

it("uses a pipeline only for the branch's newest commit", async () => {
  const other = { ...mr, head_pipeline: { ...mr.head_pipeline, sha: "merged", status: "running" } };
  const read = async (parents: string[]) => {
    const { options } = gitlab(
      reads({
        "/merge_requests/14": other,
        "/repository/commits/merged": { parent_ids: parents },
      }),
    );
    return (await readGitLabActivity(options, "pay/ledger", 14, signal))!.checks;
  };
  expect(await read(["target", "abc"])).toHaveLength(4);
  expect(await read(["target", "older"])).toEqual([]);
});

it("reports a pipeline that failed without a failed job", async () => {
  const { options } = gitlab(reads(jobs(1, [])));
  const activity = await readGitLabActivity(options, "pay/ledger", 14, signal);
  expect(activity?.checks).toEqual([
    {
      name: "pipeline",
      status: "failed",
      optional: false,
      url: "https://code.test/p/5",
      log: null,
    },
  ]);
  const none = gitlab(
    reads({ "/merge_requests/14": { ...mr, head_pipeline: null, state: "merged" } }),
  );
  expect(await readGitLabActivity(none.options, "pay/ledger", 14, signal)).toMatchObject({
    state: "merged",
    checks: [],
    headAt: null,
  });
});

it("pages through discussions and tells a missing request from a failed read", async () => {
  const page = Array.from({ length: 100 }, (_, i) => ({
    id: "p" + i,
    notes: [note(1, "sam", "Hi")],
  }));
  const { options } = gitlab(
    reads({
      "/merge_requests/14/discussions?per_page=100&page=1": page,
      "/merge_requests/14/discussions?per_page=100&page=2": talk,
    }),
  );
  const activity = await readGitLabActivity(options, "pay/ledger", 14, signal);
  expect(activity?.comments).toHaveLength(101);
  expect(await readGitLabActivity(gitlab({}).options, "pay/ledger", 14, signal)).toBeNull();
  const denied = gitlab({ "/merge_requests/14": 403 });
  await expect(readGitLabActivity(denied.options, "pay/ledger", 14, signal)).rejects.toThrow();
});

it("excerpts a job's log", async () => {
  const { options } = gitlab({
    "/api/v4/projects/1/jobs/9/trace":
      "$ pnpm test\nDiff in a.ts\nError: expected 1\nError: personal\nCleaning up project directory and file based variables\nERROR: Job failed: exit code 1\n",
  });
  expect(await readGitLabLog(options, "1/9", signal)).toEqual([
    "$ pnpm test",
    "Diff in a.ts",
    "Error: expected 1",
  ]);
  expect(await readGitLabLog(options, "nonsense", signal)).toEqual([]);
});

it("answers a discussion or the request, and tells a refusal from an unknown outcome", async () => {
  const { options, send } = gitlab({
    "POST /merge_requests/14/discussions/d1/notes": { id: 70 },
    "POST /merge_requests/14/notes": { id: 71 },
  });
  const reply = (thread: string | null, from = options) =>
    replyOnGitLab(from, "pay/ledger", 14, { thread, body: "Why" }, signal);
  expect(await reply("d1")).toEqual({ url: web + "#note_70" });
  expect(JSON.parse(send.mock.calls[0]![1]!.body as string)).toEqual({ body: "Why" });
  expect(await reply(null)).toEqual({ url: web + "#note_71" });
  expect(await reply("gone")).toBe("rejected");
  const down = gitlab({ "POST /merge_requests/14/notes": 503 });
  await expect(reply(null, down.options)).rejects.toThrow();
});
