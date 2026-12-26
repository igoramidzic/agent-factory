/**
 * Pure rendering: API objects in, lines of text out. No I/O, so it is unit-testable and
 * shared by every command. Event payloads are not specified by the API contract, so
 * every field is read defensively and unknown shapes degrade to a compact summary.
 */
import type { CatalogResponse, EventDto, InputRequestDto, TaskDetailDto, TaskDto } from "@af/core";
import { SEVERITIES } from "@af/core";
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
  const head = `      -> ${status}${ms !== undefined ? ` in ${formatDuration(ms)}` : ""}`;
  const lines = [failed ? style.red(head) : style.dim(head)];
  const output = str(p, "outputTail");
  if (ctx.verbose && output) {
    const tail = output.trimEnd().split("\n").slice(-VERBOSE_OUTPUT_LINES);
    for (const line of tail) lines.push(style.dim(`         ${truncate(line, ctx.width - 21)}`));
  }
  return lines;
}

const VERBOSE_OUTPUT_LINES = 12;

/** A live sample of the sandbox: red when memory is nearly gone or the kernel killed something. */
function sandboxStatsLine(p: Payload, ctx: RenderContext): string {
  const { style } = ctx;
  const used = num(p, "memUsedMb");
  const total = num(p, "memTotalMb");
  const cpu = num(p, "cpuPercent");
  const cpus = num(p, "cpus");
  const oom = num(p, "oomKills") ?? 0;
  const running = num(p, "runningMs");
  if (used === undefined || total === undefined) {
    return style.dim(truncate(str(p, "message") ?? compactJson(p), ctx.width - 12));
  }
  const gb = (mb: number) => (mb / 1024).toFixed(1);
  const top = Array.isArray(p["top"]) && isRecord(p["top"][0]) ? p["top"][0] : undefined;
  const topCommand = top ? str(top, "command") : undefined;
  const topRss = top ? num(top, "rssMb") : undefined;
  const parts = [
    running !== undefined ? formatDuration(running) : undefined,
    `cpu ${cpu === undefined ? "?" : `${cpu}%`}${cpus !== undefined ? ` of ${cpus}` : ""}`,
    `mem ${gb(used)}/${gb(total)} GB`,
    oom > 0 ? `OOM kills ${oom}` : undefined,
    topCommand && topRss !== undefined ? `${gb(topRss)} GB ${oneLine(topCommand)}` : undefined,
  ].filter(Boolean);
  const line = truncate(`      sandbox: ${parts.join(" | ")}`, ctx.width - 12);
  return oom > 0 || used / total >= 0.9 ? style.red(line) : style.dim(line);
}

const SEVERITY_RANK = new Map<string, number>(SEVERITIES.map((s, i) => [s, i]));

export function renderEvent(event: EventDto, ctx: RenderContext = defaultContext): string[] {
  const lines = eventLines(event, ctx);
  if (lines.length === 0) return [];
  const prefix = ctx.time ? `${ctx.style.dim(clock(event.createdAt))} ` : "";
  const pad = " ".repeat(ctx.time ? 9 : 0);
  return lines.map((line, index) => (index === 0 ? prefix : pad) + line);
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
      if (p["kind"] === "sandbox.stats") return [sandboxStatsLine(p, ctx)];
      // Snapshots for live indicators are not transcript entries.
      if (p["kind"] === "changes" || p["kind"] === "agent.context") return [];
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
      return [style.dim(truncate(`   ${tool}${arg ? ` ${oneLine(arg)}` : ""}`, ctx.width - 12))];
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
      if (summary) {
        return [
          style.green("Completed"),
          ...summary
            .trim()
            .split("\n")
            .map((line) => `${style.cyan("|")} ${line}`.trimEnd()),
        ];
      }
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
    case "publication": {
      const line = style.dim(`publication ${truncate(compactJson(p), room)}`);
      // What the agent proposes now that it is pushed is said nowhere else.
      const proposal = p["proposal"];
      const text = isRecord(proposal) ? str(proposal, "text") : undefined;
      return [line, ...(text ? text.split("\n") : [])];
    }
    default: {
      // Exhaustive today; a newer server may send types this client does not know.
      const type: string = event.type;
      return [style.dim(`${type} ${truncate(compactJson(p), room)}`)];
    }
  }
}

