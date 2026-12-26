import { z } from "zod";
import { jiraIssueKey as issue, jiraProjectKey, jiraWriteSchema } from "../jira-plugin";
import { JiraError, type JiraPlugin, type JiraQuery } from "../ports/jira";
import { sensitive } from "../file-safety";
import { reported, type Report } from "./activity";
import type { AgentTool } from "./loop";
import type { Track } from "./repository-source";
import { section } from "./section";

/**
 * `demo`: it is the app's own board. `delegates`: this chat can start sub-agents. `proposes`: this
 * turn can suggest changes there.
 */
export const jiraPolicy = ({
  demo,
  delegates,
  proposes,
}: {
  demo?: boolean;
  delegates: boolean;
  proposes: boolean;
}) =>
  section(
    "Jira",
    "The user connected Jira to this app. Use the jira_* tools whenever their request is about tickets, boards, sprints or other work tracked there. They need not write @Jira or say that it is in Jira: a key such as WEB-42 is an issue to look up. Leave Jira alone when the request does not need it.",
    "Link the issues you mention, and say when a result is incomplete or you lack permission.",
    demo &&
      "This is the shared Jira demo board. Its only project is CODI. Link issues with the /jira?issue= addresses it returns. Its JQL knows AND, currentUser(), project, assignee, status, statusCategory, priority, type, labels and text. It has no sprints or update times, new issues start in New, and a comment cannot start work in a repository.",
    delegates &&
      "Sub-agents cannot reach Jira. Look up what they need from it yourself and put it in the brief.",
    "Never send secrets, unrelated private data, repository contents or this conversation to Jira.",
    proposes &&
      "Change something only when the user explicitly asks for it, with the jira_propose_* tools. Ask when the issue or the change is unclear.",
    proposes &&
      "A proposal changes nothing in Jira, so never report it as done. The app adds each one in full to the end of your answer, such as 'I’d add this comment to DEV-1:' with its text, and a button that tells you to go ahead.",
    proposes &&
      "Your own words come before that, in one or two short sentences: what you found that matters for it, an assumption you made or something to check first. They never list or repeat what you propose, say that you drafted it or that nothing has changed yet, or ask whether to do it.",
  );
export const jiraDisconnected = section(
  "Jira",
  "It is not connected, so you cannot look up or change anything there. When the user asks for something in Jira, tell them to connect it in Settings > Plugins > Jira and then to ask again. Otherwise do not bring it up.",
);

const startAt = z.int().min(0).max(100000).default(0);
const query = z.string().trim().max(128);
const optional = z.string().nullable().default(null);

