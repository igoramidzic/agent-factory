/** What a test chat left behind: in its draft, on the code host, in Jira and in the app. */

import type { ChangedFile, Evidence, TestChat } from "@af/chat-cases";
import type { AgentFactoryClient } from "@af/client";
import type { FileDiff, JiraBoard } from "@af/core/api-contract";
import type { SimulatedGitLab } from "./world/gitlab";
import type { Project } from "./world/gitlab-projects";

type Snapshot = Awaited<ReturnType<typeof snapshot>>;

/** All that a chat can change outside of itself. */
export async function snapshot(
  client: AgentFactoryClient,
  gitlab: SimulatedGitLab,
  { world }: TestChat,
) {
  const branches = await Promise.all(
    gitlab.projects.map(async (project) => {
      const rows = await project.git(
        "for-each-ref",
        "--format=%(refname:short) %(objectname)",
        "refs/heads",
      );
      return rows
        .split("\n")
        .filter(Boolean)
        .map((row) => ({ project, branch: row.split(" ")[0]!, sha: row.split(" ")[1]! }));
    }),
  );
  const pushed = await Promise.all(
    branches.flat().map(async ({ project, branch, sha }) => ({
      repository: project.path,
      branch,
      sha,
      files: await changedOn(project, branch),
    })),
  );
  const summaries = await client.skills();
  return {
    branches: pushed,
    requests: gitlab.projects.flatMap(({ path, requests }) =>
      requests.map(({ iid, title, description, source, target }) => ({
        repository: path,
        number: iid,
        title,
        description,
        source,
        target,
      })),
    ),
    notes: gitlab.projects.flatMap(({ path, requests }) =>
      requests.flatMap(({ iid, discussions }) =>
        discussions.flatMap(({ id, notes }) =>
          notes.map((note) => ({
            id: note.id,
            repository: path,
            number: iid,
            thread: id,
            body: note.body,
          })),
        ),
      ),
    ),
    issues: world.jira ? issuesOf(await client.jiraBoard()) : [],
    memories: (await client.memories()).memories.map(({ text }) => text),
    skills: await Promise.all(summaries.map(({ id }) => client.skill(id))).then((all) =>
      all.map(({ name, description, instructions }) => ({ name, description, instructions })),
    ),
  };
}

/** What a branch changes of the one that it is to be merged into. */
async function changedOn({ path, git, requests }: Project, branch: string): Promise<ChangedFile[]> {
  if (branch === "main") return [];
  const into = requests.find(({ source }) => source === branch)?.target ?? "main";
  const diff = await git("diff", "--name-status", "--no-renames", `${into}...${branch}`);
  const rows = diff.split("\n");
  return Promise.all(
    rows.filter(Boolean).map(async (row) => {
      const [status, file] = row.split("\t") as [string, string];
      const text = status === "D" ? null : await git("show", `${branch}:${file}`);
      return { repository: path, path: file, text };
    }),
  );
}

function issuesOf({ people, issues, comments }: JiraBoard): Evidence["issues"] {
  const name = (id: string | null) => people.find((person) => person.id === id)?.name ?? null;
  return issues.map((issue) => ({
    key: `CODI-${issue.id}`,
    summary: issue.summary,
    description: issue.description,
    status: issue.status,
    kind: issue.kind,
    priority: issue.priority,
    assignee: name(issue.assignee),
    comments: comments.filter(({ issueId }) => issueId === issue.id).map(({ body }) => body),
  }));
}

/** What is there now, and what of it was not there before. */
export function leftSince(
  before: Snapshot,
  after: Snapshot,
): Pick<
  Evidence,
  "pushed" | "requests" | "replies" | "issues" | "changedIssues" | "memories" | "skills"
> {
  const same = (a: { repository: string; number: number }, b: typeof a) =>
    a.repository === b.repository && a.number === b.number;
  return {
    pushed: after.branches
      .filter(
        ({ repository, branch, sha }) =>
          !before.branches.some(
            (old) => old.repository === repository && old.branch === branch && old.sha === sha,
          ),
      )
      .map(({ sha: _, ...rest }) => rest),
    requests: after.requests.map((request) => ({
      ...request,
      opened: !before.requests.some((old) => same(old, request)),
    })),
    replies: after.notes
      .filter(({ id }) => !before.notes.some((old) => old.id === id))
      .map(({ id: _, ...rest }) => rest),
    issues: after.issues,
    changedIssues: after.issues
      .filter((issue) => {
        const old = before.issues.find(({ key }) => key === issue.key);
        return JSON.stringify(old) !== JSON.stringify(issue);
      })
      .map(({ key }) => key),
    memories: after.memories,
    skills: after.skills,
  };
}

/** What it changed without publishing it. */
export async function draftOf(
  client: AgentFactoryClient,
  id: string,
  { works, project }: TestChat["world"],
): Promise<ChangedFile[]> {
  // A chat without a repository has no files to change.
  if (!works && !project) return [];
  const { draft, files } = await client.taskChanges(id);
  return (draft?.allChanges ?? files).map((file) => ({
    repository: works?.in ?? project!.with,
    path: file.path,
    text: newSide(file),
  }));
}

/** What the changed parts of a file are now, with the lines around them. */
function newSide({ status, diff }: FileDiff): string | null {
  if (status === "deleted") return null;
  return (diff ?? "")
    .split("\n")
    .filter((line) => /^[ +]/.test(line))
    .map((line) => line.slice(1))
    .join("\n");
}
