/**
 * Test doubles for the ports. Nothing here is used in production.
 *
 * LocalSandboxProvider runs commands directly on the host in a temp directory, so
 * pipeline tests exercise real git without a container runtime. It provides no
 * isolation whatsoever.
 */

import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  LanguageModelV4CallOptions,
  LanguageModelV4Message,
  LanguageModelV4StreamPart,
} from "@ai-sdk/provider";
import { MockLanguageModelV4, convertArrayToReadableStream } from "ai/test";
import { isInboxMessage, STEP_DISCARDED, SUBMIT_REMINDER } from "../agent/loop";
import type {
  InputAnswer,
  InputKind,
  InputRequest,
  Repo,
  Task,
  TaskEvent,
  TaskEventType,
  TaskOptions,
  Tla,
  User,
} from "../domain";
import type { LanguageModel, ModelRegistry } from "../ports/model";
import type { ExecOptions, ExecResult, Sandbox, SandboxProvider } from "../ports/sandbox";
import type {
  Checkpoint,
  TranscriptKey,
  NewInputRequest,
  PipelineStore,
  TaskPatch,
  UserMessage,
} from "../ports/store";

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// Sandbox
// ---------------------------------------------------------------------------

class LocalSandbox implements Sandbox {
  readonly id = randomUUID();
  destroyed = false;
  constructor(readonly workdir: string) {}

  exec(command: string, options: ExecOptions = {}): Promise<ExecResult> {
    return new Promise((resolve, reject) => {
      if (options.signal?.aborted) {
        resolve({ exitCode: 130, stdout: "", stderr: "", timedOut: false });
        return;
      }
      // Its own process group, so that stopping it stops what it started too.
      const child = spawn("bash", ["-c", command], {
        cwd: options.cwd ? path.resolve(this.workdir, options.cwd) : this.workdir,
        env: { ...process.env, ...options.env },
        detached: true,
      });
      const kill = () => {
        try {
          if (child.pid) process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      };
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      let aborted = false;
      const timer = options.timeoutMs
        ? setTimeout(() => {
            timedOut = true;
            kill();
          }, options.timeoutMs)
        : null;
      const onAbort = () => {
        aborted = true;
        kill();
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      child.on("error", reject);
      child.on("close", (code) => {
        if (timer) clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        resolve({
          exitCode: timedOut ? 124 : aborted ? 130 : (code ?? 1),
          stdout,
          stderr,
          timedOut,
        });
      });
      if (options.stdin !== undefined) child.stdin.write(options.stdin);
      child.stdin.end();
    });
  }

  async readFile(file: string): Promise<Uint8Array> {
    return new Uint8Array(await readFile(path.resolve(this.workdir, file)));
  }

  async writeFile(file: string, data: string | Uint8Array): Promise<void> {
    const target = path.resolve(this.workdir, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, data);
  }

  async destroy(): Promise<void> {
    this.destroyed = true;
    await rm(this.workdir, { recursive: true, force: true });
  }
}

export class LocalSandboxProvider implements SandboxProvider {
  readonly id = "local";
  readonly created: LocalSandbox[] = [];

  async create(): Promise<Sandbox> {
    const sandbox = new LocalSandbox(await mkdtemp(path.join(tmpdir(), "af-sbx-")));
    this.created.push(sandbox);
    return sandbox;
  }

  async cleanup(): Promise<number> {
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Git fixture + SCM
// ---------------------------------------------------------------------------

export interface GitFixture {
  /** Path of a local repository usable as a clone URL. */
  path: string;
  /** The first commit. */
  head: string;
  branch: string;
  cleanup(): Promise<void>;
}

/** Run git in `dir`, optionally with stdin and extra environment. Rejects on failure. */
function gitIn(
  dir: string,
  args: string[],
  options: { stdin?: Uint8Array | string; env?: Record<string, string> } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd: dir, env: { ...process.env, ...options.env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(`git ${args.join(" ")} failed (${code}): ${stderr.trim()}`));
    });
    if (options.stdin !== undefined) child.stdin.write(options.stdin);
    child.stdin.end();
  });
}

