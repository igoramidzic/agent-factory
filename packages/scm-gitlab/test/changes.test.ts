import { expect, it } from "vitest";
import { readGitLabChanges, type GitLabApiOptions } from "../src";

const root = "https://code.test/api/v4/projects/pay%2Fledger/merge_requests/14/versions";
const read = (replies: Record<string, unknown>) => {
  const options: GitLabApiOptions = {
    url: "https://code.test",
    token: "personal",
    fetch: async (input) => Response.json(replies[(input as string).replace(root, "")]),
  };
  return readGitLabChanges(options, "pay/ledger", 14, AbortSignal.timeout(10_000));
};

it("reads the files of the newest version, and says when some are missing", async () => {
  const version = { id: 3, head_commit_sha: "abc", state: "collected", real_size: "2" };
  const change = {
    old_path: "a.ts",
    new_path: "b.ts",
    renamed_file: true,
    diff: "",
    collapsed: true,
  };
  expect(
    await read({ "?per_page=1": [version], "/3": { ...version, diffs: [change] } }),
  ).toMatchObject({
    head: "abc",
    partial: true,
    files: [{ oldPath: "a.ts", newPath: "b.ts", status: "renamed", omitted: "collapsed" }],
  });
});

it("finds nothing in a request that changes nothing", async () => {
  expect(await read({ "?per_page=1": [] })).toEqual({ head: null, files: [], partial: false });
});