/** What each pipeline step is called in the terminal; others show as the pipeline names them. */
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
    status: task.status === "awaiting_input" ? "INPUT" : task.status,
    phase: task.phase,
    target: taskTarget(task),
    age: formatAge(task.createdAt, now),
    title: task.title,
    turns: task.turns,
    waiting: task.status === "awaiting_input",
  }));
  const w = (key: "status" | "phase" | "target" | "age") =>
    Math.max(...cols.map((c) => c[key].length));
  const [ws, wp, wt, wa] = [w("status"), w("phase"), w("target"), w("age")];
  return cols.map((c) => {
    const status = c.status.padEnd(ws);
    const coloredStatus = c.waiting
      ? ctx.style.yellow(status)
      : colorStatus(c.status, status, ctx.style);
    const fixed = `${c.id}  ${status}  ${c.phase.padEnd(wp)}  ${c.target.padEnd(wt)}  ${c.age.padStart(wa)}  `;
    const turns = c.turns > 1 ? ` (${c.turns} turns)` : "";
    const title = truncate(oneLine(c.title), Math.max(10, ctx.width - fixed.length - turns.length));
    return `${c.id}  ${coloredStatus}  ${c.phase.padEnd(wp)}  ${c.target.padEnd(wt)}  ${c.age.padStart(wa)}  ${title}${ctx.style.dim(turns)}`;
  });
}

function colorStatus(status: string, padded: string, style: Style): string {
  if (status === "completed") return style.green(padded);
  if (status === "failed") return style.red(padded);
  if (status === "cancelled" || status === "queued") return style.dim(padded);
  return padded;
}

export interface TaskDetailOptions {
  now?: Date;
  /** Appended under a pending question. */
  replyHint?: (input: InputRequestDto, taskId: string) => string;
}

export function renderTaskDetail(
  task: TaskDetailDto,
  ctx: RenderContext = defaultContext,
  options: TaskDetailOptions = {},
): string[] {
  const now = options.now ?? new Date();
  const { style } = ctx;
  const lines = [
    `${style.bold(task.title)}`,
    `id:       ${task.id}`,
    `status:   ${task.status} (${task.phase})`,
    `target:   ${taskTarget(task)}${task.repoSlug ? ` [${task.repoSlug}]` : ""}`,
    `created:  ${formatAge(task.createdAt, now)} ago`,
    `rounds:   ${task.reviewRounds} review round(s)`,
  ];
  if (task.turns > 1) lines.push(`turns:    ${task.turns}`);
  if (task.result) lines.push(...renderResult(task.result, style));
  if (task.error) lines.push(`${style.red("error:")}    ${task.error}`);
  if (task.pendingInput) {
    lines.push(
      "",
      ...renderQuestion(task.pendingInput, ctx, options.replyHint?.(task.pendingInput, task.id)),
    );
  }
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

// ---------------------------------------------------------------------------
// Questions
// ---------------------------------------------------------------------------

export function renderQuestion(
  input: InputRequestDto,
  ctx: RenderContext = defaultContext,
  /** Client-specific instructions for answering, e.g. the exact `af reply` command. */
  hint?: string,
): string[] {
  const { style } = ctx;
  const lines = [style.yellow("Waiting for your answer:"), "", ...input.question.split("\n")];
  if (input.options.length > 0) {
    lines.push("");
    input.options.forEach((option, index) => {
      const description = option.description ? style.dim(` - ${option.description}`) : "";
      lines.push(`  ${index + 1}) ${option.label} ${style.dim(`[${option.id}]`)}${description}`);
    });
  }
  if (hint) lines.push("", style.dim(hint));
  return lines;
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
