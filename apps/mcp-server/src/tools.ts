/**
 * The MCP tools as plain objects: each maps validated input to one client call and
 * formats the result. Registration with the SDK is separate (see server.ts) so the
 * handlers can be tested against a fake client with no transport.
 */
import {
  ApiError,
  ConfigError,
  followTask,
  listAllEvents,
  renderCatalog,
  renderEvent,
  renderQuestion,
  renderTaskDetail,
  renderTaskList,
  plainStyle,
  type AgentFactoryClient,
  type RenderContext,
} from "@af/client";
import type { EventDto, InputRequestDto, TaskDetailDto } from "@af/core";
import { githubRepoRequestSchema, repoSearchSchema } from "@af/core/api-contract";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

const ctx: RenderContext = { style: plainStyle, width: 110, time: false, idLength: 36 };

export const RECENT_EVENTS = 15;
export const DEFAULT_WAIT_SECONDS = 120;
export const MAX_WAIT_SECONDS = 600;

export interface ToolCallContext {
  /** Fires when the MCP client cancels the request. */
  signal?: AbortSignal | undefined;
}

export interface Tool {
  name: string;
  title: string;
  description: string;
  shape: z.ZodRawShape;
  annotations: ToolAnnotations;
  /** Validates `rawArgs` against `shape`, runs the handler, and never throws. */
  call(rawArgs: unknown, context?: ToolCallContext): Promise<CallToolResult>;
}

function defineTool<S extends z.ZodRawShape>(def: {
  name: string;
  title: string;
  description: string;
  shape: S;
  annotations: ToolAnnotations;
  run: (args: z.infer<z.ZodObject<S>>, context: ToolCallContext) => Promise<CallToolResult>;
}): Tool {
  const schema = z.object(def.shape);
  return {
    name: def.name,
    title: def.title,
    description: def.description,
    shape: def.shape,
    annotations: def.annotations,
    async call(rawArgs, context = {}) {
      const parsed = schema.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return errorResult(
          `Invalid arguments: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`,
        );
      }
      try {
        return await def.run(parsed.data, context);
      } catch (error) {
        return errorResult(describeError(error));
      }
    },
  };
}

export function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    return error.status > 0
      ? `${error.message} (HTTP ${error.status}, ${error.code})`
      : error.message;
  }
  if (error instanceof ConfigError) return error.message;
  return error instanceof Error ? error.message : String(error);
}

function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function ok(text: string, structured?: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text }],
    ...(structured ? { structuredContent: structured } : {}),
  };
}

const answerHint = (input: InputRequestDto, taskId: string): string =>
  input.kind === "escalation"
    ? `Ask the user how to proceed (do not decide for them), then call reply_to_task with task_id ${taskId} and either choice (an option id above) or decisions [{finding_id, decision: "fix"|"accept"}] covering every finding listed, optionally with text for extra instructions.`
    : `Show this question to the user and ask them; do not answer for them. Then call reply_to_task with task_id ${taskId} and choice (an option id above) or text (free-form, e.g. a repo as TLA/repo).`;

async function recentEvents(client: AgentFactoryClient, id: string): Promise<EventDto[]> {
  return (await listAllEvents(client, id)).slice(-RECENT_EVENTS);
}

interface TaskReport {
  task: TaskDetailDto;
  recentEvents: EventDto[];
  extra?: Record<string, unknown>;
  note?: string;
}

function taskReport({ task, recentEvents: events, extra, note }: TaskReport): CallToolResult {
  const lines = [
    ...(note ? [note, ""] : []),
    ...renderTaskDetail(task, ctx, { replyHint: answerHint }),
  ];
  if (events.length > 0) {
    lines.push("", `Last ${events.length} event(s):`);
    for (const event of events) {
      for (const line of renderEvent(event, ctx)) lines.push(`  [${event.seq}] ${line}`);
    }
  }
  return ok(lines.join("\n"), {
    task,
    recentEvents: events,
    lastSeq: events[events.length - 1]?.seq ?? 0,
    ...extra,
  });
}

