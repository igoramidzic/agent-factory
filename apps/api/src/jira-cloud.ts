import {
  JiraError,
  jiraIssueKey,
  jiraWriteSchema,
  sensitive,
  type JiraAccess,
  type JiraClient,
  type JiraWrite,
} from "@af/core";
import { z } from "zod";

const person = z.object({ accountId: z.string(), displayName: z.string() });
const named = z.object({ name: z.string() });
const issue = z.object({
  key: jiraIssueKey,
  fields: z.object({
    summary: z.string(),
    status: named.nullish(),
    issuetype: named.nullish(),
    priority: named.nullish(),
    assignee: person.nullish(),
    reporter: person.nullish(),
    updated: z.string().optional(),
    duedate: z.string().nullish(),
    description: z.unknown().optional(),
    labels: z.array(z.string()).optional(),
    parent: z.object({ key: jiraIssueKey }).nullish(),
  }),
});
const fields = Object.keys(issue.shape.fields.shape);
const transitions = z.object({
  transitions: z.array(named.extend({ id: z.string(), to: named.optional() })),
});
const comments = z.object({
  total: z.number(),
  comments: z.array(z.object({ author: person.nullish(), created: z.string(), body: z.unknown() })),
});
const projects = z.object({
  total: z.number(),
  values: z.array(named.extend({ key: z.string() })),
});
const issueTypes = z.object({
  total: z.number(),
  issueTypes: z.array(named.extend({ subtask: z.boolean() })),
});
const search = z.object({ issues: z.array(issue), nextPageToken: z.string().nullish() });
const node = z.object({
  type: z.string(),
  text: z.string().optional(),
  attrs: z.object({ text: z.string().optional() }).optional(),
  content: z.array(z.unknown()).optional(),
});

// Read only textual evidence from Atlassian Document Format, ignoring media and link metadata.
function plain(value: unknown, depth = 0): string {
  if (typeof value === "string") return value;
  if (!value || depth >= 24) return "";
  const part = node.parse(value);
  if (part.type === "text") return part.text ?? "";
  if (part.type === "mention") return part.attrs?.text ?? "";
  if (part.type === "hardBreak") return "\n";
  return (
    (part.content ?? []).map((child) => plain(child, depth + 1)).join("") +
    (part.type === "paragraph" || part.type === "heading" ? "\n" : "")
  );
}
function excerpt(value: unknown, max: number) {
  const text = plain(value).trim();
  return text.length > max ? text.slice(0, max) + " [truncated]" : text;
}
function document(text: string) {
  return {
    type: "doc",
    version: 1,
    content: text.split(/\r\n?|\n/).map((line) => ({
      type: "paragraph",
      content: line ? [{ type: "text", text: line }] : [],
    })),
  };
}

const issueLink = (access: JiraAccess, key: string) => ({
  key,
  url: new URL("/browse/" + key, access.site).href,
});

