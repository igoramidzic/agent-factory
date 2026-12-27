/**
 * Pure rendering: API objects in, lines of text out. No I/O, so it is unit-testable and
 * shared by every command. A chat's events follow the API contract. Those of a task from
 * before chats do not, so their fields are read defensively and unknown shapes degrade to a
 * compact summary.
 */
import type { CatalogResponse, EventDto, TaskDetailDto, TaskDto } from "@af/core";
import {
  boxExplanation,
  conversationEventSchema,
  planMarkdown,
  planSchema,
  toolDetailSchema,
  type DraftEvent,
  type ExecutionPayload,
  type PublicationEvent,
} from "@af/core/api-contract";
import { plainStyle, type Style } from "./style";

export interface RenderContext {
  style: Style;
  /** Terminal width used to truncate long single-line output. */
  width: number;
  /** Prefix events with a local HH:MM:SS timestamp. */
  time: boolean;
  /** Characters of the task id shown in lists; machine consumers want the whole id. */
  idLength?: number;
  /** Show the end of each tool call's output, not just how it ended. */
  verbose?: boolean;
}

export const defaultContext: RenderContext = { style: plainStyle, width: 100, time: false };

type Payload = Record<string, unknown>;

function isRecord(value: unknown): value is Payload {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(payload: Payload, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return undefined;
}

function num(payload: Payload, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}

export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function truncate(text: string, max: number): string {
  if (max <= 1 || text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

/**
 * Breaks text into lines of at most `width` characters, at spaces where it can,
 * keeping the text's own line breaks. Nothing is dropped.
 */
export function wrap(text: string, width: number): string[] {
  const room = Math.max(10, width);
  const lines: string[] = [];
  for (const raw of text.trimEnd().split("\n")) {
    let rest = raw.replace(/\s+$/, "");
    while (rest.length > room) {
      const space = rest.lastIndexOf(" ", room);
      const cut = space > 0 ? space : room;
      lines.push(rest.slice(0, cut));
      rest = rest.slice(cut).replace(/^ +/, "");
    }
    lines.push(rest);
  }
  return lines;
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}

export function formatAge(iso: string, now: Date = new Date()): string {
  const seconds = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 1000));
  if (Number.isNaN(seconds)) return "?";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m${String(Math.round(seconds % 60)).padStart(2, "0")}s`;
}

function compactJson(value: unknown): string {
  try {
    return oneLine(JSON.stringify(value) ?? "");
  } catch {
    return "";
  }
}

function clock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "        ";
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

/** How a tool call ended, under the line that started it; its output when verbose. */
function toolResultLines(p: Payload, ctx: RenderContext): string[] {
  const { style } = ctx;
  const ms = num(p, "durationMs");
  const exitCode = num(p, "exitCode");
  const status =
    p["timedOut"] === true
      ? "timed out"
      : exitCode !== undefined
        ? `exit ${exitCode}`
        : p["isError"] === true
          ? "error"
          : "ok";
  const failed = p["timedOut"] === true || p["isError"] === true;
  const error = failed ? str(p, "error") : undefined;
  const head = truncate(
    `      -> ${status}${ms !== undefined ? ` in ${formatDuration(ms)}` : ""}${error ? `: ${oneLine(error)}` : ""}`,
    ctx.width - 12,
  );
  return [
    failed ? style.red(head) : style.dim(head),
    ...outputLines(str(p, "output", "outputTail"), ctx),
  ];
}

const VERBOSE_OUTPUT_LINES = 12;

const SEVERITY_RANK = new Map(["blocker", "major", "minor", "nit"].map((s, i) => [s, i]));

/**
 * Renders a task's events in order. An answer streams in pieces and comes whole when its turn
 * completes, so the pieces are shown only when the turn ends without that.
 */
export function eventRenderer(ctx: RenderContext = defaultContext): (event: EventDto) => string[] {
  let streamed = "";
  return (event) => {
    const { type, payload: p } = event;
    if (type === "agent.message" && p["messageId"] && !p["note"]) {
      if (typeof p["text"] === "string") streamed += p["text"];
      return [];
    }
    const unfinished = type === "task.cancelled" || type === "task.failed" ? streamed : "";
    // A remark repeats what streamed before it, and a status begins a turn, or begins it again.
    if (type === "agent.message" || (type.startsWith("task.") && type !== "task.log"))
      streamed = "";
    return renderEvent(event, ctx, unfinished);
  };
}

/** One event, below the `answer` that it leaves unfinished. */
export function renderEvent(
  event: EventDto,
  ctx: RenderContext = defaultContext,
  answer = "",
): string[] {
  const lines = [
    ...answerLines(answer, ctx),
    ...(chatEventLines(event, ctx) ?? eventLines(event, ctx)),
  ];
  if (lines.length === 0) return [];
  const prefix = ctx.time ? `${ctx.style.dim(clock(event.createdAt))} ` : "";
  const pad = " ".repeat(ctx.time ? 9 : 0);
  return lines.map((line, index) => (index === 0 ? prefix : pad) + line);
}

const answerLines = (text: string, { style }: RenderContext) =>
  text.trim()
    ? text
        .trim()
        .split("\n")
        .map((line) => `${style.cyan("|")} ${line}`.trimEnd())
    : [];

/** A chat's own events, and undefined for any other. */
function chatEventLines(event: EventDto, ctx: RenderContext): string[] | undefined {
  const { data } = conversationEventSchema.safeParse(event);
  switch (data?.type) {
    case "repo.resolved":
      return [];
    case "branch.switched": {
      const { repository, to } = data.payload;
      return [`Branch: ${ctx.style.bold(to)} in ${repository}`];
    }
    case "agent.message":
      // Pieces of the answer: see eventRenderer.
      return data.payload.note ? wrap(data.payload.text, ctx.width - 12) : [];
    case "execution":
      return executionLines(data.payload, ctx);
    case "draft":
      return draftLines(data.payload, ctx);
    case "publication":
      return publicationLines(data.payload, ctx);
    default:
      return undefined;
  }
}

function executionLines(p: ExecutionPayload, ctx: RenderContext): string[] {
  const { style } = ctx;
  if (p.phase === "requested") {
    // The edits themselves are named by the draft's own event.
    if (p.draftRevision && p.operation.command === "Edit files") return [];
    const where = p.operation.cwd === "." ? "" : `${p.operation.cwd} `;
    return [style.dim(truncate(`   ${where}$ ${p.operation.command}`, ctx.width - 12))];
  }
  if (!("result" in p)) return [];
  const { exitCode, failure, boxFailure, durationMs, stdout, stderr } = p.result;
  const status =
    failure === "infrastructure"
      ? boxExplanation(boxFailure)
      : failure === "timeout"
        ? "timed out"
        : (failure ?? `exit ${exitCode ?? "?"}`);
  const head = `      -> ${status}${durationMs && !failure ? ` in ${formatDuration(durationMs)}` : ""}`;
  return [
    failure || exitCode !== 0 ? style.red(head) : style.dim(head),
    ...outputLines([stdout, stderr].filter(Boolean).join("\n"), ctx),
  ];
}

function draftLines(p: DraftEvent, ctx: RenderContext): string[] {
  const { style } = ctx;
  switch (p.phase) {
    case "requested":
      return (p.files ?? []).map(({ path, action }) => style.dim(`   ${action} ${path}`));
    case "saved":
      return [style.dim("Draft saved")];
    case "restored":
      return [style.dim("Draft restored")];
    case "discarded":
      return [style.dim("Draft discarded")];
    case "partial":
      return [style.yellow("Partial work is available")];
    case "conflict":
      return [style.yellow("The branch changed, so the draft needs a look")];
    case "failed":
      return [style.red("The edit was interrupted")];
    default:
      return [];
  }
}

function publicationLines(p: PublicationEvent, ctx: RenderContext): string[] {
  const { style } = ctx;
  const request = p.link && `#${p.link.number}: ${p.link.url}`;
  const line = {
    preparing: undefined,
    queued: undefined,
    pushed: undefined,
    creating: undefined,
    finishing: undefined,
    reconciling: undefined,
    pushing: style.dim(`Pushing ${p.branch}`),
    ready: style.yellow(`Ready to publish ${p.branch}. Confirm it in the web app.`),
    published: `${style.green("Published")} ${request ?? p.branch}`,
    missing: style.yellow(`Pushed ${p.branch}, but no request was opened`),
    uncertain: style.yellow(`The code host did not say whether ${p.branch} was published`),
    blocked: style.red("Publication blocked"),
    stopped: style.yellow("Publication stopped"),
  }[p.phase];
  return line ? [line] : [];
}

/** The end of a command's output, when verbose. */
function outputLines(output: string | undefined, ctx: RenderContext): string[] {
  if (!ctx.verbose || !output) return [];
  const tail = output.trimEnd().split("\n").slice(-VERBOSE_OUTPUT_LINES);
  return tail.map((line) => ctx.style.dim(`         ${truncate(line, ctx.width - 21)}`));
}

function eventLines(event: EventDto, ctx: RenderContext): string[] {
  const { style } = ctx;
  const p = event.payload;
  const room = Math.max(20, ctx.width - 12);

  switch (event.type) {
    case "task.created":
      return [style.bold("Task created")];
    case "task.status": {
      const status = str(p, "status");
      const phase = str(p, "phase");
      return [
        style.dim(`status: ${[status, phase].filter(Boolean).join(" / ") || compactJson(p)}`),
      ];
    }
    case "task.log":
      // Snapshots for live indicators are not transcript entries.
      if (["sandbox.stats", "changes", "agent.context"].includes(String(p["kind"]))) return [];
      // In full: these are what the task says it is doing, or why something broke.
      return wrap(str(p, "message", "text") ?? compactJson(p), room).map((line) => style.dim(line));
    case "repo.resolved": {
      const tla = str(p, "tla", "tlaKey");
      const repo = str(p, "repo", "repoName", "slug", "repoSlug");
      const target = tla && repo ? `${tla}/${repo}` : (repo ?? tla ?? compactJson(p));
      return [`Repo: ${style.bold(target)}`];
    }
    case "input.requested": {
      const question = str(p, "question");
      return [
        style.yellow("? Waiting for your input") +
          (question ? style.dim(` - ${truncate(oneLine(question), room - 26)}`) : ""),
      ];
    }
    case "input.answered": {
      const answer = str(p, "choice", "text", "answer");
      return [style.dim(`Answered${answer ? `: ${truncate(oneLine(answer), room)}` : ""}`)];
    }
    case "step.started":
      return [`${style.cyan("->")} ${stepName(p)}`];
    case "step.finished": {
      const ok = stepOk(p);
      const ms = num(p, "durationMs", "elapsedMs");
      const detail = [
        str(p, "status", "outcome"),
        ms !== undefined ? formatDuration(ms) : undefined,
      ]
        .filter(Boolean)
        .join(", ");
      const mark = ok === false ? style.red("!!") : style.green("ok");
      return [`${mark} ${stepName(p)}${detail ? style.dim(` (${detail})`) : ""}`];
    }
    case "agent.message": {
      const role = str(p, "role", "agent") ?? "agent";
      const text = oneLine(str(p, "text", "message", "content") ?? compactJson(p));
      return [`${style.dim(`[${role}]`)} ${truncate(text, room - role.length - 3)}`];
    }
    case "agent.tool": {
      if (p["phase"] === "finished") return toolResultLines(p, ctx);
      const tool = str(p, "tool", "name") ?? "tool";
      const arg =
        str(p, "summary", "command", "path") ?? (p["input"] ? compactJson(p["input"]) : "");
      const { query } = toolDetailSchema.safeParse(p["detail"]).data ?? {};
      return [
        style.dim(
          truncate(
            `   ${tool}${arg ? ` ${oneLine(arg)}` : ""}${query ? ` “${query}”` : ""}`,
            ctx.width - 12,
          ),
        ),
      ];
    }
    case "agent.checklist": {
      const steps = Array.isArray(p["steps"]) ? p["steps"].map(String) : [];
      const done = num(p, "done") ?? 0;
      // The whole list once, then a line for each step the agent moves on to.
      const lines = done
        ? [`${done}/${steps.length} ${steps[done] ?? "All steps done"}`]
        : steps.map((step, index) => `${index + 1}. ${step}`);
      return lines.map((line) => style.dim(truncate(`   ${oneLine(line)}`, room)));
    }
    case "verify.result":
      return verifyLines(p, ctx);
    case "review.round":
      return reviewLines(p, ctx);
    case "pr.opened": {
      const url = str(p, "url");
      const number = num(p, "number");
      return [
        `${style.green("PR opened")}${number !== undefined ? ` #${number}` : ""}${url ? `: ${url}` : ""}${p["draft"] === true ? " (draft)" : ""}`,
      ];
    }
    case "draft.confirmed":
    case "user.message": {
      const text = str(p, "text", "message");
      const files = num(p, "fileCount");
      if (!text && files)
        return [`${style.bold("You:")} ${files} ${files === 1 ? "file" : "files"}`];
      if (!text) return [style.dim(`user.message ${truncate(compactJson(p), room)}`)];
      const [first = "", ...rest] = text.trim().split("\n");
      return [`${style.bold("You:")} ${first}`, ...rest.map((line) => `     ${line}`)];
    }
    case "pr.updated": {
      const url = str(p, "url");
      const number = num(p, "number");
      return [
        `${style.green("PR updated")}${number !== undefined ? ` #${number}` : ""}${url ? `: ${url}` : ""}`,
      ];
    }
    case "branch.pushed": {
      const branch = str(p, "branch") ?? "branch";
      const url = str(p, "url");
      return [
        `${style.green(p["updated"] === true ? "Branch updated" : "Branch pushed")}: ${branch}`,
        ...(url ? [`   open a merge request: ${url}`] : []),
      ];
    }
    case "task.completed": {
      const summary = str(p, "summary");
      const plan = planSchema.safeParse(p["plan"]).data;
      if (summary)
        return [
          style.green("Completed"),
          ...(plan ? [...answerLines(planMarkdown(plan), ctx), ""] : []),
          ...answerLines(summary, ctx),
        ];
      const note = str(p, "message", "reason");
      return [style.green("Completed") + (note ? `: ${truncate(oneLine(note), room)}` : "")];
    }
    case "task.failed": {
      const note = str(p, "error", "message", "reason");
      if (!note) return [style.red("Failed")];
      const [first = "", ...rest] = wrap(note, room - 8);
      return [`${style.red("Failed")}: ${first}`, ...rest.map((line) => `        ${line}`)];
    }
    case "task.cancelled": {
      const note = str(p, "reason", "message");
      return [style.yellow("Cancelled") + (note ? `: ${truncate(oneLine(note), room)}` : "")];
    }
    // A newer service sends types that this version does not know.
    default:
      return [];
  }
}

/** What each step of a task from before chats is called; others show as they were named. */
const STEP_NAMES: Record<string, string> = {
  container: "starting a container",
  resolve: "checking the repository",
  workspace: "setting up the sandbox",
  setup: "installing dependencies",
  implement: "writing the change",
  verify: "running checks",
  review: "reviewing",
  publish: "publishing",
};

function stepName(p: Payload): string {
  const step = str(p, "step", "name", "title", "label") ?? "step";
  return STEP_NAMES[step] ?? step;
}

function stepOk(p: Payload): boolean | undefined {
  for (const key of ["ok", "success", "passed"]) {
    if (typeof p[key] === "boolean") return p[key];
  }
  const status = str(p, "status", "outcome");
  if (status && /fail|error/i.test(status)) return false;
  return undefined;
}

function verifyLines(p: Payload, ctx: RenderContext): string[] {
  const { style } = ctx;
  const checks = Array.isArray(p["checks"]) ? p["checks"].filter(isRecord) : [p];
  const lines = checks.map((check) => {
    const command = str(check, "command") ?? "check";
    const passed = check["passed"] === true;
    const onBase = check["failedOnBase"] === true;
    if (passed) return `${style.green("PASS")} ${command}`;
    return `${style.red("FAIL")} ${command}${onBase ? style.dim(" (also fails on the base commit)") : ""}`;
  });
  return lines.length > 0 ? lines : [style.dim(`checks ${compactJson(p)}`)];
}

function reviewLines(p: Payload, ctx: RenderContext): string[] {
  const { style } = ctx;
  const round = num(p, "round");
  const verdict = str(p, "verdict");
  const summary = str(p, "summary");
  const head = [
    style.bold(`Review round ${round ?? "?"}`),
    verdict ? (verdict === "approve" ? style.green(verdict) : style.yellow(verdict)) : undefined,
    p["advisory"] === true ? style.dim("(advisory)") : undefined,
  ]
    .filter(Boolean)
    .join(" ");
  const lines = [head];
  if (summary) lines.push(`   ${truncate(oneLine(summary), Math.max(20, ctx.width - 14))}`);

  const findings = (Array.isArray(p["findings"]) ? p["findings"] : []).filter(isRecord);
  const sorted = [...findings].sort(
    (a, b) =>
      (SEVERITY_RANK.get(str(a, "severity") ?? "") ?? 99) -
      (SEVERITY_RANK.get(str(b, "severity") ?? "") ?? 99),
  );
  for (const finding of sorted) {
    const severity = str(finding, "severity") ?? "?";
    const id = str(finding, "id", "findingId");
    const title = str(finding, "title") ?? "(untitled)";
    const file = str(finding, "file");
    const line = num(finding, "line");
    const where = file ? ` (${file}${line !== undefined ? `:${line}` : ""})` : "";
    const tag = `[${severity}]`;
    const colored =
      severity === "blocker" || severity === "major" ? style.red(tag) : style.dim(tag);
    lines.push(
      `   ${colored}${id ? ` ${id}` : ""} ${truncate(oneLine(title), ctx.width - 24)}${style.dim(where)}`,
    );
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export function taskTarget(task: Pick<TaskDto, "tla" | "repo">): string {
  if (task.tla && task.repo) return `${task.tla}/${task.repo}`;
  return task.repo ?? task.tla ?? "-";
}

export function renderTaskList(
  tasks: readonly TaskDto[],
  ctx: RenderContext = defaultContext,
  now: Date = new Date(),
): string[] {
  if (tasks.length === 0) return ["No tasks."];
  const cols = tasks.map((task) => ({
    id: task.id.slice(0, ctx.idLength ?? 8),
    status: task.status,
    target: taskTarget(task),
    age: formatAge(task.createdAt, now),
    title: task.title,
    turns: task.turns,
  }));
  const w = (key: "status" | "target" | "age") => Math.max(...cols.map((c) => c[key].length));
  const [ws, wt, wa] = [w("status"), w("target"), w("age")];
  return cols.map((c) => {
    const status = c.status.padEnd(ws);
    const rest = `${c.target.padEnd(wt)}  ${c.age.padStart(wa)}  `;
    const turns = c.turns > 1 ? ` (${c.turns} turns)` : "";
    const taken = c.id.length + status.length + rest.length + turns.length + 4;
    const title = truncate(oneLine(c.title), Math.max(10, ctx.width - taken));
    return `${c.id}  ${colorStatus(c.status, status, ctx.style)}  ${rest}${title}${ctx.style.dim(turns)}`;
  });
}

function colorStatus(status: string, padded: string, style: Style): string {
  if (status === "completed") return style.green(padded);
  if (status === "failed") return style.red(padded);
  if (status === "cancelled" || status === "queued") return style.dim(padded);
  return padded;
}

export function renderTaskDetail(
  task: TaskDetailDto,
  ctx: RenderContext = defaultContext,
  now: Date = new Date(),
): string[] {
  const { style } = ctx;
  const lines = [
    `${style.bold(task.title)}`,
    `id:       ${task.id}`,
    `status:   ${task.status}`,
    `target:   ${taskTarget(task)}${task.repoSlug ? ` [${task.repoSlug}]` : ""}`,
    `created:  ${formatAge(task.createdAt, now)} ago`,
  ];
  if (task.turns > 1) lines.push(`turns:    ${task.turns}`);
  if (task.result) lines.push(...renderResult(task.result, style));
  if (task.error) lines.push(`${style.red("error:")}    ${task.error}`);
  return lines;
}

function renderResult(result: NonNullable<TaskDto["result"]>, style: Style): string[] {
  switch (result.kind) {
    case "pull_request":
      return [
        `${style.green("PR:")}       ${result.url}${result.draft ? " (draft)" : ""} [${result.branch}]`,
      ];
    case "branch":
      return [
        `${style.green("branch:")}   ${result.branch}${result.commit ? ` @ ${result.commit.slice(0, 12)}` : ""}`,
        ...(result.url ? [`          open a merge request: ${result.url}`] : []),
      ];
    case "patch":
      return [`result:   patch only (${result.reason})`];
    case "no_changes":
      return [`result:   no changes (${result.reason})`];
  }
}

export function renderCatalog(
  catalog: CatalogResponse,
  ctx: RenderContext = defaultContext,
): string[] {
  if (catalog.tlas.length === 0) return ["No repositories available to you."];
  const lines: string[] = [];
  for (const tla of catalog.tlas) {
    if (lines.length > 0) lines.push("");
    lines.push(
      `${ctx.style.bold(tla.key)}  ${tla.name}${tla.description ? ctx.style.dim(` - ${oneLine(tla.description)}`) : ""}`,
    );
    for (const repo of tla.repos) {
      const aliases = repo.aliases.length > 0 ? ` (aka ${repo.aliases.join(", ")})` : "";
      const description = repo.description ? ` - ${truncate(oneLine(repo.description), 70)}` : "";
      lines.push(`  ${repo.name}${ctx.style.dim(`${aliases}${description}`)}`);
    }
    if (tla.repos.length === 0) lines.push(ctx.style.dim("  (no repos)"));
  }
  return lines;
}

/** Closing lines for a task that has stopped for good. */
export function renderOutcome(task: TaskDetailDto, ctx: RenderContext = defaultContext): string[] {
  const { style } = ctx;
  const head =
    task.status === "completed"
      ? style.green("Task completed.")
      : task.status === "failed"
        ? style.red("Task failed.")
        : `Task ${task.status}.`;
  const lines = [head];
  if (task.result) lines.push(...renderResult(task.result, style));
  if (task.error) lines.push(`${style.red("error:")}    ${task.error}`);
  return lines;
}