/** Commit to the fixture's checked-out branch, as a colleague pushing would. */
export async function commitToFixture(
  fixture: GitFixture,
  files: Record<string, string>,
  message = "upstream change",
): Promise<string> {
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(fixture.path, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  await gitIn(fixture.path, ["add", "-A"]);
  await gitIn(fixture.path, ["commit", "--quiet", "-m", message]);
  return gitIn(fixture.path, ["rev-parse", "HEAD"]);
}

/** The content of a file on a branch of the fixture, or null when it is not there. */
export async function readFromFixture(
  fixture: GitFixture,
  branch: string,
  file: string,
): Promise<string | null> {
  try {
    return await gitIn(fixture.path, ["show", `refs/heads/${branch}:${file}`]);
  } catch {
    return null;
  }
}

export async function createGitFixture(files: Record<string, string>): Promise<GitFixture> {
  const dir = await mkdtemp(path.join(tmpdir(), "af-repo-"));
  const git = (...args: string[]) => execFileAsync("git", args, { cwd: dir });
  await git("init", "--quiet", "--initial-branch=main");
  await git("config", "user.name", "fixture");
  await git("config", "user.email", "fixture@example.test");
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(dir, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  await git("add", "-A");
  await git("commit", "--quiet", "-m", "initial");
  const { stdout } = await git("rev-parse", "HEAD");
  return {
    path: dir,
    head: stdout.trim(),
    branch: "main",
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

/**
 * One assistant turn: text and/or tool calls (ids are assigned for you). `stop` ends
 * it as Gemini does at the output limit, or after a tool call it could not write.
 */
export type ScriptedTurn = (
  | { text: string }
  | { tool: string; input: unknown }
  | { stop: "MAX_TOKENS" | "MALFORMED_FUNCTION_CALL" }
)[];

export type AgentKind = "author" | "reviewer" | "other";

/** One request as the model received it, after the AI SDK's own conversion. */
export interface ScriptedRequest {
  model: string;
  system: string;
  /** The conversation without the system prompt, in the provider-level format. */
  messages: Exclude<LanguageModelV4Message, { role: "system" }>[];
  tools: { name: string }[];
  /** The input schema each tool was declared with, by name. */
  toolSchemas: Record<string, unknown>;
  reasoning?: LanguageModelV4CallOptions["reasoning"];
  maxOutputTokens?: number;
}

/**
 * A model double, served through the AI SDK like a real provider, so tests run the
 * real tool loop. For each new run it asks `script` for the turns to play, given
 * which agent is speaking and how many runs that agent has had. A run starts with
 * a prompt from the pipeline, which may continue an earlier conversation.
 */
export class ScriptedModel implements ModelRegistry {
  readonly requests: ScriptedRequest[] = [];
  private readonly runs = new Map<AgentKind, number>();
  private readonly starts: { agent: AgentKind; request: ScriptedRequest }[] = [];
  private pending: ScriptedTurn[] = [];
  private callId = 0;

  constructor(
    private readonly script: (
      agent: AgentKind,
      run: number,
      request: ScriptedRequest,
    ) => ScriptedTurn[],
  ) {}

  languageModel(name: string): LanguageModel {
    return new MockLanguageModelV4({
      provider: "scripted",
      modelId: name,
      doStream: async (options) => ({ stream: this.play(name, options) }),
    });
  }

  runsOf(agent: AgentKind): number {
    return this.runs.get(agent) ?? 0;
  }

  /** The first request of each of an agent's runs, in order. */
  startsOf(agent: AgentKind): ScriptedRequest[] {
    return this.starts.filter((start) => start.agent === agent).map((start) => start.request);
  }

  /** The prompt that started each of an agent's runs, in order. */
  promptsOf(agent: AgentKind): string[] {
    return this.startsOf(agent).map(promptOf);
  }

  private play(
    model: string,
    options: LanguageModelV4CallOptions,
  ): ReadableStream<LanguageModelV4StreamPart> {
    const request: ScriptedRequest = {
      model,
      ...(options.reasoning && { reasoning: options.reasoning }),
      ...(options.maxOutputTokens && { maxOutputTokens: options.maxOutputTokens }),
      system: options.prompt
        .flatMap((message) => (message.role === "system" ? [message.content] : []))
        .join("\n"),
      messages: options.prompt.filter((message) => message.role !== "system"),
      tools: (options.tools ?? []).flatMap((tool) =>
        tool.type === "function" ? [{ name: tool.name }] : [],
      ),
      toolSchemas: Object.fromEntries(
        (options.tools ?? []).flatMap((tool) =>
          tool.type === "function" ? [[tool.name, tool.inputSchema]] : [],
        ),
      ),
    };
    this.requests.push(request);
    if (startsRun(request)) {
      const agent = classify(request);
      const run = (this.runs.get(agent) ?? 0) + 1;
      this.runs.set(agent, run);
      this.starts.push({ agent, request });
      // A check without tools can come in the middle of a run, which goes on after it.
      const rest = request.tools.length ? [] : this.pending;
      this.pending = [...this.script(agent, run, request), ...rest];
    }
    const turn = this.pending.shift() ?? [{ text: "(script exhausted)" }];
    const parts: LanguageModelV4StreamPart[] = [
      { type: "stream-start", warnings: [] },
      { type: "response-metadata", modelId: model },
    ];
    for (const part of turn) {
      const id = `call_${++this.callId}`;
      if ("text" in part) {
        parts.push(
          { type: "text-start", id },
          { type: "text-delta", id, delta: part.text },
          { type: "text-end", id },
        );
      } else if ("tool" in part) {
        parts.push({
          type: "tool-call",
          toolCallId: id,
          toolName: part.tool,
          input: JSON.stringify(part.input),
        });
      }
    }
    const calls = turn.some((part) => "tool" in part);
    const stopped = turn.find((part) => "stop" in part)?.stop;
    parts.push({
      type: "finish",
      finishReason: stopped
        ? { unified: stopped === "MAX_TOKENS" ? "length" : "error", raw: stopped }
        : { unified: calls ? "tool-calls" : "stop", raw: undefined },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 5, text: 5, reasoning: undefined },
      },
    });
    return convertArrayToReadableStream(parts);
  }
}

function textOf(message: ScriptedRequest["messages"][number]): string[] {
  if (message.role !== "user") return [];
  return message.content.flatMap((part) =>
    part.type === "text" &&
    !part.text.startsWith(SUBMIT_REMINDER) &&
    !part.text.startsWith(STEP_DISCARDED) &&
    !isInboxMessage(part.text)
      ? [part.text]
      : [],
  );
}

/**
 * True when the last message is a prompt: not tool results, one of the loop's
 * reminders, or a message from the inbox.
 */
function startsRun(request: ScriptedRequest): boolean {
  const last = request.messages.at(-1);
  return last !== undefined && textOf(last).length > 0;
}

/** The prompt that started the run a request belongs to. */
export function promptOf(request: ScriptedRequest): string {
  for (const message of [...request.messages].reverse()) {
    const text = textOf(message);
    if (text.length > 0) return text.join("\n");
  }
  return "";
}

function classify(request: ScriptedRequest): AgentKind {
  if (request.tools.some((tool) => tool.name === "submit_work")) return "author";
  if (request.tools.some((tool) => tool.name === "submit_review")) return "reviewer";
  return "other";
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export class InMemoryStore implements PipelineStore {
  readonly tasks = new Map<string, Task>();
  readonly events: TaskEvent[] = [];
  readonly inputs: InputRequest[] = [];
  readonly checkpoints = new Map<string, Checkpoint>();
  readonly transcripts = new Map<string, unknown>();
  readonly repos: Repo[] = [];
  readonly tlas: Tla[] = [];
  readonly users: User[] = [];

  addTla(key: string, name: string, settings: Partial<Tla["settings"]> = {}): Tla {
    const tla: Tla = {
      id: randomUUID(),
      key,
      name,
      description: "",
      settings: { scmProvider: "fake", submission: "members", ...settings },
    };
    this.tlas.push(tla);
    return tla;
  }

  addRepo(tla: Tla, name: string, slug: string, extra: Partial<Repo> = {}): Repo {
    const repo: Repo = {
      id: randomUUID(),
      tlaId: tla.id,
      tlaKey: tla.key,
      name,
      slug,
      scmProvider: "fake",
      description: "",
      aliases: [],
      readOnly: false,
      ...extra,
    };
    this.repos.push(repo);
    return repo;
  }

  addUser(email: string, scmLogins: Record<string, string> = {}): User {
    const user: User = {
      id: randomUUID(),
      email,
      displayName: email,
      isAdmin: false,
      scmLogins,
    };
    this.users.push(user);
    return user;
  }

  addTask(requester: User, prompt: string, options: TaskOptions = {}): Task {
    const now = new Date();
    const task: Task = {
      id: randomUUID(),
      requesterId: requester.id,
      tlaId: null,
      repoId: null,
      prompt,
      title: prompt.slice(0, 60),
      status: "running",
      phase: "resolve",
      options,
      state: null,
      result: null,
      error: null,
      cancelRequested: false,
      attempts: 0,
      createdAt: now,
      updatedAt: now,
      startedAt: now,
      finishedAt: null,
    };
    this.tasks.set(task.id, task);
    return task;
  }

  /** What the API does when the user replies. */
  answer(taskId: string, answer: InputAnswer): void {
    const request = this.inputs.find((r) => r.taskId === taskId && r.status === "pending");
    if (!request) throw new Error("No pending input request.");
    request.status = "answered";
    request.answer = answer;
    request.answeredAt = new Date();
    const task = this.mustGet(taskId);
    this.tasks.set(taskId, { ...task, status: "running" });
  }

  /**
   * What the API does when the user sends a message: a follow-up to a stopped
   * task, or guidance for a task that is still working.
   */
  async postMessage(taskId: string, text: string): Promise<void> {
    const task = this.mustGet(taskId);
    if (task.status === "awaiting_input" || task.cancelRequested) {
      throw new Error(`Task is ${task.status}; it cannot take a message now.`);
    }
    if (task.status === "queued" || task.status === "running") {
      await this.appendEvent(taskId, "user.message", { text, steer: true });
      return;
    }
    await this.appendEvent(taskId, "user.message", { text });
    this.requeue(taskId);
  }

  /** Calls made to requeueForMessages that requeued the task. */
  requeuedForMessages = 0;

  async requeueForMessages(taskId: string, afterSeq: number): Promise<boolean> {
    const task = this.mustGet(taskId);
    if (task.status !== "completed" && task.status !== "failed") return false;
    if ((await this.listMessages(taskId, afterSeq)).length === 0) return false;
    this.requeue(taskId);
    this.requeuedForMessages += 1;
    return true;
  }

  /** Back in the queue; tests run the next pass straight away, so it shows as running. */
  private requeue(taskId: string): void {
    const task = this.mustGet(taskId);
    this.tasks.set(taskId, { ...task, status: "running", error: null, cancelRequested: false });
  }

  pendingInput(taskId: string): InputRequest | undefined {
    return this.inputs.find((r) => r.taskId === taskId && r.status === "pending");
  }

  eventsOf(taskId: string, type?: TaskEventType): TaskEvent[] {
    return this.events.filter((e) => e.taskId === taskId && (!type || e.type === type));
  }

  private mustGet(taskId: string): Task {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`No task ${taskId}`);
    return task;
  }

  async getTask(taskId: string): Promise<Task | null> {
    return this.tasks.get(taskId) ?? null;
  }

  async updateTask(taskId: string, patch: TaskPatch): Promise<Task> {
    const current = this.mustGet(taskId);
    const defined = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    // Round-trip state through JSON, as a real database would.
    if ("state" in defined) defined.state = JSON.parse(JSON.stringify(defined.state)) as unknown;
    const next: Task = { ...current, ...defined, updatedAt: new Date() };
    this.tasks.set(taskId, next);
    return next;
  }

  async appendEvent(
    taskId: string,
    type: TaskEventType,
    payload: Record<string, unknown>,
  ): Promise<TaskEvent> {
    const event: TaskEvent = {
      seq: this.events.length + 1,
      taskId,
      type,
      payload,
      createdAt: new Date(),
    };
    this.events.push(event);
    return event;
  }

  async saveCheckpoint(taskId: string, checkpoint: Checkpoint): Promise<void> {
    this.checkpoints.set(taskId, checkpoint);
  }

  async loadCheckpoint(taskId: string): Promise<Checkpoint | null> {
    return this.checkpoints.get(taskId) ?? null;
  }

  async listMessages(taskId: string, afterSeq: number): Promise<UserMessage[]> {
    return this.eventsOf(taskId, "user.message")
      .filter((event) => event.seq > afterSeq)
      .map((event) => ({
        seq: event.seq,
        text: String(event.payload.text),
        steer: event.payload.steer === true,
        createdAt: event.createdAt,
      }));
  }

  async saveTranscript(taskId: string, role: TranscriptKey, messages: unknown): Promise<void> {
    // Round-trip through JSON, as a real database would.
    this.transcripts.set(`${taskId}:${role}`, JSON.parse(JSON.stringify(messages)));
  }

  async loadTranscript(taskId: string, role: TranscriptKey): Promise<unknown> {
    return this.transcripts.get(`${taskId}:${role}`) ?? null;
  }

  async requestInput(taskId: string, request: NewInputRequest): Promise<InputRequest> {
    const created: InputRequest = {
      id: randomUUID(),
      taskId,
      ...request,
      status: "pending",
      answer: null,
      createdAt: new Date(),
      answeredAt: null,
    };
    this.inputs.push(created);
    this.tasks.set(taskId, { ...this.mustGet(taskId), status: "awaiting_input" });
    await this.appendEvent(taskId, "input.requested", {
      inputId: created.id,
      kind: created.kind,
      question: created.question,
      options: created.options,
    });
    return created;
  }

  async latestAnswer(
    taskId: string,
    kind: InputKind,
  ): Promise<(InputRequest & { answer: InputAnswer }) | null> {
    const answered = this.inputs.filter(
      (r) => r.taskId === taskId && r.kind === kind && r.status === "answered" && r.answer,
    );
    const last = answered[answered.length - 1];
    return last?.answer ? { ...last, answer: last.answer } : null;
  }

  async getRepo(repoId: string): Promise<Repo | null> {
    return this.repos.find((repo) => repo.id === repoId) ?? null;
  }

  async getTla(tlaId: string): Promise<Tla | null> {
    return this.tlas.find((tla) => tla.id === tlaId) ?? null;
  }

  async getUser(userId: string): Promise<User | null> {
    return this.users.find((user) => user.id === userId) ?? null;
  }

  async listReposForUser(): Promise<Repo[]> {
    return [...this.repos];
  }
}
