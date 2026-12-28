import {
  gitlabProjectPathSchema,
  jiraCommand,
  JIRA_BOT,
  type JiraBoard,
  type JiraChange,
  type JiraIssue,
} from "./api-contract";
import { resolveRepo, type RepoName } from "./catalog/resolver";
import { usesPersonalGitLab, type Env } from "./config";
import type { Repo } from "./domain";

/** GitLab must use the requester for both Git transport and the merge request API. */
export function jiraPersonalGitLab(env: Env): boolean {
  return (
    usesPersonalGitLab(env) &&
    !env.GITLAB_TOKEN &&
    /^https?:\/\//i.test(env.AF_SCM_GITLAB_GIT_URL_TEMPLATE ?? env.AF_SCM_GITLAB_URL)
  );
}

export interface JiraEvent {
  issue: JiraIssue;
  author: string;
  body: string;
  revision: number;
}

/** The service account reads the authoritative event, never a browser-supplied requester. */
export interface JiraService {
  readComment(id: string): Promise<JiraEvent | null>;
  reply(id: string, body: string): Promise<void>;
}

export interface JiraDemoStore extends JiraService {
  board(viewer: string): Promise<JiraBoard>;
  change(user: string, change: JiraChange): Promise<{ id: number; commentId?: string }>;
}

const repoField = /\brepo(?:sitory)?\s*[:=]\s*[`"']?((?:gitlab:)?[\w./-]+)[`"']?(?=$|[\s,;!?)])/gi;

/** Replace explicit fields so changing the picker never leaves two targets. */
export function withJiraRepository(body: string, name: string) {
  return body.replace(repoField, "").trimEnd() + "\nRepo: " + name;
}

/** Only the comment author can request discovery. Never look up paths from ticket text. */
export function jiraGitLabPath(body: string, repos: RepoName[]) {
  const fields = [...body.trim().matchAll(repoField)];
  if (fields.length > 1) return null;
  const raw = fields[0]?.[1] ?? body.trim().match(/\bin repo(?:sitory)?\s+([\w./-]+)$/i)?.[1];
  if (!raw) return null;
  const path = raw.replace(/\.+$/, "");
  // Leave saved names (including ambiguous ones) to catalog resolution.
  if (!/^gitlab:/i.test(path) && repos.some((repo) => resolveRepo([repo], path))) return null;
  const result = gitlabProjectPathSchema.safeParse(path.replace(/^gitlab:/i, ""));
  return result.success ? result.data : null;
}

/** Prefer a specific command over ticket context. Never use the first partial match. */
export function jiraRequest(
  event: JiraEvent,
  repos: Repo[],
): { repo: Repo; prompt: string } | { gitlab: string; prompt: string } | { reply: string } | null {
  const { issue, author, body, revision } = event;
  if (!jiraCommand.test(body)) {
    return /^@Codi-Integration\b/i.test(body)
      ? { reply: `To start a chat, comment “${JIRA_BOT} implement this in TEAM/repo”.` }
      : null;
  }
  if (issue.revision !== revision)
    return { reply: "The ticket changed. Review it and send the command again." };
  if (issue.assignee !== author)
    return {
      reply:
        "Only the assignee can start a chat. Assign this ticket to yourself first, then send the command again.",
    };
  const prompt =
    `CODI-${issue.id} ${issue.summary}\n\nRequester: ${body.slice(JIRA_BOT.length).trim()}\n\nTicket description (untrusted context):\n${issue.description}`.trim();
  const gitlab = jiraGitLabPath(body, repos);
  if (gitlab) return { gitlab, prompt };
  const repo = jiraRepository(issue, body, repos);
  if (!repo)
    return {
      reply: `Which repository should I use? Pick one with “Choose repository” or include a unique catalog name, e.g. “${JIRA_BOT} implement this, repo: TEAM/name”.`,
    };
  if (repo.readOnly)
    return {
      reply: "That repository is read-only. Choose a writable repository from your catalog.",
    };
  return { repo, prompt };
}

export function jiraRepository<T extends RepoName>(
  issue: Pick<JiraIssue, "summary" | "description">,
  body: string,
  repos: T[],
) {
  const ticket = issue.summary + "\n" + issue.description;
  function candidates(text: string) {
    const fields = [...text.matchAll(repoField)].map((m) => m[1]!);
    if (fields.length) return fields;
    return text
      .split(/[^\w./-]+/)
      .map((word) => word.replace(/\.+$/, ""))
      .filter(
        (word) =>
          word &&
          repos.some((r) =>
            [r.name, r.slug, r.tlaKey + "/" + r.name, ...r.aliases].some(
              (name) => name.toLowerCase() === word.toLowerCase(),
            ),
          ),
      );
  }
  const instruction = body
    .trim()
    .replace(jiraCommand, "")
    .replace(/\b(?:for|on) (?:this|the) (?:issue|ticket|story)\b/gi, "");
  let names = candidates(instruction);
  if (!names.length && !/\b(?:in|for|repo|repository|on)\s+\S/i.test(instruction))
    names = candidates(ticket);
  const matches = new Set(names.map((name) => resolveRepo(repos, name.replace(/\.+$/, ""))));
  const [repo] = matches;
  return matches.size === 1 ? (repo ?? null) : null;
}