const taskId = z
  .string()
  .min(1)
  .describe("The full task id (UUID) from submit_task or list_tasks.");

export type IntakeClient = Pick<
  AgentFactoryClient,
  "catalog" | "createTask" | "getTask" | "listTasks"
> &
  Partial<Pick<AgentFactoryClient, "githubStatus" | "addGitHubRepo">>;

async function listRepos(client: IntakeClient, args: z.infer<typeof repoSearchSchema>) {
  const catalog = await client.catalog({ discover: "gitlab", ...args });
  const lines = catalog.tlas.length ? renderCatalog(catalog, ctx) : [];
  if (catalog.gitlab?.length) {
    lines.push("Additional GitLab projects (use gitlab:group/project without tla):");
    for (const project of catalog.gitlab) {
      lines.push(project.repo ? "  " + project.repo : `  ${project.slug} — ${project.blocked}`);
    }
  }
  if (catalog.warning) lines.push(catalog.warning);
  if (catalog.nextCursor) {
    lines.push(
      `More GitLab projects: call list_repos with cursor "${catalog.nextCursor}" and the same search and scope.`,
    );
  }
  if (args.cursor || !catalog.githubAvailable || !client.githubStatus) {
    return ok(lines.join("\n") || "No repositories found.", { ...catalog });
  }
  const search = args.search?.toLowerCase();

  // Like the picker, only offer discovery for repositories outside the catalog.
  // A GitLab repository can have the same owner/name as a GitHub repository.
  const cloneUrl = /^(https:\/\/github\.com\/|git@github\.com:)/i;
  const seen = new Set<string>();
  for (const { repos } of catalog.tlas) {
    for (const { scmProvider, slug } of repos) {
      if (scmProvider === "github" || (scmProvider === "git" && cloneUrl.test(slug))) {
        seen.add(
          slug
            .toLowerCase()
            .replace(cloneUrl, "")
            .replace(/\.git$/, ""),
        );
      }
    }
  }
  const directory = await client.githubStatus().catch(() => null);
  if (!directory) {
    const warning = "GitHub discovery unavailable. Check gh auth status on the local machine.";
    return ok([...lines, "", warning].join("\n"), { ...catalog, warning });
  }
  const github = directory.projects
    .filter(
      (project) =>
        !seen.has(project.slug.toLowerCase()) &&
        (!search || (project.slug + " " + project.description).toLowerCase().includes(search)),
    )
    .map(({ slug, archived, defaultBranch, canPush }) => {
      const blocked = archived
        ? "Archived"
        : !defaultBranch
          ? "No default branch"
          : !canPush
            ? "No push access"
            : null;
      return blocked ? { slug, blocked } : { slug, repo: "github:" + slug };
    });
  lines.push("", "Additional GitHub repositories (use github:owner/repo without tla):");
  if (!github.length) lines.push("  None");
  for (const choice of github) {
    lines.push(choice.blocked ? "  " + choice.slug + " — " + choice.blocked : "  " + choice.repo);
  }
  return ok(lines.join("\n").trim(), { ...catalog, github });
}

/** Hosted connections can start and inspect work. Only the full stdio server can
 * read event logs, relay decisions or control work that has already started. */