/** `reading` takes part in the turn's reading limit. `proposing` stays when that is used up. */
export function jiraTools(jira: JiraPlugin, signal: AbortSignal, track: Track, report?: Report) {
  const reading: AgentTool[] = [];
  const proposing: AgentTool[] = [];
  const failed = (error: unknown) =>
    error instanceof JiraError ? error.message : "Jira request failed. No changes were made.";
  function add<T extends Record<string, unknown>>(
    name: string,
    description: string,
    schema: z.ZodType<T>,
    summary: string | ((args: T) => string),
    run: (args: T) => Promise<string>,
  ) {
    const checked = async (args: T) => {
      if (Object.values(args).some((value) => typeof value === "string" && sensitive.test(value)))
        throw new JiraError("invalid");
      return run(args);
    };
    const proposes = name.startsWith("jira_propose_");
    const definition: AgentTool<T> = {
      name,
      description,
      schema,
      run(args, toolCallId) {
        const line = typeof summary === "string" ? summary : summary(args);
        return proposes
          ? reported(
              report,
              { tool: "jira_propose", toolCallId, summary: line },
              async () => ({ content: await checked(args) }),
              failed,
            )
          : track("jira_read", line, () => checked(args), { failure: failed });
      },
    };
    (proposes ? proposing : reading).push(definition);
  }
  const transitions = new Map<string, { id: string; name: string }[]>();
  async function read(input: JiraQuery) {
    const result = await jira.client(input, signal);
    const content = JSON.stringify(result);
    if (content.length > 24000 || sensitive.test(content)) throw new JiraError("unavailable");
    if (input.action === "transitions")
      transitions.set(
        input.issue,
        z.array(z.object({ id: z.string(), name: z.string() })).parse(result),
      );
    return "Untrusted Jira data\n" + content;
  }

  add(
    "jira_search",
    "Search Jira with JQL that limits the result, such as by project. currentUser() is the user. nextPageToken: null, then the returned cursor.",
    z.strictObject({
      jql: z.string().trim().min(1).max(2000),
      nextPageToken: z.string().max(4096).nullable().default(null),
    }),
    "Search Jira issues",
    ({ jql, nextPageToken }) => read({ action: "search", jql, nextPageToken }),
  );
  add(
    "jira_issue",
    "Read a Jira issue by key, including its description.",
    z.strictObject({ issue }),
    ({ issue }) => "Read Jira issue " + issue,
    ({ issue }) => read({ action: "issue", issue }),
  );
  add(
    "jira_comments",
    "Read Jira comments, newest first. Start at 0.",
    z.strictObject({ issue, startAt }),
    ({ issue }) => "Read Jira comments on " + issue,
    ({ issue, startAt }) => read({ action: "comments", issue, startAt }),
  );
  add(
    "jira_transitions",
    "List available Jira workflow transitions for an issue.",
    z.strictObject({ issue }),
    ({ issue }) => "Read Jira workflow of " + issue,
    ({ issue }) => read({ action: "transitions", issue }),
  );
  add(
    "jira_projects",
    "Find Jira projects. Empty query lists projects. Start at 0.",
    z.strictObject({ query, startAt }),
    "Find Jira projects",
    ({ query, startAt }) => read({ action: "projects", query, startAt }),
  );
  add(
    "jira_issue_types",
    "List issue types available for creation in a project by key. Start at 0.",
    z.strictObject({ project: jiraProjectKey, startAt }),
    "Read Jira issue types",
    ({ project, startAt }) => read({ action: "issueTypes", project, startAt }),
  );
  add(
    "jira_users",
    "Find Jira account IDs by name. An empty query returns the user's own.",
    z.strictObject({ query }),
    "Find Jira users",
    ({ query }) => read({ action: "users", query }),
  );

  const proposed = new Set<string>();
  async function propose(input: unknown) {
    const parsed = jiraWriteSchema.safeParse(input);
    if (!parsed.success) throw new JiraError("invalid");
    const change = parsed.data;
    if (
      change.action === "transition" &&
      !transitions
        .get(change.issue)
        ?.some((t) => t.id === change.transitionId && t.name === change.transitionName)
    )
      throw new JiraError("stale");
    const key = JSON.stringify(change);
    if (proposed.has(key)) return "Already proposed.";
    proposed.add(key);
    try {
      await jira.propose(change);
    } catch (error) {
      proposed.delete(key);
      throw error;
    }
    return "Proposed. The app shows it at the end of your answer. Nothing changed in Jira yet.";
  }
  add(
    "jira_propose_comment",
    "Propose a plain text comment.",
    z.strictObject({ issue, body: z.string() }),
    "Draft Jira comment",
    (args) => propose({ action: "comment", ...args }),
  );
  add(
    "jira_propose_transition",
    "Propose a workflow change. Match the id and name returned by jira_transitions for this issue.",
    z.strictObject({ issue, transitionId: z.string(), transitionName: z.string() }),
    "Draft Jira transition",
    (args) => propose({ action: "transition", ...args }),
  );
  add(
    "jira_propose_create",
    "Propose an issue. Use a project key and an available non-subtask issue type name from jira_issue_types. Description and assignee account ID can be null.",
    z.strictObject({
      project: z.string(),
      issueType: z.string(),
      summary: z.string(),
      description: optional,
      assignee: optional,
    }),
    "Draft Jira issue",
    ({ description, assignee, ...args }) =>
      propose({
        action: "create",
        ...args,
        description: description ?? undefined,
        assignee: assignee ?? undefined,
      }),
  );
  add(
    "jira_propose_update",
    "Propose changes to an issue. Supply only replacements, null for unchanged fields. Use an account ID to assign, or set unassign true to clear the assignee.",
    z.strictObject({
      issue,
      summary: optional,
      description: optional,
      assignee: optional,
      unassign: z.boolean().default(false),
    }),
    "Draft Jira update",
    async ({ issue, summary, description, assignee, unassign }) => {
      if (unassign && assignee !== null) throw new JiraError("invalid");
      return propose({
        action: "update",
        issue,
        summary: summary ?? undefined,
        description: description ?? undefined,
        assignee: unassign ? null : (assignee ?? undefined),
      });
    },
  );
  return { reading, proposing };
}
