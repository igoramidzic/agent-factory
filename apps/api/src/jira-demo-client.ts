import { randomUUID } from "node:crypto";
import {
  JIRA_BOT,
  JIRA_KINDS,
  JIRA_PRIORITIES,
  JIRA_STATUSES,
  JiraError,
  StoreError,
  jiraChangeSchema,
  jiraWriteSchema,
  sensitive,
  type JiraBoard,
  type JiraClient,
  type JiraDemoStore,
  type JiraIssue,
  type JiraWrite,
} from "@af/core";

const project = { key: "CODI", name: "Codi Platform" };
const link = (id: number) => ({ key: "CODI-" + id, url: "/jira?issue=" + id });
const transitions = JIRA_STATUSES.map((name, index) => ({
  id: String(index + 1),
  name,
  to: { name },
}));

function invalid(): never {
  throw new JiraError("invalid");
}

function lookup(board: JiraBoard, key: string) {
  const issue = board.issues.find((row) => link(row.id).key === key);
  if (!issue) throw new JiraError("denied");
  return issue;
}

async function safe<T>(run: () => Promise<T>) {
  try {
    return await run();
  } catch (error) {
    if (error instanceof JiraError) throw error;
    if (error instanceof StoreError)
      throw new JiraError(error.code === "not_found" ? "denied" : "invalid");
    throw new JiraError("unavailable");
  }
}