export function createIntakeTools(
  client: IntakeClient,
  loadEvents?: (id: string) => Promise<EventDto[]>,
): Tool[] {
  const replyHint = loadEvents
    ? answerHint
    : () => "Show this question to the user. They must answer in Agent Factory.";
  return [
    defineTool({
      name: "submit_task",
      title: "Submit a coding task",
      description:
        "Start a background coding task only when the user asks. The worker can push code and open or update a pull request. Returns the task ID immediately. " +
        (loadEvents
          ? "Follow with get_task or wait_for_task. If awaiting_input, show the human the question and relay their answer with reply_to_task. "
          : "Follow with get_task. If awaiting_input, ask the user to respond in Agent Factory. ") +
        "Use the repository the user explicitly selected. If missing or ambiguous, show options from list_repos and ask the user to choose before submitting.",
      shape: {
        request_id: z
          .uuid()
          .optional()
          .describe(
            "Use a fresh UUID per new request and keep it unchanged for retries, including after a timeout.",
          ),
        prompt: z
          .string()
          .trim()
          .min(1)
          .max(20_000)
          .describe("What to change, in plain language, with enough context for an engineer."),
        tla: z.string().optional().describe("Three-letter area key, e.g. PAY. Optional."),
        repo: z
          .string()
          .trim()
          .min(1)
          .describe(
            "User-selected TLA/repo, unique name or alias. For a new project use the exact gitlab:group/subgroup/project or github:owner/repo from list_repos without tla. This connects it on submission.",
          ),
        base_branch: z
          .string()
          .optional()
          .describe(
            "Starting branch and target for a new pull request. Set this when the user asks to branch off a named branch. Omit when unsure.",
          ),
        max_review_rounds: z
          .number()
          .int()
          .min(1)
          .max(10)
          .optional()
          .describe("Cap on author/reviewer rounds."),
        pr: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Number of an existing pull request to work on: its branch is updated and no new PR is opened. Optional.",
          ),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      async run(args) {
        let target = { repo: args.repo, ...(args.tla ? { tla: args.tla } : {}) };
        if (/^github:/i.test(args.repo)) {
          if (!client.addGitHubRepo) return errorResult("GitHub discovery is unavailable.");
          const parsed = githubRepoRequestSchema.safeParse({
            slug: args.repo.slice("github:".length),
          });
          if (!parsed.success || args.tla) {
            return errorResult("Use github:owner/repo without a separate tla.");
          }
          // The same call as the picker rechecks permissions and preserves catalog overrides.
          target = await client.addGitHubRepo(parsed.data.slug);
        }
        const task = await client.createTask({
          via: "mcp",
          ...(args.request_id && { requestId: args.request_id }),
          prompt: args.prompt,
          ...target,
          ...(args.base_branch ? { baseBranch: args.base_branch } : {}),
          ...(args.max_review_rounds ? { maxReviewRounds: args.max_review_rounds } : {}),
          ...(args.pr ? { pr: args.pr } : {}),
        });
        const lines = [
          `Task submitted: ${task.id}`,
          `Status: ${task.status} (${task.phase}). Use get_task to follow it.`,
        ];
        if (task.pendingInput) {
          lines.push(
            "",
            ...renderQuestion(task.pendingInput, ctx, replyHint(task.pendingInput, task.id)),
          );
        }
        return ok(lines.join("\n"), { task });
      },
    }),

    defineTool({
      name: "list_tasks",
      title: "List tasks",
      description:
        "List the user's tasks, newest first, with id, status, phase, target repo and title. Tasks with status awaiting_input are blocked on a question for the user.",
      shape: {
        status: z
          .string()
          .optional()
          .describe(
            "Comma-separated statuses to include: queued, running, awaiting_input, completed, failed, cancelled.",
          ),
        cursor: z
          .string()
          .max(100)
          .optional()
          .describe(
            "Pass nextCursor from the previous page with the same status filter to list older tasks.",
          ),
        limit: z.number().int().min(1).max(100).default(20).describe("Maximum number of tasks."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
      async run(args) {
        const { tasks, nextCursor } = await client.listTasks(args);
        const lines = renderTaskList(tasks, ctx);
        if (nextCursor)
          lines.push(
            `Older tasks: call list_tasks with cursor ${nextCursor} and the same status filter.`,
          );
        return ok(lines.join("\n"), { tasks, nextCursor: nextCursor ?? null });
      },
    }),

    defineTool({
      name: "get_task",
      title: "Get task status",
      description:
        "Get a task's status, phase, pending question, pull request link or error. " +
        (loadEvents
          ? "Includes recent events. Use wait_for_task for changes."
          : "Ask the user to answer pending questions in Agent Factory."),
      shape: { task_id: taskId },
      annotations: { readOnlyHint: true, openWorldHint: false },
      async run(args) {
        if (!loadEvents) {
          const task = await client.getTask(args.task_id);
          return ok(renderTaskDetail(task, ctx, { replyHint }).join("\n"), { task });
        }
        const [task, events] = await Promise.all([
          client.getTask(args.task_id),
          loadEvents(args.task_id),
        ]);
        return taskReport({ task, recentEvents: events });
      },
    }),

    defineTool({
      name: "list_repos",
      title: "List repositories",
      description:
        "List saved repositories and discover GitLab and local GitHub projects without connecting them. Use scope all for every visible GitLab project. Follow nextCursor until null. Only submit an explicitly selected repository. Blocked projects are informational.",
      shape: repoSearchSchema.shape,
      annotations: { readOnlyHint: true, openWorldHint: true },
      run: (args) => listRepos(client, args),
    }),
  ];
}

export function createTools(client: AgentFactoryClient): Tool[] {
  return [
    ...createIntakeTools(client, (id) => recentEvents(client, id)),
    defineTool({
      name: "get_task_events",
      title: "Get task events",
      description:
        "Read a task's event log (steps, agent messages, check results, review rounds) in order, after a given sequence number. Use the returned lastSeq as after_seq to page forward.",
      shape: {
        task_id: taskId,
        after_seq: z
          .number()
          .int()
          .min(0)
          .default(0)
          .describe("Return only events with seq greater than this."),
        limit: z.number().int().min(1).max(200).default(50).describe("Maximum number of events."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
      async run(args) {
        const { events } = await client.listEvents(args.task_id, {
          after: args.after_seq,
          limit: args.limit,
        });
        const lines = events.flatMap((event) =>
          renderEvent(event, ctx).map((line) => `[${event.seq}] ${line}`),
        );
        const lastSeq = events[events.length - 1]?.seq ?? args.after_seq;
        return ok(lines.length > 0 ? lines.join("\n") : "No new events.", { events, lastSeq });
      },
    }),

    defineTool({
      name: "wait_for_task",
      title: "Wait for a task",
      description:
        `Block until the task finishes (completed, failed, cancelled) or needs the user's input (awaiting_input), or until timeout_seconds passes (default ${DEFAULT_WAIT_SECONDS}, max ${MAX_WAIT_SECONDS}). ` +
        "Returns the same report as get_task, plus timedOut in the structured result. If it timed out the task is still running: call it again to keep waiting. Use this instead of polling get_task.",
      shape: {
        task_id: taskId,
        timeout_seconds: z
          .number()
          .min(0)
          .max(MAX_WAIT_SECONDS)
          .default(DEFAULT_WAIT_SECONDS)
          .describe("How long to wait before giving up and reporting the current state."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
      async run(args, context) {
        const deadline = AbortSignal.timeout(Math.trunc(args.timeout_seconds * 1000));
        const signal = context.signal ? AbortSignal.any([deadline, context.signal]) : deadline;
        let timedOut = false;
        try {
          await followTask(client, args.task_id, {
            signal,
            onEvent: () => undefined,
          });
        } catch (error) {
          if (!(error instanceof Error && error.name === "AbortError")) throw error;
          timedOut = true;
        }
        const [task, events] = await Promise.all([
          client.getTask(args.task_id),
          recentEvents(client, args.task_id),
        ]);
        const note = timedOut
          ? `Timed out after ${args.timeout_seconds}s; the task is still ${task.status}. Call wait_for_task again to keep waiting.`
          : undefined;
        return taskReport({
          task,
          recentEvents: events,
          extra: { timedOut },
          ...(note ? { note } : {}),
        });
      },
    }),

    defineTool({
      name: "reply_to_task",
      title: "Answer a task's question",
      description:
        "Answer the question a task is waiting on (status awaiting_input). IMPORTANT: ask the human and relay their answer; never answer on the user's behalf, because these questions are decisions that belong to them (which repo to change, or how to settle a review disagreement before a PR is opened). " +
        "Give choice (an option id from the question), or text (free-form, e.g. a repo as TLA/repo, or instructions to the author), or for a review escalation, decisions: one entry per disputed finding with decision 'fix' (side with the reviewer) or 'accept' (ship as is).",
      shape: {
        task_id: taskId,
        choice: z.string().optional().describe("An option id from the pending question."),
        text: z.string().optional().describe("Free-form answer or extra instructions."),
        decisions: z
          .array(
            z.object({
              finding_id: z.string().describe("Finding id from the escalation, e.g. R1-F1."),
              decision: z.enum(["fix", "accept"]),
              note: z.string().optional(),
            }),
          )
          .optional()
          .describe(
            "Per-finding decisions for a review escalation; must cover every disputed finding.",
          ),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      async run(args) {
        if (!args.choice && !args.text && !args.decisions?.length) {
          return errorResult("Give a choice, text, or decisions.");
        }
        const task = await client.reply(args.task_id, {
          ...(args.choice ? { choice: args.choice } : {}),
          ...(args.text ? { text: args.text } : {}),
          ...(args.decisions?.length
            ? {
                decisions: args.decisions.map((d) => ({
                  findingId: d.finding_id,
                  decision: d.decision,
                  ...(d.note ? { note: d.note } : {}),
                })),
              }
            : {}),
        });
        return ok(
          `Answer sent. Task ${task.id} is now ${task.status} (${task.phase}). Use wait_for_task to follow it.`,
          { task },
        );
      },
    }),

    defineTool({
      name: "send_message",
      title: "Send a message to a task",
      description:
        "Send the task a message. On a task that has stopped (completed, failed or cancelled) it starts the next turn: ask for changes or fixes to work the task already produced, and the agent continues with the same context on the same branch and pull request. " +
        "On a task that is queued or running it steers the work in progress: the author reads it at its next step (after its current tool call), or in its next pass if it has already handed the change on, in which case the change goes back to it before it is published. " +
        "Use reply_to_task instead when the task is waiting on a question (awaiting_input); this tool is rejected then, and while a cancellation is pending. Follow the task with wait_for_task.",
      shape: {
        task_id: taskId,
        text: z
          .string()
          .min(1)
          .max(20_000)
          .describe("The follow-up request or question, in plain language."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      async run(args) {
        const task = await client.sendMessage(args.task_id, { text: args.text });
        const events = await recentEvents(client, args.task_id);
        return taskReport({
          task,
          recentEvents: events,
          note: `Message sent. Task ${task.id} is now ${task.status} (${task.phase}); use wait_for_task to follow it.`,
        });
      },
    }),

    defineTool({
      name: "cancel_task",
      title: "Cancel a task",
      description:
        "Cancel a task that has not finished. No pull request is opened. Only do this when the user asks.",
      shape: { task_id: taskId },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      async run(args) {
        const task = await client.cancel(args.task_id);
        return ok(`Task ${task.id} is now ${task.status}.`, { task });
      },
    }),

    defineTool({
      name: "delete_task",
      title: "Delete a task",
      description:
        "Permanently delete a task and its history (events, questions, the agent's conversation). Pull requests and branches it opened are left as they are. A running task must be cancelled first. Only do this when the user asks.",
      shape: { task_id: taskId },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      async run(args) {
        await client.deleteTask(args.task_id);
        return ok(`Task ${args.task_id} is deleted.`, { deleted: args.task_id });
      },
    }),
  ];
}
