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
import type { ContentBlock, ModelProvider, ModelRequest, ModelResponse } from "../ports/model";
import type { ExecOptions, ExecResult, Sandbox, SandboxProvider } from "../ports/sandbox";
import type {
  CloneAccess,
  OpenPullRequestInput,
  PublishBranchInput,
  PullRequest,
  RepoInfo,
  ReviewerRequestResult,
  ScmProvider,
  ScmRegistry,
} from "../ports/scm";
import type { Checkpoint, NewInputRequest, PipelineStore, TaskPatch } from "../ports/store";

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
      const child = spawn("bash", ["-c", command], {
        cwd: options.cwd ? path.resolve(this.workdir, options.cwd) : this.workdir,
        env: { ...process.env, ...options.env },
      });
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      const timer = options.timeoutMs
        ? setTimeout(() => {
            timedOut = true;
            child.kill("SIGKILL");
          }, options.timeoutMs)
        : null;
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
      child.on("error", reject);
      child.on("close", (code) => {
        if (timer) clearTimeout(timer);
        resolve({ exitCode: timedOut ? 124 : (code ?? 1), stdout, stderr, timedOut });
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
}

// ---------------------------------------------------------------------------
// Git fixture + SCM
// ---------------------------------------------------------------------------

export interface GitFixture {
  /** Path of a local repository usable as a clone URL. */
  path: string;
  head: string;
  branch: string;
  cleanup(): Promise<void>;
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

/** An SCM double backed by local repositories: slug -> fixture. */
export class FakeScm implements ScmProvider, ScmRegistry {
  readonly id = "fake";
  canWrite = true;
  botLogin = "factory-bot";
  readonly published: { slug: string; input: PublishBranchInput }[] = [];
  readonly pullRequests: { slug: string; input: OpenPullRequestInput; number: number }[] = [];
  readonly reviewRequests: { slug: string; prNumber: number; logins: string[] }[] = [];

  constructor(private readonly repos: Record<string, GitFixture>) {}

  get(): ScmProvider {
    return this;
  }

  private fixture(slug: string): GitFixture {
    const fixture = this.repos[slug];
    if (!fixture) throw new Error(`Unknown repository ${slug}`);
    return fixture;
  }

  async getRepo(slug: string): Promise<RepoInfo> {
    return { defaultBranch: this.fixture(slug).branch, isPrivate: true, description: "" };
  }

  async getBranchHead(slug: string): Promise<string> {
    return this.fixture(slug).head;
  }

  async getCloneAccess(slug: string): Promise<CloneAccess> {
    return { url: this.fixture(slug).path, headers: {} };
  }

  async publishBranch(slug: string, input: PublishBranchInput): Promise<{ commitSha: string }> {
    this.published.push({ slug, input });
    return { commitSha: "c".repeat(40) };
  }

  async openPullRequest(slug: string, input: OpenPullRequestInput): Promise<PullRequest> {
    const number = this.pullRequests.length + 1;
    this.pullRequests.push({ slug, input, number });
    return {
      number,
      url: `https://scm.example.test/${slug}/pull/${number}`,
      authorLogin: this.botLogin,
    };
  }

  async requestReviewers(
    slug: string,
    prNumber: number,
    logins: string[],
  ): Promise<ReviewerRequestResult> {
    this.reviewRequests.push({ slug, prNumber, logins });
    const requested = logins.filter((login) => login !== this.botLogin);
    return {
      requested,
      skipped: logins
        .filter((login) => login === this.botLogin)
        .map((login) => ({ login, reason: "is the pull request author" })),
    };
  }
}

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

/** One assistant turn: text and/or tool calls (ids are assigned for you). */
export type ScriptedTurn = ({ text: string } | { tool: string; input: unknown })[];

export type AgentKind = "author" | "reviewer" | "resolver" | "other";

/**
 * A model double. For each new conversation it asks `script` for the turns to
 * play, given which agent is speaking and how many runs that agent has had.
 */
export class ScriptedModel implements ModelProvider {
  readonly id = "scripted";
  readonly requests: ModelRequest[] = [];
  private readonly runs = new Map<AgentKind, number>();
  private pending: ScriptedTurn[] = [];
  private callId = 0;

  constructor(
    private readonly script: (
      agent: AgentKind,
      run: number,
      request: ModelRequest,
    ) => ScriptedTurn[],
  ) {}

  runsOf(agent: AgentKind): number {
    return this.runs.get(agent) ?? 0;
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    // Snapshot: the loop keeps appending to the same messages array.
    this.requests.push({ ...request, messages: [...request.messages] });
    if (request.messages.length === 1) {
      const agent = classify(request);
      const run = (this.runs.get(agent) ?? 0) + 1;
      this.runs.set(agent, run);
      this.pending = [...this.script(agent, run, request)];
    }
    const turn = this.pending.shift() ?? [{ text: "(script exhausted)" }];
    const content: ContentBlock[] = turn.map((part) =>
      "text" in part
        ? { type: "text", text: part.text }
        : { type: "tool_call", id: `call_${++this.callId}`, name: part.tool, input: part.input },
    );
    return {
      content,
      stopReason: content.some((block) => block.type === "tool_call") ? "tool_calls" : "end",
      usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 0 },
      model: request.model,
    };
  }
}

function classify(request: ModelRequest): AgentKind {
  if (request.tools.some((tool) => tool.name === "submit_work")) return "author";
  if (request.tools.some((tool) => tool.name === "submit_review")) return "reviewer";
  if (request.tools.some((tool) => tool.name === "rank_repositories")) return "resolver";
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
    const user: User = { id: randomUUID(), email, displayName: email, isAdmin: false, scmLogins };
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