// Parse only the demo's supported JQL. Consume the entire query so unknown
// clauses can never broaden a search, including on an empty board.
function search(board: JiraBoard, userId: string, jql: string) {
  if (!jql.trim() || jql.length > 2000) invalid();
  const tokens = jql.match(/"[^"]*"|'[^']*'|currentUser\(\)|!=|!~|[\w.:-]+|\S/gi)!.reverse();
  function take(word: string) {
    if (tokens.at(-1)?.toLowerCase() !== word) return false;
    tokens.pop();
    return true;
  }
  function literal(field: string) {
    const token = tokens.pop() ?? "";
    if (/^currentUser\(\)$/i.test(token)) {
      if (field !== "assignee" && field !== "reporter") invalid();
      return userId;
    }
    if (/^("[^"]+"|'[^']+')$/.test(token)) return token.slice(1, -1).toLowerCase();
    if (!/^[\w.:-]+$/.test(token)) invalid();
    return token.toLowerCase();
  }
  const people = new Map(board.people.map((person) => [person.id, person.name]));
  const account = (id: string | null) => (id ? [id, people.get(id) ?? id] : []);
  const comments = new Map<number, string[]>();
  for (const { issueId, body } of board.comments) {
    const entries = comments.get(issueId);
    if (entries) entries.push(body);
    else comments.set(issueId, [body]);
  }
  const fields: Record<string, (issue: JiraIssue) => string[]> = {
    project: () => [project.key, project.name],
    key: (i) => [link(i.id).key],
    issuekey: (i) => [link(i.id).key],
    type: (i) => [i.kind],
    issuetype: (i) => [i.kind],
    priority: (i) => [i.priority],
    status: (i) => [i.status],
    statuscategory: (i) => [
      i.status === "Done" ? "Done" : JIRA_STATUSES.indexOf(i.status) < 4 ? "To Do" : "In Progress",
    ],
    labels: (i) => (i.label ? [i.label] : []),
    assignee: (i) => account(i.assignee),
    reporter: (i) => account(i.reporter),
    resolution: (i) => (i.status === "Done" ? ["Done"] : []),
    summary: (i) => [i.summary],
    description: (i) => [i.description],
    text: (i) => [i.summary, i.description, ...(comments.get(i.id) ?? [])],
  };
  let rows = board.issues.slice();
  let clauses = 0;
  if (tokens.at(-1)?.toLowerCase() !== "order") {
    do {
      if (++clauses > 12) invalid();
      const field = tokens.pop()?.toLowerCase() ?? "";
      if (!Object.hasOwn(fields, field)) invalid();
      const values = fields[field]!;
      if (take("is")) {
        const negate = take("not");
        if (!take("empty") && !take("null")) invalid();
        rows = rows.filter((i) => values(i).some(Boolean) === negate);
        continue;
      }
      const negate = take("not");
      const list = take("in");
      const op = list ? "in" : tokens.pop();
      if (!list && (negate || !["=", "!=", "~", "!~"].includes(op ?? ""))) invalid();
      const contains = op === "~" || op === "!~";
      if (contains !== ["text", "summary", "description"].includes(field)) invalid();
      if (list && !take("(")) invalid();
      const wanted = [literal(field)];
      while (list && take(",")) wanted.push(literal(field));
      if (list && !take(")")) invalid();
      if (contains && /[*?]/.test(wanted[0]!)) invalid();
      const negative = negate || op === "!=" || op === "!~";
      if (field === "resolution" && !list && wanted[0] === "unresolved") {
        rows = rows.filter((i) => (i.status === "Done") === negative);
        continue;
      }
      rows = rows.filter((i) => {
        const current = values(i);
        const matches = current.some((value) =>
          contains
            ? value.toLowerCase().includes(wanted[0]!)
            : wanted.includes(value.toLowerCase()),
        );
        return current.length > 0 && matches !== negative;
      });
    } while (take("and"));
  }
  let warning: string | undefined;
  if (take("order")) {
    if (!take("by")) invalid();
    const field = tokens.pop()?.toLowerCase();
    const descending = take("desc");
    if (!descending) take("asc");
    const direction = descending ? -1 : 1;
    if (field === "updated")
      warning = "The demo board has no update timestamps. Results are in board order.";
    else if (field === "key" || field === "created") rows.sort((a, b) => direction * (a.id - b.id));
    else if (field === "priority")
      rows.sort(
        (a, b) =>
          direction * (JIRA_PRIORITIES.indexOf(b.priority) - JIRA_PRIORITIES.indexOf(a.priority)),
      );
    else if (field === "status")
      rows.sort(
        (a, b) => direction * (JIRA_STATUSES.indexOf(a.status) - JIRA_STATUSES.indexOf(b.status)),
      );
    else if (field === "summary")
      rows.sort((a, b) => direction * a.summary.localeCompare(b.summary));
    else invalid();
  }
  if (tokens.length) invalid();
  return { rows, warning };
}

export function createDemoJiraClient(store: JiraDemoStore, userId: string): JiraClient {
  const cursors = new Map<string, { jql: string; offset: number }>();
  return (query, signal) =>
    safe(async () => {
      signal.throwIfAborted();
      const board = await store.board(userId);
      signal.throwIfAborted();
      const people = board.people.map((p) => ({ accountId: p.id, displayName: p.name }));
      const person = (id: string | null) => people.find((p) => p.accountId === id) ?? null;
      const summary = (i: JiraIssue) => ({
        ...link(i.id),
        summary: i.summary,
        labels: i.label ? [i.label] : [],
        issuetype: { name: i.kind },
        status: { name: i.status },
        priority: { name: i.priority },
        assignee: person(i.assignee),
        reporter: person(i.reporter),
      });
      switch (query.action) {
        case "users":
          return people
            .filter((p) =>
              query.query
                ? p.displayName.toLowerCase().includes(query.query.toLowerCase())
                : p.accountId === userId,
            )
            .slice(0, 10);
        case "projects": {
          const projects = [project].filter((p) =>
            (p.key + " " + p.name).toLowerCase().includes(query.query.toLowerCase()),
          );
          return { total: projects.length, values: projects.slice(query.startAt) };
        }
        case "issueTypes":
          if (query.project !== project.key) invalid();
          return {
            total: JIRA_KINDS.length,
            issueTypes: JIRA_KINDS.slice(query.startAt).map((name) => ({ name, subtask: false })),
          };
        case "issue": {
          const issue = lookup(board, query.issue);
          return { ...summary(issue), description: issue.description };
        }
        case "transitions": {
          const issue = lookup(board, query.issue);
          return transitions.filter((t) => t.name !== issue.status);
        }
        case "comments": {
          const issue = lookup(board, query.issue);
          const comments = board.comments.filter((c) => c.issueId === issue.id).reverse();
          return {
            total: comments.length,
            comments: comments.slice(query.startAt, query.startAt + 5).map((c) => ({
              author: c.bot ? { displayName: JIRA_BOT.slice(1) } : person(c.author),
              created: c.createdAt,
              body: c.body,
            })),
          };
        }
        case "search": {
          const { jql, nextPageToken } = query;
          const page = nextPageToken ? cursors.get(nextPageToken) : undefined;
          if (nextPageToken && page?.jql !== jql) invalid();
          const { rows, warning } = search(board, userId, jql);
          const offset = page?.offset ?? 0;
          const end = offset + 15;
          const cursor = rows.length > end ? String(cursors.size + 1) : undefined;
          if (cursor) cursors.set(cursor, { jql, offset: end });
          return {
            total: rows.length,
            issues: rows.slice(offset, end).map(summary),
            cursor,
            warning,
          };
        }
      }
    });
}

/** Use the same validators and optimistic revision checks as the board UI.
 * Store comments directly, without dispatching the separate Codi command webhook. */
export function executeDemoJiraWrite(store: JiraDemoStore, userId: string, write: JiraWrite) {
  return safe(async () => {
    const input = jiraWriteSchema.safeParse(write).data;
    if (
      !input ||
      Object.values(input).some((value) => typeof value === "string" && sensitive.test(value))
    )
      invalid();
    async function save(raw: unknown) {
      const change = jiraChangeSchema.safeParse(raw).data;
      if (!change) invalid();
      return link((await store.change(userId, change)).id);
    }
    if (input.action === "create") {
      if (input.project !== project.key) invalid();
      return save({
        action: "create",
        fields: {
          kind: input.issueType,
          summary: input.summary,
          description: input.description ?? "",
          label: "",
          priority: "Medium",
          status: "New",
          assignee: input.assignee ?? null,
        },
      });
    }
    const { id, revision, status } = lookup(await store.board(userId), input.issue);
    if (input.action === "comment")
      return save({ action: "comment", id, revision, body: input.body, nonce: randomUUID() });
    if (input.action === "transition") {
      const target = transitions.find(
        (t) => t.id === input.transitionId && t.name === input.transitionName,
      );
      if (!target || target.name === status) throw new JiraError("stale");
      return save({ action: "update", id, revision, fields: { status: target.name } });
    }
    const { summary, description, assignee } = input;
    return save({
      action: "update",
      id,
      revision,
      fields: {
        ...(summary !== undefined && { summary }),
        ...(description !== undefined && { description }),
        ...(assignee !== undefined && { assignee }),
      },
    });
  });
}