async function request(
  access: JiraAccess,
  transport: typeof fetch,
  signal: AbortSignal | undefined,
  path: string,
  method = "GET",
  data?: unknown,
): Promise<unknown> {
  const timeout = AbortSignal.timeout(15000);
  const response = await transport(
    "https://api.atlassian.com/ex/jira/" +
      encodeURIComponent(access.cloudId) +
      "/rest/api/3/" +
      path,
    {
      method,
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: {
        Authorization: "Bearer " + access.accessToken,
        Accept: "application/json",
        ...(data !== undefined && { "Content-Type": "application/json" }),
      },
      body: JSON.stringify(data),
    },
  );
  if (!response.ok || response.status === 204) {
    await response.body?.cancel().catch(() => {});
    if (response.ok) return;
    const status = response.status;
    if (status === 401 || status === 403 || status === 404) throw new JiraError("denied");
    if (status === 400 || status === 422) throw new JiraError("invalid");
    throw new JiraError("unavailable");
  }
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  if (!response.body) throw new JiraError("unavailable");
  for await (const chunk of response.body as ReadableStream<Uint8Array>) {
    bytes += chunk.byteLength;
    if (bytes > 2 * 1024 * 1024) throw new JiraError("unavailable");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

// Never expose transport, parsing or upstream diagnostics. The model and progress events
// receive only selected fields and fixed error messages.
async function safe<T>(access: JiraAccess, work: () => Promise<T>): Promise<T> {
  try {
    const result = await work();
    if (JSON.stringify(result).includes(access.accessToken)) throw new JiraError("unavailable");
    return result;
  } catch (error) {
    throw error instanceof JiraError ? error : new JiraError("unavailable");
  }
}

export function createJiraClient(access: JiraAccess, transport: typeof fetch = fetch): JiraClient {
  const cursors = new Map<string, { jql: string; token: string }>();
  const projectIssue = ({ key, fields: { description, ...details } }: z.infer<typeof issue>) => ({
    ...issueLink(access, key),
    ...details,
    description: description ? excerpt(description, 12000) : undefined,
  });
  return (input, signal) =>
    safe(access, async () => {
      const get = (path: string) => request(access, transport, signal, path);
      switch (input.action) {
        case "search": {
          const page = input.nextPageToken && cursors.get(input.nextPageToken);
          if (input.nextPageToken && (!page || page.jql !== input.jql))
            throw new JiraError("invalid");
          const result = search.parse(
            await request(access, transport, signal, "search/jql", "POST", {
              jql: input.jql,
              maxResults: 15,
              fields: fields.filter((field) => field !== "description" && field !== "labels"),
              nextPageToken: page ? page.token : undefined,
            }),
          );
          // Keep opaque provider tokens out of model context.
          const cursor = result.nextPageToken ? String(cursors.size + 1) : undefined;
          if (cursor && result.nextPageToken)
            cursors.set(cursor, { jql: input.jql, token: result.nextPageToken });
          return { issues: result.issues.map(projectIssue), cursor };
        }
        case "issue":
          return projectIssue(
            issue.parse(await get("issue/" + input.issue + "?fields=" + fields.join(","))),
          );
        case "transitions":
          return transitions.parse(await get("issue/" + input.issue + "/transitions")).transitions;
        case "comments": {
          const result = comments.parse(
            await get(
              "issue/" +
                input.issue +
                "/comment?orderBy=-created&maxResults=5&startAt=" +
                input.startAt,
            ),
          );
          return {
            total: result.total,
            comments: result.comments.map(({ body, ...other }) => ({
              ...other,
              body: excerpt(body, 3000),
            })),
          };
        }
        case "projects":
          return projects.parse(
            await get(
              "project/search?maxResults=25&startAt=" +
                input.startAt +
                (input.query ? "&query=" + encodeURIComponent(input.query) : ""),
            ),
          );
        case "issueTypes":
          return issueTypes.parse(
            await get(
              "issue/createmeta/" +
                input.project +
                "/issuetypes?maxResults=50&startAt=" +
                input.startAt,
            ),
          );
        case "users":
          return input.query
            ? z
                .array(person)
                .parse(
                  await get("user/search?maxResults=10&query=" + encodeURIComponent(input.query)),
                )
            : [person.parse(await get("myself"))];
      }
    });
}

/** Only the explicit confirmation endpoint calls this. Never replay a failed write. */
export function executeJiraWrite(
  access: JiraAccess,
  write: JiraWrite,
  options: { fetch?: typeof fetch; signal?: AbortSignal } = {},
) {
  return safe(access, async () => {
    const parsed = jiraWriteSchema.safeParse(write);
    if (!parsed.success || sensitive.test(JSON.stringify(parsed.data)))
      throw new JiraError("invalid");
    const input = parsed.data;
    const send = (path: string, method: string, data?: unknown) =>
      request(access, options.fetch ?? fetch, options.signal, path, method, data);
    const path = input.action === "create" ? "issue" : "issue/" + input.issue;
    if (input.action === "comment") {
      await send(path + "/comment", "POST", { body: document(input.body) });
    } else if (input.action === "transition") {
      const current = transitions.parse(await send(path + "/transitions", "GET"));
      if (
        !current.transitions.some(
          (t) => t.id === input.transitionId && t.name === input.transitionName,
        )
      )
        throw new JiraError("stale");
      await send(path + "/transitions", "POST", { transition: { id: input.transitionId } });
    } else if (input.action === "update" && !input.summary && !input.description) {
      await send(path + "/assignee", "PUT", { accountId: input.assignee });
    } else {
      const fields = {
        summary: input.summary,
        description: input.description ? document(input.description) : undefined,
        assignee: input.assignee ? { id: input.assignee } : input.assignee,
      };
      if (input.action === "create") {
        const created = await send(path, "POST", {
          fields: {
            ...fields,
            project: { key: input.project },
            issuetype: { name: input.issueType },
          },
        });
        return issueLink(access, z.object({ key: jiraIssueKey }).parse(created).key);
      }
      await send(path, "PUT", { fields });
    }
    return issueLink(access, input.issue);
  });
}
