/**
 * The task pipeline: a resumable state machine in the style of Stripe's
 * "blueprints". Deterministic steps (clone, checks, checkpoint, publish) are code;
 * only implementing and reviewing are agent steps.
 *
 *   resolve ──▶ implement ──▶ review ──▶ publish ──▶ done
 *      │            ▲            │                      │
 *      ▼            └── revise ──┤                      │ the requester sends
 *   ask user                     ▼                      ▼ a follow-up message
 *                            ask user (escalation)   next turn: implement again,
 *                                                    on the same branch
 *
 * A task is a conversation. Each message from the requester after the first is a
 * new turn: the author picks up its earlier conversation, the workspace starts
 * from the branch already published (with the base merged in if it has moved),
 * and the result is a new commit on that branch and pull request.
 *
 * The two agent steps run on one of two engines. With `deps.cli` set, each is an
 * agent CLI started inside the sandbox (see ../agent/cli.ts); otherwise it is the
 * model loop in this process, with the sandbox as its tools (../agent/loop.ts).
 *
 * Where the source-control adapter has no pull requests, publishing means pushing
 * the branch: follow-ups add commits to it, and a person opens the merge request.
 *
 * A message sent while the task is still working steers the turn in progress
 * instead. During the author's pass it reaches the author at its next step. At
 * any other time the author reads it in its next pass; if the change was on its
 * way to review or publication, that pass is added for it.
 *
 * Every step ends by persisting the task's phase and state, and the workspace is
 * checkpointed as base commit + patch. So a run can stop at any point (waiting for
 * a person, a worker crash) and any worker can resume it in a fresh sandbox.
 */

import { createHash } from "node:crypto";
import { modelMessageSchema, type ModelMessage } from "ai";
import {
  runAgent,
  AgentError,
  AgentInbox,
  errorMessage,
  type AgentEvent,
  type AgentTiming,
  type ModelUsage,
} from "../agent/loop";
import { authorTools, reviewerTools, truncateMiddle } from "../agent/tools";
import { CliInbox, runCliAgent, type CliAgentConfig } from "../agent/cli";
import {
  applyRepoConfirmation,
  buildRepoConfirmation,
  label,
  resolveRepo,
  type RepoConfirmationDetails,
} from "../catalog/resolver";
import type {
  AgentRole,
  InputAnswer,
  InputKind,
  InputOption,
  Repo,
  Task,
  TaskEventType,
  TaskResult,
  Tla,
  User,
} from "../domain";
import type { Effort, ModelRegistry } from "../ports/model";
import { TASK_LABEL, type Sandbox, type SandboxProvider } from "../ports/sandbox";
import type { CloneAccess, PullRequestInfo, ScmProvider, ScmRegistry } from "../ports/scm";
import type { PipelineStore, UserMessage } from "../ports/store";
import {
  authorSystem,
  reviewerSystem,
  buildAuthorPrompt,
  buildResumePrompt,
  buildReviewerPrompt,
  type BranchContext,
  type Conversation,
} from "../review/prompts";
import {
  applyAuthorResponses,
  applyReview,
  assess,
  buildEscalation,
  isBlocking,
  openFindings,
  resolveEscalation,
  syncVerifierFindings,
  type AuthorSubmission,
  type EscalationDetails,
  type Finding,
  type ReviewSubmission,
} from "../review/protocol";
import {
  authorSubmissionFromText,
  normalizeAuthorSubmission,
  normalizeReviewSubmission,
  submitReview,
  submitWork,
} from "../review/tools";
import { z } from "zod";
import {
  assessApproval,
  isOwnNote,
  NOTE_MARKER,
  renderFindingNote,
  renderPullRequestBody,
  renderQuestionNote,
  renderRequestNote,
  renderThreadReply,
  renderTurnComment,
} from "./pr-body";
import {
  branchName,
  commitMessage,
  conventionalHeader,
  findTicket,
  parseTitle,
  taskTitle,
} from "./conventional";
import { emptyTiming, parseState, type InboxThread, type PipelineState } from "./state";
import { isBranchName, requestedBaseBranch } from "./base-branch";
import { ensureGit, resolveEnvironment } from "./environment";
import { planVerification, runChecks, runSetup } from "./verify";
import { describeStats, monitorSandbox } from "./monitor";
import {
  applyPatch,
  captureDiff,
  cloneRepository,
  refreshWorkspace,
  type WarmWorkspace,
  WorkspaceError,
  conflictMarkerCheck,
  diffAgainst,
  diffStat,
  listChanges,
  mergeIntoWorkspace,
  restoreWorkspace,
} from "./workspace";

export interface PipelineConfig {
  authorModel: string;
  reviewerModel: string;
  effort: Effort;
  maxReviewRounds: number;
  /** Author passes spent fixing failing checks before the reviewer sees the change. */
  maxCheckFixAttempts: number;
  authorMaxTurns: number;
  reviewerMaxTurns: number;
  verifyTimeoutMs: number;
  /**
   * How failures that were already there are told from new ones. `lazy`: a check
   * that fails on the change is then run on the base commit. `eager`: every check
   * runs on the base commit before the author starts, which costs a full run of the
   * checks on every task but tells the author up front what is broken. `off`: never.
   */
  baseline: "lazy" | "eager" | "off";
  /** Run the checks on a change at the same time; one that fails is run again alone. */
  parallelChecks: boolean;
  branchPrefix: string;
  /**
   * A regular expression for the ticket key a requester may name (AIC-1234). The
   * first match goes into the branch, the commit and the pull request title.
   * Default: a Jira key.
   */
  ticketPattern?: string;
  sandboxImage: string;
  /** How often the author's pass looks for new messages from the requester. Default 2s. */
  messagePollMs?: number;
  /**
   * At most how often the author's pass in progress is saved (conversation and
   * working tree), for a restarted worker to continue. Default 30 s.
   */
  authorProgressMs?: number;
}

export interface PipelineDeps {
  store: PipelineStore;
  scm: ScmRegistry;
  /** Model access for the in-process agent loop. Not needed when `cli` is set. */
  models?: ModelRegistry | undefined;
  /** Run the author and the reviewer as this agent CLI, inside the sandbox. */
  cli?: CliAgentConfig | undefined;
  sandboxes: SandboxProvider;
  warmWorkspace?: WarmWorkspace;
  config: PipelineConfig;
}

/**
 * `awaiting_input`: suspended on a question. `interrupted`: the run was told to
 * stop for a reason other than cancellation (shutdown, lost lease); the task's
 * status was not changed and it can be resumed.
 */
export type RunOutcome = "completed" | "failed" | "cancelled" | "awaiting_input" | "interrupted";

/** Abort reason that means the requester cancelled the task. */
export const CANCEL_REASON = "cancel";
/** Abort reason that means the worker is stopping: the task resumes on the next one. */
export const SHUTDOWN_REASON = "shutdown";

/** A failure with a message meant for the requester. */
export class PipelineFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PipelineFailure";
  }
}

type Step = "continue" | "wait" | "cancelled";

type PullRequestTarget = NonNullable<PipelineState["pullRequest"]>;

/** What an agent run reports, whichever engine ran it. */
interface AgentOutcome<Result> {
  result: Result;
  turns: number;
  usage: ModelUsage;
  model: string;
  timing: AgentTiming;
}

/**
 * An author conversation longer than this (as JSON) is not continued: the next
 * pass starts from a summary of the task instead. Roughly a hundred thousand tokens.
 */
const MAX_TRANSCRIPT_CHARS = 400_000;

const DEFAULT_MESSAGE_POLL_MS = 2_000;

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** The author's pass in progress, as `implement` saves it under `author.partial`. */
const progressSchema = z.object({
  turn: z.number(),
  pass: z.number(),
  baseSha: z.string(),
  savedAt: z.string(),
  messages: z.unknown(),
});

/**
 * A stored conversation, if it is one the loop can continue: AI SDK messages that
 * end with the results of the run's last tool calls. Anything else, including a
 * transcript saved in an older format, means starting afresh.
 */
function parseTranscript(stored: unknown): ModelMessage[] {
  if (!Array.isArray(stored) || stored.length === 0) return [];
  const parsed = z.array(modelMessageSchema).safeParse(stored);
  if (!parsed.success) return [];
  return parsed.data.at(-1)?.role === "tool" ? parsed.data : [];
}

export async function runTask(
  deps: PipelineDeps,
  taskId: string,
  options: { signal?: AbortSignal } = {},
): Promise<RunOutcome> {
  const task = await deps.store.getTask(taskId);
  if (!task) throw new Error(`Task ${taskId} does not exist.`);
  const run = new TaskRun(deps, task, options.signal);
  const outcome = await run.execute();
  if (outcome === "completed" || outcome === "failed") {
    // A message sent while the run was finishing is not lost: if it came after
    // the pipeline last looked, the task goes back in the queue for it.
    await deps.store.requeueForMessages(taskId, run.lastMessageSeq);
  }
  return outcome;
}

class TaskRun {
  private state: PipelineState;
  private sandbox: Sandbox | null = null;
  private reusedWorkspace = false;
  private reusable?: { key: string; raw: Sandbox; baseSha: string };
  private readonly commands = new AbortController();
  private repoCache: Repo | null = null;
  private tlaCache: Tla | null = null;
  /** The tree the turn started from, when it builds on an existing branch. */
  private seedTree: string | null = null;
  /** True once this run's sandbox holds the work saved earlier in this turn. */
  private checkpointRestored = false;
  /** The author CLI's conversation, which lives in one sandbox and ends with it. */
  private authorSession: { sandbox: Sandbox; id: string } | null = null;

  constructor(
    private readonly deps: PipelineDeps,
    private task: Task,
    private readonly signal: AbortSignal | undefined,
  ) {
    this.state = parseState(task.state);
  }

  /** The last requester message this run has taken in. */
  get lastMessageSeq(): number {
    return this.state.lastMessageSeq;
  }

  /** Later manual follow-ups keep their usual branch and discussion behavior. */
  private get reviewRequest() {
    const review = this.task.options.review;
    return review?.turn === this.state.turn ? review : undefined;
  }

  async execute(): Promise<RunOutcome> {
    // Shutdown still needs git to capture the final checkpoint of an interrupted CLI.
    const stopCommands = () => {
      if (this.signal?.reason !== SHUTDOWN_REASON) this.commands.abort(this.signal?.reason);
    };
    this.signal?.addEventListener("abort", stopCommands, { once: true });
    try {
      this.throwIfStopped();
      if (this.task.cancelRequested) {
        await this.finishCancelled("Cancelled by the requester.");
        return "cancelled";
      }
      await this.beginTurn();
      if (this.needsOpeningTitle()) {
        const title = taskTitle(this.task.prompt, this.ticket());
        if (title && title !== this.task.title) await this.save({ title });
      }
      for (;;) {
        this.throwIfStopped();
        await this.takeSteering();
        let step: Step;
        switch (this.task.phase) {
          case "resolve":
            step = await this.resolve();
            break;
          case "implement":
            step = await this.implement();
            break;
          case "review":
            step = await this.review();
            break;
          case "publish":
            await this.publish();
            return this.task.status === "cancelled" ? "cancelled" : "completed";
          case "done":
            return "completed";
        }
        if (step === "wait") return "awaiting_input";
        if (step === "cancelled") return "cancelled";
      }
    } catch (error) {
      if (this.signal?.aborted) {
        if (this.signal.reason !== CANCEL_REASON) return "interrupted";
        await this.finishCancelled("Cancelled by the requester.");
        return "cancelled";
      }
      // Stopped from outside (its container was removed) for a cancellation that
      // has not reached this run's signal yet: that is a cancellation, not a failure.
      const current = await this.deps.store.getTask(this.task.id).catch(() => null);
      if (current?.cancelRequested) {
        await this.finishCancelled("Cancelled by the requester.");
        return "cancelled";
      }
      const message =
        error instanceof PipelineFailure || error instanceof AgentError
          ? error.message
          : `Unexpected error: ${errorMessage(error)}`;
      const stopped = await this.deps.store.updateTask(this.task.id, {
        status: "failed",
        error: message,
        state: this.state,
      });
      if (stopped.status === "cancelled") return "cancelled";
      await this.emit("task.failed", { error: message, phase: this.task.phase });
      return "failed";
    } finally {
      this.signal?.removeEventListener("abort", stopCommands);
      if (
        this.reusable &&
        this.deps.warmWorkspace &&
        (!this.signal?.aborted || this.signal.reason === CANCEL_REASON)
      ) {
        const { key, raw, baseSha } = this.reusable;
        this.deps.warmWorkspace.keep(key, raw, baseSha);
      } else await this.sandbox?.destroy().catch(() => undefined);
    }
  }

  // -------------------------------------------------------------------------
  // resolve
  // -------------------------------------------------------------------------

  /**
   * Start the next turn if the requester has sent a message since the last one.
   * The message itself was stored (and the task requeued) by the API; here it
   * becomes the author's next instruction. Messages sent while the task was still
   * working belong to the turn in progress instead, unless that turn has finished.
   */
  private async beginTurn(): Promise<void> {
    const state = this.state;
    const messages = await this.deps.store.listMessages(this.task.id, state.lastMessageSeq);
    const last = messages.at(-1);
    if (!last) return;

    const finished = this.task.phase === "done";
    if (!finished && messages.every((message) => message.steer)) {
      await this.absorb(messages);
      return;
    }
    const result = this.task.result;
    if (!state.history.some((entry) => entry.turn === state.turn)) {
      state.history.push({
        turn: state.turn,
        title: state.author?.title ?? this.task.title,
        summary: finished ? (state.author?.summary ?? "") : "",
        outcome: finished ? describeResult(result) : "stopped before it finished",
      });
    }
    // Tasks finished before conversations existed recorded their pull request
    // only in the result.
    const review = this.task.options.review;
    if (
      !state.pullRequest &&
      result?.kind === "pull_request" &&
      (state.baseBranch || (review?.turn === state.turn + 1 && review.url === result.url))
    ) {
      state.pullRequest = {
        number: result.number,
        url: result.url,
        branch: result.branch,
        // For legacy suggestions refreshTarget reads the current base from GitLab.
        baseBranch: state.baseBranch ?? "",
        owned: this.task.options.pullRequest === undefined,
      };
    }

    // Messages from the last turn that its author never read open this one.
    const unread = state.steering.filter((entry) => !entry.seen);
    for (const entry of unread) entry.seen = true;
    const text = [
      ...unread.map((entry) => entry.text),
      ...messages.map((message) => message.text),
    ].join("\n\n");
    state.turn += 1;
    state.timing = emptyTiming();
    state.lastMessageSeq = last.seq;
    state.followUps.push({ turn: state.turn, text });
    state.directive = { kind: "follow_up", instructions: text };
    if (state.author) {
      // Decisions, questions and replies belong to the turn that made them.
      state.author.decisions = [];
      state.author.questions = [];
      state.author.threadReplies = [];
    }
    state.turnStartRound = state.round;
    state.fixAttempts = 0;
    state.afterEscalation = false;
    state.advisoryReviewDone = false;

    if (state.baseSha && (!finished || result?.kind === "patch")) {
      // Unpublished work is still in the checkpoint: carry on from it.
      state.checkpointTurn = state.turn;
    } else {
      // The last turn's work is published (or there was none): start from the
      // repository as it is now.
      state.baseSha = null;
      state.plan = null;
      state.baseline = null;
      state.checks = [];
      state.continuation = null;
    }

    const resolved = this.task.repoId !== null && this.task.phase !== "resolve";
    await this.save({ phase: resolved ? "implement" : "resolve" });
  }

  /** Everything the requester has written, newest first. */
  private requestText(): string {
    const written = [
      ...this.state.followUps.map((entry) => ({ turn: entry.turn, order: 0, text: entry.text })),
      ...this.state.steering.map((entry) => ({ turn: entry.turn, order: 1, text: entry.text })),
    ].sort((a, b) => b.turn - a.turn || b.order - a.order);
    return [...written.map((entry) => entry.text), this.task.prompt].join("\n");
  }

  private conversation(): Conversation {
    return {
      turn: this.state.turn,
      followUps: this.state.followUps,
      steering: this.state.steering,
      history: this.state.history,
    };
  }

  // -------------------------------------------------------------------------
  // messages while the task works
  // -------------------------------------------------------------------------

  /** Take messages sent during the turn into its state, unread. */
  private async absorb(messages: readonly UserMessage[]): Promise<void> {
    const last = messages.at(-1);
    if (!last) return;
    for (const message of messages) {
      this.state.steering.push({
        turn: this.state.turn,
        seq: message.seq,
        text: message.text,
        seen: false,
      });
    }
    this.state.lastMessageSeq = last.seq;
    await this.save({});
  }

  private unreadSteering(): PipelineState["steering"] {
    return this.state.steering.filter((entry) => !entry.seen && entry.turn === this.state.turn);
  }

  /**
   * Between steps: take in new messages, and if the author has not read one yet
   * but the change is headed for review or publication, send it back to the
   * author first. Elsewhere the author's next pass reads it anyway.
   */
  private async takeSteering(): Promise<void> {
    await this.absorb(await this.deps.store.listMessages(this.task.id, this.state.lastMessageSeq));
    if (this.unreadSteering().length === 0) return;
    const phase = this.task.phase;
    if (phase !== "review" && phase !== "publish") return;
    if (phase === "review") {
      // The requester's answer to an escalation is applied first.
      const answered = await this.deps.store.latestAnswer(this.task.id, "escalation");
      if (answered && !this.state.consumedInputs.includes(answered.id)) return;
    }
    await this.log(
      `The requester sent a message after the author's last pass, so the author takes another pass before the change is ${phase === "review" ? "reviewed" : "published"}.`,
    );
    this.state.directive = { kind: "steer" };
    this.state.fixAttempts = 0;
    await this.save({ phase: "implement" });
  }

  /**
   * While the author works, look for new messages and hand them over. Returns a
   * function that stops looking and gives the seqs of the messages the author got.
   */
  private relayMessages(inbox: {
    send(text: string): Promise<boolean>;
    close(): void;
  }): () => Promise<number[]> {
    const delivered: number[] = [];
    const handovers: Promise<void>[] = [];
    let looking = Promise.resolve();
    const look = async () => {
      const messages = await this.deps.store.listMessages(this.task.id, this.state.lastMessageSeq);
      if (messages.length === 0) return;
      await this.absorb(messages);
      for (const message of messages) {
        handovers.push(
          inbox.send(message.text).then(async (received) => {
            if (!received) return;
            delivered.push(message.seq);
            // Nobody awaits this until the pass ends: a failure here must not reject.
            await this.log("The author has read your message.").catch(() => undefined);
          }),
        );
      }
    };
    const timer = setInterval(() => {
      looking = looking.then(look).catch(() => undefined);
    }, this.deps.config.messagePollMs ?? DEFAULT_MESSAGE_POLL_MS);
    return async () => {
      clearInterval(timer);
      await looking;
      inbox.close();
      await Promise.all(handovers);
      return delivered;
    };
  }

  private async resolve(): Promise<Step> {
    await this.emit("step.started", { step: "resolve" });
    const repos = await this.deps.store.listReposForUser(this.task.requesterId);
    this.throwIfStopped();
    if (this.task.repoId) {
      // Access can change between submission and the worker claiming the task.
      const repo = repos.find((entry) => entry.id === this.task.repoId);
      if (!repo) throw new PipelineFailure("The selected repository is no longer available.");
      this.repoCache = repo;
    } else {
      const step = await this.resolveLegacyRepository(repos);
      if (step !== "continue") return step;
    }
    return this.resolveTarget();
  }

  private async resolveLegacyRepository(repos: Repo[]): Promise<Step> {
    if (!repos.length) throw new PipelineFailure("You do not have access to any repositories.");
    const answered = await this.deps.store.latestAnswer(this.task.id, "repo_confirmation");
    let repo: Repo | null = null;
    let note = "This task needs a repository.";
    if (answered && !this.state.consumedInputs.includes(answered.id)) {
      this.state.consumedInputs.push(answered.id);
      repo = applyRepoConfirmation(
        answered.details as RepoConfirmationDetails,
        answered.answer,
        repos,
      );
      note = "That choice does not match a repository you can use.";
    } else if (this.task.options.repoHint) {
      repo = resolveRepo(repos, this.task.options.repoHint, this.task.options.tlaHint);
    }
    if (!repo) {
      await this.save({});
      await this.ask("repo_confirmation", buildRepoConfirmation(repos, note));
      return "wait";
    }

    this.repoCache = repo;
    await this.emit("repo.resolved", {
      tla: repo.tlaKey,
      repo: repo.name,
      slug: repo.slug,
      reason: "selected by the requester",
    });
    await this.save({ tlaId: repo.tlaId, repoId: repo.id });
    return "continue";
  }

  private async resolveNewBranch(repo: Repo, scm: ScmProvider, hint: string | null): Promise<Step> {
    if (!this.task.options.baseBranch) {
      const answered = await this.deps.store.latestAnswer(this.task.id, "pr_confirmation");
      if (answered && !this.state.consumedInputs.includes(answered.id)) {
        this.state.consumedInputs.push(answered.id);
        hint =
          answered.answer.choice === "default"
            ? (repo.defaultBranch ?? (await scm.getRepo(repo.slug)).defaultBranch)
            : (answered.answer.text?.trim() ?? null);
      }
      const head = hint && isBranchName(hint) ? await scm.getBranchHead(repo.slug, hint) : null;
      if (!head || !hint) {
        await this.save({});
        await this.ask("pr_confirmation", {
          question: [
            hint ? "I couldn't find that branch in this repository." : "",
            scm.opensPullRequests
              ? "Which branch should I start from and open the pull request against?"
              : "Which branch should I start from?",
            "Reply with the exact branch name or choose the repository default.",
          ]
            .filter(Boolean)
            .join(" "),
          options: [{ id: "default", label: "Use the repository default branch" }],
          details: { baseBranch: hint },
        });
        return "wait";
      }
      this.state.baseBranch = hint;
      this.state.baseSha = head;
      await this.log(`Starting a new branch from ${hint}.`);
    }
    await this.save({ phase: "implement" });
    return "continue";
  }

  /**
   * Decide whether the task starts a new pull request or works on an existing
   * one: named by number (option, URL or "PR #12" in the text), or, when the
   * text speaks of an existing pull request without saying which, confirmed by
   * the requester in one step.
   */
  private async resolveTarget(): Promise<Step> {
    if (this.state.pullRequest) {
      await this.save({ phase: "implement" });
      return "continue";
    }
    const repo = await this.repo();
    const scm = this.scm(repo);
    const text = this.requestText();
    if (!scm.opensPullRequests && this.task.options.pullRequest !== undefined) {
      throw new PipelineFailure(
        `${repo.slug} is published by pushing branches, so a task cannot target pull request #${this.task.options.pullRequest}. Submit it without a pull request number; name the branch to start from as the base branch instead.`,
      );
    }
    const hint = requestedBaseBranch(text);
    // A PR mentioned as the starting point must not be edited in place.
    if (this.task.options.pullRequest === undefined && hint !== undefined) {
      return this.resolveNewBranch(repo, scm, hint);
    }
    if (!scm.opensPullRequests) {
      await this.save({ phase: "implement" });
      return "continue";
    }
    let number = this.task.options.pullRequest ?? findPullRequestNumber(text);
    let startNew = false;
    let note = "";

    const answered = await this.deps.store.latestAnswer(this.task.id, "pr_confirmation");
    if (number === undefined && answered && !this.state.consumedInputs.includes(answered.id)) {
      this.state.consumedInputs.push(answered.id);
      const choice = readPullRequestChoice(answered.answer);
      if (choice === "new") startNew = true;
      else if (choice !== null) number = choice;
      else note = "That is not one of the open pull requests.";
    }

    const unsure = note !== "" || refersToExistingPullRequest(text);
    if (number === undefined && !startNew && unsure) {
      const open = (await scm.listOpenPullRequests(repo.slug, 10)).filter((pr) => pr.sameRepo);
      if (open.length > 0) {
        await this.save({});
        await this.ask("pr_confirmation", buildPullRequestConfirmation(open, note));
        return "wait";
      }
      await this.log(`${repo.slug} has no open pull request, so this starts a new one.`);
    }

    if (number !== undefined) {
      const info = await scm.getPullRequest(repo.slug, number);
      if (!info) throw new PipelineFailure(`${repo.slug} has no pull request #${number}.`);
      if (info.state !== "open") {
        throw new PipelineFailure(
          `Pull request #${number} is ${info.state}, so it cannot be updated. Submit the task without it to start a new pull request.`,
        );
      }
      if (!info.sameRepo) {
        throw new PipelineFailure(
          `Pull request #${number} comes from a fork, and its branch cannot be updated from here.`,
        );
      }
      this.state.pullRequest = {
        number: info.number,
        url: info.url,
        branch: info.headBranch,
        baseBranch: info.baseBranch,
        // Its description belongs to whoever opened it: updates are reported in a comment.
        owned: false,
      };
      await this.log(
        `Working on pull request #${info.number} "${info.title}" (branch ${info.headBranch}).`,
      );
    }
    await this.save({ phase: "implement" });
    return "continue";
  }

  // -------------------------------------------------------------------------
  // implement
  // -------------------------------------------------------------------------

  private needsOpeningTitle(): boolean {
    return this.state.turn === 1 && !this.state.hasOpeningTitle && !this.state.author;
  }

  private async implement(): Promise<Step> {
    const repo = await this.repo();
    const tla = await this.tla();
    const sandbox = await this.ensureWorkspace();
    const baseSha = this.requireBaseSha();
    const plan = this.state.plan ?? { setup: [], verify: [], source: "none" as const };
    const directive = this.state.directive;
    const check = this.reviewRequest?.check;
    if (directive.kind === "follow_up" || directive.kind === "initial") await this.readThreads();
    const threads =
      this.state.threads.inboxTurn === this.state.turn ? this.state.threads.inbox : [];

    await this.emit("step.started", {
      step: "implement",
      pass: this.state.authorPasses + 1,
      reason: directive.kind,
    });
    const open = this.findingsInPlay();
    // Messages in the prompt, and messages handed over while the author works.
    const read = new Set<number>();
    // Progress is saved as the author goes, so that a restarted worker continues
    // the pass instead of starting it over.
    const progressKey = { turn: this.state.turn, pass: this.state.authorPasses, baseSha };
    const progressEvery = this.deps.config.authorProgressMs ?? 30_000;
    let lastProgress = Date.now();
    let progressFailed = false;
    const saveProgress = async (messages: ModelMessage[]) => {
      if (Date.now() - lastProgress < progressEvery) return;
      lastProgress = Date.now();
      try {
        // The tree first: a conversation must never be ahead of the work it describes.
        const patch = await captureDiff(sandbox, baseSha);
        await this.deps.store.saveCheckpoint(this.task.id, { baseSha, patch });
        await this.deps.store.saveTranscript(this.task.id, "author.partial", {
          ...progressKey,
          savedAt: new Date().toISOString(),
          messages,
        });
      } catch (error) {
        if (!progressFailed) {
          progressFailed = true;
          await this.log(`Could not save the author's progress: ${errorMessage(error)}`);
        }
      }
    };

    // The brief, the same for both engines. `restored`: the work of a pass a
    // restart cut off is back in the tree, which a fresh conversation must be told.
    const authorPrompt = (unread: PipelineState["steering"], continued: boolean) =>
      buildAuthorPrompt({
        task: this.task.prompt,
        repo,
        baseBranch: this.state.baseBranch ?? "",
        baseSha,
        directive,
        verifyCommands: plan.verify,
        baseline: this.state.baseline ?? [],
        lastChecks: this.state.checks,
        open,
        conversation: this.conversation(),
        branch: this.branchContext(),
        continued,
        restored: this.checkpointRestored,
        steering: unread.map((entry) => entry.text),
        ...(check?.kind === "security" && (!continued || directive.kind === "follow_up")
          ? { securityGuidance: check.guidance }
          : {}),
        // A continued conversation has them from the turn's first pass.
        threads: continued && directive.kind !== "follow_up" ? [] : threads,
      });

    const system =
      authorSystem(this.scm(repo).opensPullRequests) +
      (this.needsOpeningTitle()
        ? "\n\nBefore your first tool call, start your first progress message with a line of the form TASK_TITLE: Fix upload retries. Write a short imperative title for the request, under 60 characters, without a ticket, commit prefix or trailing punctuation. Continue working in the same response."
        : "");
    const attempt = async (history: ModelMessage[], resumed = false) => {
      const unread = this.unreadSteering();
      const inbox = new AgentInbox();
      const stopRelay = this.relayMessages(inbox);
      try {
        const run = await runAgent<AuthorSubmission>({
          role: "author",
          model: this.models().languageModel(
            tla.settings.authorModel ?? this.deps.config.authorModel,
          ),
          system,
          prompt: resumed
            ? buildResumePrompt({ directive, steering: unread.map((entry) => entry.text) })
            : authorPrompt(unread, history.length > 0),
          history,
          tools: authorTools(sandbox),
          finish: submitWork,
          onProgress: saveProgress,
          maxTurns: this.deps.config.authorMaxTurns,
          effort: this.deps.config.effort,
          onEvent: (event) => this.onAgentEvent(event),
          inbox,
          ...(this.signal ? { signal: this.signal } : {}),
        });
        for (const entry of unread) read.add(entry.seq);
        return run;
      } finally {
        for (const seq of await stopRelay()) read.add(seq);
      }
    };

    // The same pass with the agent as a CLI in the sandbox. Its conversation is
    // the CLI's own, kept in the sandbox: a later pass in the same sandbox resumes
    // it, and a pass in a new sandbox starts from the brief and the working tree.
    const attemptCli = async (cli: CliAgentConfig): Promise<AgentOutcome<AuthorSubmission>> => {
      const unread = this.unreadSteering();
      const inbox = new CliInbox();
      const stopRelay = this.relayMessages(inbox);
      // The work so far is saved as the agent goes: a worker that dies mid-pass
      // costs the next one the conversation, never the files.
      let saving: Promise<void> = Promise.resolve();
      const saveWork = async () => {
        try {
          const patch = await captureDiff(sandbox, baseSha, { scratchIndex: true });
          await this.deps.store.saveCheckpoint(this.task.id, { baseSha, patch });
        } catch (error) {
          if (progressFailed) return;
          progressFailed = true;
          // Runs on a timer, with nobody awaiting it: it must not reject.
          await this.log(`Could not save the author's progress: ${errorMessage(error)}`).catch(
            () => undefined,
          );
        }
      };
      const timer = setInterval(() => {
        saving = saving.then(saveWork);
      }, progressEvery);
      try {
        const run = await runCliAgent<AuthorSubmission>({
          role: "author",
          cli,
          sandbox,
          model: tla.settings.authorModel,
          system,
          prompt: authorPrompt(unread, false),
          finish: submitWork,
          normalize: normalizeAuthorSubmission,
          fallback: authorSubmissionFromText,
          session: this.authorSession?.sandbox === sandbox ? this.authorSession.id : null,
          onEvent: (event) => this.onAgentEvent(event),
          inbox,
          ...(this.signal ? { signal: this.signal } : {}),
        });
        this.authorSession = run.session ? { sandbox, id: run.session } : null;
        for (const entry of unread) read.add(entry.seq);
        return run;
      } catch (error) {
        // The worker is stopping: what the agent has written so far goes with the task.
        if (this.signal?.aborted && this.signal.reason === SHUTDOWN_REASON) {
          clearInterval(timer);
          await saving;
          await saveWork();
        }
        throw error;
      } finally {
        clearInterval(timer);
        await saving;
        for (const seq of await stopRelay()) read.add(seq);
      }
    };

    let run: AgentOutcome<AuthorSubmission>;
    if (this.deps.cli) {
      run = await attemptCli(this.deps.cli);
      this.addUsage(run.usage);
      await this.addAgentTiming("author", run);
    } else {
      // The author keeps one conversation for the whole task: across fix passes,
      // review rounds and the requester's follow-ups, on whichever worker runs it.
      const partial = this.checkpointRestored ? await this.authorProgress(progressKey) : null;
      const earlier = partial ? partial.messages : await this.authorTranscript();
      if (partial) {
        await this.log(
          `Continuing the author's pass from its progress saved at ${partial.savedAt.slice(11, 19)} UTC, instead of starting it over.`,
        );
      }
      let looped: Awaited<ReturnType<typeof attempt>>;
      try {
        looped = await attempt(earlier, partial !== null);
      } catch (error) {
        if (earlier.length === 0 || this.signal?.aborted || error instanceof AgentError) {
          throw error;
        }
        await this.log(
          `The author's earlier conversation could not be continued (${errorMessage(error)}); starting it afresh.`,
        );
        looped = await attempt([]);
      }
      this.addUsage(looped.usage);
      await this.addAgentTiming("author", looped);
      await this.deps.store.saveTranscript(this.task.id, "author", looped.messages);
      await this.deps.store.saveTranscript(this.task.id, "author.partial", null);
      run = looped;
    }
    for (const entry of this.state.steering) if (read.has(entry.seq)) entry.seen = true;
    const submission = run.result;

    const named = parseTitle(submission.title, this.ticket());
    const previous = this.state.author;
    // A later pass of the same turn that leaves these out keeps the earlier ones.
    const keep = <T>(fresh: T[], earlier: T[] | undefined): T[] =>
      fresh.length > 0 ? fresh : (earlier ?? []);
    this.state.author = {
      title: named.subject.slice(0, 120) || this.task.title,
      summary: submission.summary,
      testing: submission.testing,
      type: submission.type,
      scope: submission.scope?.trim() || named.scope,
      decisions: keep(submission.decisions, previous?.decisions),
      questions: keep(submission.questions, previous?.questions),
      threadReplies: keep(
        submission.thread_replies.map((reply) => ({ ...reply, thread: reply.thread.trim() })),
        previous?.threadReplies,
      ),
    };
    this.state.authorPasses += 1;
    this.state.findings = applyAuthorResponses(
      this.state.findings,
      this.state.round,
      submission.responses,
    );

    // Checkpoint before the checks run, so their build artefacts never become
    // part of the change.
    const patch = await captureDiff(sandbox, baseSha);
    await this.deps.store.saveCheckpoint(this.task.id, { baseSha, patch });
    this.state.checkpointTurn = this.state.turn;
    // The task keeps the name it got in its first turn.
    const title =
      this.state.turn === 1 && !this.state.hasOpeningTitle
        ? { title: taskTitle(this.state.author.title, this.ticket()) || this.task.title }
        : {};
    const unchanged = this.nothingToPublish(patch);
    await this.emit("step.finished", {
      step: "implement",
      title: this.state.author.title,
      summary: submission.summary,
      changed: !unchanged,
    });

    if (unchanged) {
      // Nothing to check or review: the author's summary is the answer.
      await this.save({ ...title, phase: "publish" });
      return "continue";
    }

    await this.verify(sandbox, baseSha, patch, plan.verify);
    const failing = this.state.checks.filter((check) => !check.passed && !check.failedOnBase);
    if (
      failing.length > 0 &&
      !this.state.afterEscalation &&
      this.state.fixAttempts < this.deps.config.maxCheckFixAttempts
    ) {
      // Bounded, as at Stripe: a couple of attempts to get the checks green, then
      // the reviewer (and in the end a person) sees the failure as it is.
      this.state.fixAttempts += 1;
      this.state.directive = { kind: "fix_checks" };
      await this.save(title);
      return "continue";
    }

    this.state.fixAttempts = 0;
    const seed = this.state.continuation;
    if (seed && sha256(patch) === seed.seedHash && failing.length === 0) {
      // The author added nothing: the only news is the base branch, merged in
      // cleanly and passing the checks. There is no new work to review.
      await this.log(
        `Nothing changed apart from merging ${this.state.baseBranch ?? "the base branch"} in, so this update is published without a review round.`,
      );
      await this.save({ ...title, phase: "publish" });
      return "continue";
    }
    await this.save({ ...title, phase: "review" });
    return "continue";
  }

  /**
   * The findings this turn still has to deal with. Minor points left open when an
   * earlier turn was published were handed to the human reviewer in the pull
   * request; a follow-up about something else does not reopen them.
   */
  private findingsInPlay(): Finding[] {
    return openFindings(this.state.findings).filter(
      (finding) => finding.round > this.state.turnStartRound || isBlocking(finding),
    );
  }

  /** The author's pass in progress, if one was saved for exactly this pass. */
  private async authorProgress(key: {
    turn: number;
    pass: number;
    baseSha: string;
  }): Promise<{ savedAt: string; messages: ModelMessage[] } | null> {
    const parsed = progressSchema.safeParse(
      await this.deps.store.loadTranscript(this.task.id, "author.partial"),
    );
    if (!parsed.success) return null;
    const saved = parsed.data;
    if (saved.turn !== key.turn || saved.pass !== key.pass || saved.baseSha !== key.baseSha) {
      return null;
    }
    const messages = parseTranscript(saved.messages);
    if (messages.length === 0 || JSON.stringify(messages).length > MAX_TRANSCRIPT_CHARS) {
      return null;
    }
    return { savedAt: saved.savedAt, messages };
  }

  private async authorTranscript(): Promise<ModelMessage[]> {
    const stored = parseTranscript(await this.deps.store.loadTranscript(this.task.id, "author"));
    if (stored.length === 0) return [];
    if (JSON.stringify(stored).length > MAX_TRANSCRIPT_CHARS) {
      await this.log(
        "The author's earlier conversation has grown too long to continue; it starts again from a summary of the task so far.",
      );
      return [];
    }
    return stored;
  }

  private branchContext(): BranchContext | null {
    const target = this.state.pullRequest;
    const seed = this.state.continuation;
    if (!target || !seed) return null;
    return {
      branch: target.branch,
      pullRequest: target.number,
      mergedBase: seed.mergedBase,
      conflicts: seed.conflicts,
    };
  }

  /**
   * True when the workspace holds nothing a commit would add. On an existing
   * branch that means the tree is still what the turn started from, unless the
   * base was merged in: that merge is worth publishing by itself.
   */
  private nothingToPublish(patch: string): boolean {
    const seed = this.state.continuation;
    if (seed) return !seed.mergedBase && sha256(patch) === seed.seedHash;
    return patch.trim().length === 0;
  }

  /** Run `commands` on the tree as it is (the base commit) and say what was found. */
  private async runBaseline(
    sandbox: Sandbox,
    commands: readonly string[],
  ): Promise<Awaited<ReturnType<typeof runChecks>>> {
    if (commands.length === 0) return [];
    await this.log(`Running checks on the base commit: ${commands.map(inlineCode).join(", ")}`);
    const started = Date.now();
    const reports = await runChecks(sandbox, commands, null, this.deps.config.verifyTimeoutMs);
    this.state.timing.baseline += Date.now() - started;
    await this.log(
      `Base-commit checks: ${reports
        .map(
          (check) =>
            `${check.command} ${check.passed ? "passed" : check.timedOut ? "timed out" : `failed (exit ${check.exitCode})`} in ${seconds(check.durationMs)}`,
        )
        .join(", ")}.`,
    );
    const broken = reports.filter((check) => !check.passed);
    if (broken.length > 0) {
      await this.log(
        `Already failing on the base commit, so not held against the change: ${broken.map((check) => check.command).join(", ")}`,
      );
    }
    return reports;
  }

  private async verify(
    sandbox: Sandbox,
    baseSha: string,
    patch: string,
    commands: readonly string[],
  ): Promise<void> {
    // A merge conflict nobody resolved must never be published as if it were code.
    const conflicts = this.state.continuation?.conflicts ?? [];
    if (conflicts.length > 0) commands = [...commands, conflictMarkerCheck(conflicts)];
    if (commands.length > 0) await this.emit("step.started", { step: "verify", commands });
    const started = Date.now();
    let checks = await runChecks(
      sandbox,
      commands,
      this.state.baseline,
      this.deps.config.verifyTimeoutMs,
      { parallel: this.deps.config.parallelChecks },
    );
    this.state.timing.verify += Date.now() - started;

    // A check that fails and was never run on the base commit: find out now whether
    // the change broke it. Most changes pass, and then the base is never checked.
    const known = this.state.baseline ?? [];
    const unknown = checks
      .filter((check) => !check.passed && !known.some((base) => base.command === check.command))
      .map((check) => check.command)
      // Only the repository's own checks: the conflict-marker check is about the change.
      .filter((command) => this.state.plan?.verify.includes(command));
    if (this.deps.config.baseline === "lazy" && unknown.length > 0) {
      await restoreWorkspace(sandbox, baseSha, "");
      const baseline = [...known, ...(await this.runBaseline(sandbox, unknown))];
      this.state.baseline = baseline;
      checks = checks.map((check) => ({
        ...check,
        failedOnBase:
          !check.passed && baseline.some((base) => base.command === check.command && !base.passed),
      }));
    }
    this.state.checks = checks;
    for (const check of checks) {
      await this.emit("verify.result", {
        command: check.command,
        passed: check.passed,
        failedOnBase: check.failedOnBase,
        exitCode: check.exitCode,
        timedOut: check.timedOut,
        durationMs: check.durationMs,
        output: check.passed ? "" : check.outputTail.slice(-2000),
      });
    }
    this.state.findings = syncVerifierFindings(this.state.findings, this.state.round + 1, checks);
    if (commands.length > 0) await restoreWorkspace(sandbox, baseSha, patch);
  }

  // -------------------------------------------------------------------------
  // review
  // -------------------------------------------------------------------------

  private async review(): Promise<Step> {
    const answered = await this.deps.store.latestAnswer(this.task.id, "escalation");
    if (answered && !this.state.consumedInputs.includes(answered.id)) {
      this.state.consumedInputs.push(answered.id);
      return this.applyEscalation(answered.details as EscalationDetails, answered.answer);
    }

    const repo = await this.repo();
    const tla = await this.tla();
    const baseSha = this.requireBaseSha();
    const checkpoint = await this.deps.store.loadCheckpoint(this.task.id);
    const patch = checkpoint?.patch ?? "";
    if (patch.trim().length === 0) {
      await this.save({ phase: "publish" });
      return "continue";
    }

    const sandbox = await this.ensureWorkspace();
    const round = this.state.round + 1;
    const advisory = this.state.afterEscalation;
    // Rounds are numbered across the whole task, so finding ids stay unique; the
    // limit applies to each turn.
    const maxRounds =
      this.state.turnStartRound +
      (this.task.options.maxReviewRounds ??
        tla.settings.maxReviewRounds ??
        this.deps.config.maxReviewRounds);
    await this.emit("step.started", { step: "review", round, maxRounds, advisory });

    // The reviewer starts from nothing but the task, the diff and the evidence:
    // it never sees the author's conversation.
    const prompt = buildReviewerPrompt({
      task: this.task.prompt,
      repo,
      baseBranch: this.state.baseBranch ?? "",
      baseSha,
      round,
      advisory,
      authorTitle: this.state.author?.title ?? this.task.title,
      authorSummary: this.state.author?.summary ?? "",
      authorTesting: this.state.author?.testing ?? "",
      diff: patch,
      diffStat: await diffStat(sandbox, baseSha),
      checks: this.state.checks,
      open: this.findingsInPlay().filter((f) => f.raisedBy === "reviewer"),
      decisions: this.state.escalation?.decisions ?? [],
      conversation: this.conversation(),
      turnDiff: this.seedTree ? await diffAgainst(sandbox, this.seedTree) : null,
    });
    const run: AgentOutcome<ReviewSubmission> = this.deps.cli
      ? await runCliAgent<ReviewSubmission>({
          role: "reviewer",
          cli: this.deps.cli,
          sandbox,
          model: tla.settings.reviewerModel,
          system: reviewerSystem(this.scm(repo).opensPullRequests),
          prompt,
          finish: submitReview,
          normalize: normalizeReviewSubmission,
          onEvent: (event) => this.onAgentEvent(event),
          ...(this.signal ? { signal: this.signal } : {}),
        })
      : await runAgent<ReviewSubmission>({
          role: "reviewer",
          model: this.models().languageModel(
            tla.settings.reviewerModel ?? this.deps.config.reviewerModel,
          ),
          system: reviewerSystem(this.scm(repo).opensPullRequests),
          prompt,
          tools: reviewerTools(sandbox),
          finish: submitReview,
          maxTurns: this.deps.config.reviewerMaxTurns,
          effort: this.deps.config.effort,
          onEvent: (event) => this.onAgentEvent(event),
          ...(this.signal ? { signal: this.signal } : {}),
        });
    this.addUsage(run.usage);
    await this.addAgentTiming("reviewer", run);
    // Whatever the reviewer did to the tree while experimenting is discarded.
    await restoreWorkspace(sandbox, baseSha, patch);

    const { ledger, record } = applyReview(this.state.findings, round, run.result, {
      reviewerModel: run.model,
      advisory,
    });
    this.state.findings = ledger;
    this.state.rounds.push(record);
    this.state.round = round;

    const assessment = advisory
      ? ({ outcome: "agreed" } as const)
      : assess(ledger, round, maxRounds);
    const escalation =
      assessment.outcome === "escalate"
        ? buildEscalation(assessment.blocking, assessment.reason, round)
        : undefined;
    await this.emit("review.round", {
      ...(escalation && {
        decisionPrompts: escalation.details.disagreements.map(({ findingId, decisionPrompt }) => ({
          findingId,
          ...decisionPrompt,
        })),
      }),
      round,
      maxRounds,
      advisory,
      verdict: record.verdict,
      summary: record.summary,
      outcome: assessment.outcome,
      findings: ledger
        .filter((finding) => record.newFindingIds.includes(finding.id))
        .map((finding) => ({
          id: finding.id,
          severity: finding.severity,
          title: finding.title,
          file: finding.file,
          line: finding.line,
        })),
      rulings: record.rulings,
      openBlocking: assessment.outcome === "agreed" ? [] : assessment.blocking.map((f) => f.id),
    });

    if (advisory) {
      this.state.advisoryReviewDone = true;
      await this.save({ phase: "publish" });
      return "continue";
    }
    if (assessment.outcome === "agreed") {
      await this.save({ phase: "publish" });
      return "continue";
    }
    if (escalation) {
      await this.save({});
      await this.ask("escalation", escalation);
      return "wait";
    }
    this.state.directive = { kind: "revise" };
    this.state.fixAttempts = 0;
    await this.save({ phase: "implement" });
    return "continue";
  }

  private async applyEscalation(
    details: EscalationDetails,
    answer: Parameters<typeof resolveEscalation>[1],
  ): Promise<Step> {
    const resolution = resolveEscalation(this.state.findings, answer);
    if (resolution.kind === "abandon") {
      await this.finishCancelled("Abandoned by the requester at escalation.");
      return "cancelled";
    }
    this.state.findings = resolution.ledger;
    this.state.escalation = {
      reason: details.reason,
      round: details.round,
      decisions: resolution.decisions,
      instructions: resolution.instructions,
    };
    this.state.afterEscalation = true;

    const moreWork =
      resolution.instructions !== null ||
      resolution.decisions.some((decision) => decision.decision === "fix");
    if (moreWork) {
      this.state.directive = { kind: "user_directed", instructions: resolution.instructions };
      this.state.fixAttempts = 0;
      await this.save({ phase: "implement" });
    } else {
      // Nothing changes, so there is nothing new to review.
      await this.save({ phase: "publish" });
    }
    return "continue";
  }

  // -------------------------------------------------------------------------
  // publish
  // -------------------------------------------------------------------------

  private async publish(): Promise<void> {
    if (this.reviewRequest) {
      // An MR can close or change its target while the task waits for input.
      const repo = await this.repo();
      const target = this.state.pullRequest;
      const info = target?.number
        ? await this.scm(repo).getPullRequest(repo.slug, target.number)
        : null;
      if (
        !target ||
        !info?.sameRepo ||
        info.state !== "open" ||
        info.url !== this.reviewRequest.url ||
        info.headBranch !== target.branch ||
        info.baseBranch !== target.baseBranch ||
        !this.state.continuation
      ) {
        throw new PipelineFailure(
          "The reviewed merge request changed or closed. No update was published.",
        );
      }
    }
    const checkpoint = await this.deps.store.loadCheckpoint(this.task.id);
    if (!checkpoint || this.nothingToPublish(checkpoint.patch)) {
      // A turn that changed nothing leaves the pull request's code as it is, and
      // answers there.
      const existing = this.state.pullRequest;
      if (existing) {
        if (existing.number !== null && (this.state.turn > 1 || this.reviewRequest)) {
          const repo = await this.repo();
          const scm = this.scm(repo);
          if (scm.canWrite && !repo.readOnly) {
            await this.discuss(repo, scm, existing.number, {
              commitSha: null,
              headSha: null,
              answer: true,
              baseBranch: existing.baseBranch,
            });
          }
        }
        await this.complete(this.targetResult(existing), "answered without changing files");
      } else {
        await this.complete({
          kind: "no_changes",
          reason: this.state.author?.summary || "The author made no changes.",
        });
      }
      return;
    }

    const repo = await this.repo();
    const scm = this.scm(repo);
    if (!scm.canWrite || repo.readOnly) {
      await this.complete({
        kind: "patch",
        reason: repo.readOnly
          ? "This repository is configured read-only, so no pull request was opened."
          : "The source-control adapter is in read-only mode, so no pull request was opened.",
      });
      return;
    }

    const requester = await this.requester();
    const sandbox = await this.ensureWorkspace();
    const baseSha = this.requireBaseSha();
    await this.emit("step.started", { step: "publish" });
    const { changes, skipped } = await listChanges(sandbox, baseSha);

    const ticket = this.ticket();
    const subject = parseTitle(this.state.author?.title ?? this.task.title, ticket);
    const title = conventionalHeader({
      type: this.state.author?.type ?? subject.type ?? "chore",
      scope: this.state.author?.scope ?? subject.scope,
      subject: subject.subject || this.task.title,
      ticket,
    });
    const message = commitMessage({
      header: title,
      body: this.state.author?.summary ?? "",
      ticket,
      trailers: {
        "Agent-Factory-Task": this.task.id,
        "Requested-by": requester.displayName,
      },
    });

    const existing = this.state.pullRequest;
    const seed = this.state.continuation;
    if (existing && seed) {
      // Add a commit to the branch the pull request is on. Its first parent is
      // the branch head the work was built on; the base follows when it was
      // merged in, which is what makes the pull request mergeable again.
      this.throwIfStopped();
      let commitSha: string;
      let reviewUrl: string | undefined;
      try {
        ({ commitSha, reviewUrl } = await scm.publishBranch(repo.slug, {
          baseSha,
          branch: existing.branch,
          message,
          changes,
          parents: [seed.headSha, ...(seed.mergedBase ? [baseSha] : [])],
        }));
      } catch (error) {
        throw new PipelineFailure(
          `Could not update branch ${existing.branch}: ${errorMessage(error)} Send another message to try again on the branch as it is now.`,
        );
      }
      const number = existing.number;
      if (number === null) {
        existing.url = reviewUrl ?? existing.url;
        await this.noteFailingChecks(existing.branch);
        await this.logApproval();
        await this.emit("branch.pushed", {
          branch: existing.branch,
          commit: commitSha,
          url: existing.url || null,
          updated: true,
        });
        await this.complete(
          { kind: "branch", branch: existing.branch, commit: commitSha, url: existing.url || null },
          `added a commit to branch ${existing.branch}`,
        );
        return;
      }
      if (existing.owned) {
        await this.bestEffort("update the pull request description", () =>
          scm.updatePullRequest(repo.slug, number, {
            body: renderPullRequestBody({
              taskId: this.task.id,
              prompt: this.task.prompt,
              repo,
              requester,
              state: this.state,
              skippedPaths: skipped,
            }),
          }),
        );
      }
      await this.discuss(repo, scm, number, {
        commitSha,
        headSha: commitSha,
        answer: true,
        baseBranch: existing.baseBranch,
      });
      await this.emit("pr.updated", {
        url: existing.url,
        number,
        branch: existing.branch,
        commit: commitSha,
      });
      await this.complete(this.targetResult(existing), `updated pull request #${number}`);
      return;
    }

    if (!this.state.branch) {
      // A later turn only gets here when the earlier pull request is gone
      // (merged, closed): its branch name is not reused.
      this.state.branch = await this.freeBranchName(
        scm,
        repo.slug,
        branchName(this.deps.config.branchPrefix, {
          ticket,
          subject: subject.subject || this.task.title,
          taskId: this.task.id,
        }),
      );
      await this.save({});
    }
    const branch = this.state.branch;
    this.throwIfStopped();
    const pushed = await scm.publishBranch(repo.slug, { baseSha, branch, message, changes });

    if (!scm.opensPullRequests) {
      // The branch is the result. The requester's follow-ups add commits to it;
      // opening a merge request for it is a person's step.
      const url = pushed.reviewUrl ?? null;
      this.state.pullRequest = {
        number: null,
        url: url ?? "",
        branch,
        baseBranch: this.state.baseBranch ?? "",
        owned: true,
      };
      await this.noteFailingChecks(branch);
      await this.logApproval();
      await this.emit("branch.pushed", { branch, commit: pushed.commitSha, url, updated: false });
      await this.complete({ kind: "branch", branch, commit: pushed.commitSha, url });
      return;
    }

    // A change whose checks fail is still worth a human's eyes, but as a draft.
    const draft = this.state.checks.some((check) => !check.passed && !check.failedOnBase);
    this.throwIfStopped();
    const pr = await scm.openPullRequest(repo.slug, {
      head: branch,
      base: this.state.baseBranch ?? "",
      title,
      body: renderPullRequestBody({
        taskId: this.task.id,
        prompt: this.task.prompt,
        repo,
        requester,
        state: this.state,
        skippedPaths: skipped,
      }),
      draft,
    });

    this.state.pullRequest = {
      number: pr.number,
      url: pr.url,
      branch,
      baseBranch: this.state.baseBranch ?? "",
      owned: true,
    };
    this.throwIfStopped();
    // Requester as reviewer when the provider allows it; otherwise unassigned.
    let reviewerRequested: string | null = null;
    const login = requester.scmLogins[repo.scmProvider];
    if (!login) {
      await this.log(
        `No ${repo.scmProvider} login is known for the requester; the pull request is unassigned.`,
      );
    } else {
      const outcome = await scm.requestReviewers(repo.slug, pr.number, [login]);
      if (outcome.requested.includes(login)) {
        reviewerRequested = login;
      } else {
        const why =
          outcome.skipped.find((entry) => entry.login === login)?.reason ?? "not eligible";
        await this.log(
          `Could not request ${login} as reviewer (${why}); the pull request is unassigned.`,
        );
      }
    }

    await this.discuss(repo, scm, pr.number, {
      commitSha: pushed.commitSha,
      headSha: pushed.commitSha,
      answer: false,
      baseBranch: this.state.baseBranch ?? "",
    });
    await this.emit("pr.opened", {
      url: pr.url,
      number: pr.number,
      branch,
      draft,
      reviewerRequested,
    });
    await this.complete({
      kind: "pull_request",
      url: pr.url,
      number: pr.number,
      branch,
      draft,
      reviewerRequested,
    });
  }

  // -------------------------------------------------------------------------
  // pull request threads
  // -------------------------------------------------------------------------

  /** The ticket the requester named, found once and then kept. */
  private ticket(): string | null {
    if (this.state.ticket === null) {
      this.state.ticket = findTicket(
        [this.task.prompt, ...this.state.followUps.map((entry) => entry.text)],
        this.deps.config.ticketPattern,
      );
    }
    return this.state.ticket;
  }

  /**
   * `name`, or `name-2`, `name-3` ... when another branch already has it: a
   * branch the factory creates is moved on every publish, so it must be its own.
   */
  private async freeBranchName(scm: ScmProvider, slug: string, name: string): Promise<string> {
    for (let attempt = 1; attempt <= 20; attempt++) {
      const candidate = attempt === 1 ? name : `${name}-${attempt}`;
      if ((await scm.getBranchHead(slug, candidate)) === null) return candidate;
    }
    return `${name}-${this.task.id.slice(0, 8)}`;
  }

  /**
   * At the start of a turn on a pull request: post the requester's follow-up as a
   * thread of its own, then read every comment people added since the last turn,
   * for the author to act on and answer.
   */
  private async readThreads(): Promise<void> {
    const threads = this.state.threads;
    if (threads.inboxTurn === this.state.turn) return;
    threads.inboxTurn = this.state.turn;
    threads.inbox = [];
    // Clear prior reply targets without reading or advancing the discussion
    // cursor for a conflict or pipeline fix.
    if (this.reviewRequest?.check) {
      await this.save({});
      return;
    }
    const target = this.state.pullRequest;
    const repo = await this.repo();
    const scm = this.scm(repo);
    const number = target?.number ?? null;
    const review = this.reviewRequest;
    if (number === null || !scm.threads || !scm.opensPullRequests) {
      if (review) throw new PipelineFailure("Cannot read the selected merge request feedback.");
      await this.save({});
      return;
    }
    const api = scm.threads;
    const turn = this.state.turn;

    const followUp = this.state.followUps.find((entry) => entry.turn === turn);
    if (!review && followUp && threads.request?.turn !== turn && scm.canWrite && !repo.readOnly) {
      const requester = await this.requester();
      await this.bestEffort("post the request on the pull request", async () => {
        const posted = await api.start(repo.slug, number, {
          body: renderRequestNote({ requester, text: followUp.text, turn }),
        });
        threads.request = { turn, threadId: posted.threadId };
      });
    }

    let all;
    try {
      all = await api.list(repo.slug, number);
    } catch (error) {
      if (review) throw new PipelineFailure("Could not read the selected merge request feedback.");
      await this.log(
        `Could not read the comments on pull request #${number}: ${errorMessage(error)}`,
      );
      await this.save({});
      return;
    }
    const inbox: InboxThread[] = [];
    let newest = threads.lastNoteId;
    for (const thread of all) {
      const notes = thread.notes.filter((note) => !note.system);
      // Do not pick up unrelated feedback that arrived after the click, or
      // advance the cursor past it. A newer reply can also supersede a request.
      if (review && !review.noteIds.includes(notes.at(-1)?.id ?? -1)) continue;
      for (const note of notes) newest = Math.max(newest, note.id);
      const fresh = notes.filter((note) => note.id > threads.lastNoteId && !isOwnNote(note.body));
      if (fresh.length === 0 || thread.resolved) continue;
      inbox.push({
        label: `T${inbox.length + 1}`,
        threadId: thread.id,
        ours: notes[0] ? isOwnNote(notes[0].body) : false,
        path: thread.position?.path ?? null,
        line: thread.position?.line ?? null,
        // The start of the thread for context, and everything new.
        notes: notes.slice(-12).map((note) => ({
          author: note.author,
          body: truncateMiddle(note.body.replace(NOTE_MARKER, "").trim(), 4_000),
          ours: isOwnNote(note.body),
        })),
      });
      if (inbox.length >= 30) break;
    }
    if (review && !inbox.length) {
      throw new PipelineFailure("The selected review feedback has changed or been resolved.");
    }
    threads.inbox = inbox;
    threads.lastNoteId = newest;
    if (inbox.length > 0) {
      await this.log(
        `Read ${inbox.length} comment thread(s) with something new from pull request #${number}.`,
      );
    }
    await this.save({});
  }

  /**
   * Everything a turn says on its pull request, after its code is published:
   * the answer to the turn's request, replies to the comments the author was
   * given, the requester's decisions as threads on their lines, and review
   * findings left open. Each part is best effort: the code is already published.
   */
  private async discuss(
    repo: Repo,
    scm: ScmProvider,
    number: number,
    input: {
      /** The commit this turn added, or null when it changed no files. */
      commitSha: string | null;
      /** The branch head to place line comments on; looked up when null. */
      headSha: string | null;
      /** False for the turn that opened the pull request: its description is the answer. */
      answer: boolean;
      baseBranch: string;
    },
  ): Promise<void> {
    const threads = this.state.threads;
    const turn = this.state.turn;
    const api = scm.threads;
    const requester = await this.requester();

    if (input.answer) {
      const request = api && threads.request?.turn === turn ? threads.request : null;
      const body = renderTurnComment({
        taskId: this.task.id,
        prompt: this.task.prompt,
        requester,
        state: this.state,
        commitSha: input.commitSha,
        baseBranch: input.baseBranch,
        inThread: request !== null,
      });
      await this.bestEffort("answer on the pull request", async () => {
        if (api && request) await api.reply(repo.slug, number, request.threadId, body);
        else await scm.commentOnPullRequest(repo.slug, number, body);
      });
    }
    await this.logApproval();
    if (!api) return;

    const author = this.state.author;
    for (const reply of author?.threadReplies ?? []) {
      const label = reply.thread.replace(/^\[|\]$/g, "").toUpperCase();
      const thread = threads.inbox.find((entry) => entry.label === label);
      if (!thread || !reply.reply.trim()) continue;
      await this.bestEffort(`reply to comment thread ${label}`, async () => {
        await api.reply(
          repo.slug,
          number,
          thread.threadId,
          renderThreadReply(reply.reply, reply.done),
        );
        // Threads people started are theirs to resolve; the factory's own are not left hanging.
        if (reply.done && thread.ours) await api.resolve(repo.slug, number, thread.threadId);
      });
    }
    if (author) author.threadReplies = [];

    let headSha = input.headSha;
    const place = async (
      file: string | null,
      line: number | null,
    ): Promise<{ path: string; line: number; headSha: string } | undefined> => {
      if (!file || !line) return undefined;
      headSha ??= await scm.getBranchHead(repo.slug, this.state.pullRequest?.branch ?? "");
      return headSha ? { path: file, line, headSha } : undefined;
    };

    if (threads.questionsTurn !== turn) {
      threads.questionsTurn = turn;
      for (const question of author?.questions ?? []) {
        await this.bestEffort("ask a question on the pull request", async () => {
          const position = await place(question.file, question.line);
          await api.start(repo.slug, number, {
            body: renderQuestionNote(question),
            ...(position ? { position } : {}),
          });
        });
      }
    }

    const left = this.state.findings.filter(
      (finding) =>
        (finding.status === "open" ||
          finding.status === "fix_ordered" ||
          finding.status === "accepted_by_user") &&
        !threads.findingsPosted.includes(finding.id),
    );
    for (const finding of left) {
      threads.findingsPosted.push(finding.id);
      await this.bestEffort(`post finding ${finding.id} on the pull request`, async () => {
        const position = await place(finding.file, finding.line);
        await api.start(repo.slug, number, {
          body: renderFindingNote(finding),
          ...(position ? { position } : {}),
        });
      });
    }
    await this.save({});
  }

  /** Whether the reviewer agent would let the change merge unread, for the record. */
  private async logApproval(): Promise<void> {
    const approval = assessApproval(this.state, { thisTurn: true });
    const agent = approval.agent;
    await this.log(
      [
        agent
          ? `Approval: the reviewer agent recommends ${agent.recommendation === "auto_approve" ? "auto-approve" : "human review"} (risk ${agent.risk}). ${agent.reason.trim()}`
          : "Approval: no review ran this turn.",
        approval.holds.length > 0 ? `Held for a human: ${approval.holds.join("; ")}.` : "",
      ]
        .filter(Boolean)
        .join(" "),
      {
        kind: "approval",
        turn: this.state.turn,
        agentRecommendation: agent?.recommendation ?? null,
        agentRisk: agent?.risk ?? null,
        holds: approval.holds,
        verdict: approval.verdict,
      },
    );
  }

  // -------------------------------------------------------------------------
  // workspace
  // -------------------------------------------------------------------------

  /** Where there is no draft pull request to say it: the branch has failing checks. */
  private async noteFailingChecks(branch: string): Promise<void> {
    const failing = this.state.checks.filter((check) => !check.passed && !check.failedOnBase);
    if (failing.length === 0) return;
    await this.log(
      `Branch ${branch} was pushed although these checks still fail on it: ${failing.map((check) => check.command).join(", ")}.`,
    );
  }

  /**
   * A sandbox with the repository checked out at `baseSha`, in the environment the
   * repository asks for (see environment.ts). The catalog's image, when set, wins.
   */
  private async createSandbox(
    catalogImage: string | undefined,
    access: CloneAccess,
    baseSha: string,
  ): Promise<Sandbox> {
    const labels = { [TASK_LABEL]: this.task.id };
    const open = async (image: string): Promise<Sandbox> => {
      this.throwIfStopped();
      const key = JSON.stringify([
        this.task.id,
        this.task.requesterId,
        this.task.repoId,
        access.url,
        image,
      ]);
      const monitor = (raw: Sandbox) =>
        monitorSandbox(raw, {
          signal: this.commands.signal,
          // Live CPU and memory while a long command runs, so a slow task says why.
          report: (stats) => this.log(describeStats(stats), { kind: "sandbox.stats", ...stats }),
        });
      const retained = await this.deps.warmWorkspace?.take(key);
      if (retained) {
        const sandbox = monitor(retained.sandbox);
        try {
          await refreshWorkspace(
            sandbox,
            access,
            baseSha,
            retained.baseSha !== baseSha || Boolean(this.state.pullRequest),
          );
          this.reusedWorkspace = true;
          this.sandbox = sandbox;
          this.reusable = { key, raw: retained.sandbox, baseSha };
          return sandbox;
        } catch {
          await sandbox.destroy().catch(() => undefined);
          this.throwIfStopped();
          await this.log("Could not refresh the warm workspace. Creating a fresh one.");
        }
      }
      const raw = await this.deps.sandboxes.create({ image, labels });
      const sandbox = monitor(raw);
      this.sandbox = sandbox;
      try {
        if (!(await ensureGit(sandbox))) {
          throw new WorkspaceError(`The image ${image} has no git, and it could not be installed.`);
        }
        await cloneRepository(sandbox, access, baseSha);
        await this.checkAgentCli(sandbox, image);
        if (this.deps.warmWorkspace) this.reusable = { key, raw, baseSha };
      } catch (error) {
        this.sandbox = null;
        await sandbox.destroy().catch(() => undefined);
        throw error;
      }
      return sandbox;
    };

    if (catalogImage) {
      this.state.environment ??= { source: "catalog", image: catalogImage, notes: [] };
      return open(catalogImage);
    }

    if (this.deps.cli || this.deps.sandboxes.ignoresImages) {
      // The agent CLI is part of the image, so the image is this deployment's to
      // choose: an environment the repository declares would not have the agent.
      // And where there are no images, a declared one would only cost a second clone.
      this.state.environment ??= { source: "default", notes: [] };
      return open(this.deps.config.sandboxImage);
    }

    // Start in the default image: the repository's own files say whether to stay.
    const first = await open(this.deps.config.sandboxImage);
    const fresh = this.state.environment === null;
    const plan = (this.state.environment ??= await resolveEnvironment(first));
    if (fresh) for (const note of plan.notes) await this.log(`Environment: ${note}`);
    if (!plan.image) return first;

    this.sandbox = null;
    delete this.reusable;
    await first.destroy().catch(() => undefined);
    try {
      return await open(plan.image);
    } catch (error) {
      await this.log(
        `Environment: the image ${plan.image} could not be used: ${errorMessage(error)}. Falling back to the default image, where the checks may not have the tools they need.`,
      );
      return open(this.deps.config.sandboxImage);
    }
  }

  /** With the CLI engine: fail now, and clearly, in an image that lacks the agent. */
  private async checkAgentCli(sandbox: Sandbox, image: string): Promise<void> {
    const cli = this.deps.cli;
    if (!cli?.check) return;
    const check = await sandbox.exec(cli.check, { env: cli.env, timeoutMs: 60_000 });
    if (check.exitCode === 0) return;
    throw new PipelineFailure(
      `The sandbox image ${image} cannot run ${cli.name}: \`${cli.check}\` exited with ${check.exitCode}${check.stderr.trim() ? ` (${check.stderr.trim().slice(-300)})` : ""}. Build the agent image with \`pnpm sandbox:build\`, or point AF_SANDBOX_IMAGE at an image that has the agent installed.`,
    );
  }

  /** Create the sandbox on first use and bring it to the latest checkpoint. */
  private async ensureWorkspace(): Promise<Sandbox> {
    if (this.sandbox) return this.sandbox;
    const repo = await this.repo();
    const tla = await this.tla();
    const scm = this.scm(repo);

    if (!this.state.baseSha) {
      await this.refreshTarget(repo, scm);
      // Pin the base commit once per turn, so every later sandbox starts from the
      // same tree. A pull request brings its own base branch.
      const baseBranch =
        this.state.pullRequest?.baseBranch ??
        this.task.options.baseBranch ??
        repo.defaultBranch ??
        (await scm.getRepo(repo.slug)).defaultBranch;
      const head = await scm.getBranchHead(repo.slug, baseBranch);
      if (!head) {
        throw new PipelineFailure(`${repo.slug} has no branch named ${baseBranch}.`);
      }
      this.state.baseBranch = baseBranch;
      this.state.baseSha = head;
      await this.save({});
    }
    const baseSha = this.state.baseSha;

    await this.emit("step.started", {
      step: "workspace",
      repo: repo.slug,
      base: baseSha.slice(0, 12),
    });
    const creating = Date.now();
    const sandbox = await this.createSandbox(
      repo.sandboxImage ?? tla.settings.sandboxImage,
      await scm.getCloneAccess(repo.slug),
      baseSha,
    );
    this.state.timing.sandbox += Date.now() - creating;
    const ready = this.reusedWorkspace
      ? "Warm workspace refreshed"
      : "Sandbox ready, repository cloned";
    await this.log(`${ready} (${seconds(Date.now() - creating)}).`);

    // Plan the checks from the base commit: a change cannot edit its own gate.
    this.state.plan ??= await planVerification(sandbox, repo);
    const plan = this.state.plan;

    if (plan.setup.length > 0) {
      await this.emit("step.started", { step: "setup", commands: plan.setup });
      await this.log(`Running setup: ${inlineCode(plan.setup.join(" && "))}`);
    }
    const setup = await runSetup(sandbox, plan.setup, this.deps.config.verifyTimeoutMs);
    if (setup.length > 0) {
      const setupMs = setup.reduce((sum, result) => sum + result.durationMs, 0);
      this.state.timing.setup += setupMs;
      await this.log(`Setup took ${seconds(setupMs)}.`);
    }
    const failedSetup = setup.find((result) => result.exitCode !== 0);
    if (failedSetup) {
      await this.log(
        `Setup command failed (exit ${failedSetup.exitCode}): ${failedSetup.command}\n${failedSetup.outputTail.slice(-1500)}`,
      );
    }

    if (this.state.baseline === null) {
      // Lazily, the base commit is only checked for what fails on the change: see verify().
      this.state.baseline =
        this.deps.config.baseline === "eager" ? await this.runBaseline(sandbox, plan.verify) : [];
    }

    // Drop whatever setup and the baseline run left behind, then restore the work.
    // A checkpoint counts only if it was taken in this turn, on this base.
    const checkpoint = await this.deps.store.loadCheckpoint(this.task.id);
    const resumable =
      checkpoint !== null &&
      checkpoint.baseSha === baseSha &&
      this.state.checkpointTurn === this.state.turn;
    await restoreWorkspace(sandbox, baseSha, "");

    let patch = resumable ? checkpoint.patch : "";
    const target = this.state.pullRequest;
    const seed = this.state.continuation;
    if (target && seed && resumable) {
      // Resuming in a fresh sandbox: redo the merge the turn started from (it is
      // deterministic) to know that starting point again, then put the work back.
      const merge = await mergeIntoWorkspace(sandbox, baseSha, seed.headSha);
      this.seedTree = merge?.tree ?? null;
      await restoreWorkspace(sandbox, baseSha, patch);
      this.checkpointRestored = true;
    } else if (target) {
      patch = await this.seedFromBranch(sandbox, baseSha, target);
    } else {
      this.checkpointRestored = resumable;
      this.state.continuation = null;
      if (!resumable) {
        // Whatever an earlier turn left in the checkpoint is published or obsolete.
        if (checkpoint) await this.deps.store.saveCheckpoint(this.task.id, { baseSha, patch: "" });
        this.state.checkpointTurn = this.state.turn;
      }
      await applyPatch(sandbox, patch);
    }

    await this.save({});
    await this.emit("step.finished", {
      step: "workspace",
      checks: plan.verify,
      checksFrom: plan.source,
      resumed: resumable && patch.trim().length > 0,
      branch: this.state.pullRequest?.branch ?? null,
    });
    return sandbox;
  }

  /**
   * A turn on an existing pull request first makes sure it is still there to be
   * updated. If it was merged or closed in the meantime, the turn starts a new
   * branch and pull request instead.
   */
  private async refreshTarget(repo: Repo, scm: ScmProvider): Promise<void> {
    const target = this.state.pullRequest;
    if (this.reviewRequest && (!target?.number || target.url !== this.reviewRequest.url)) {
      throw new PipelineFailure("The selected merge request is no longer the task's target.");
    }
    if (!target) return;
    if (target.number === null) {
      // A branch without a pull request: it is there to continue on, or it is not.
      if (await scm.getBranchHead(repo.slug, target.branch)) return;
      await this.log(
        `Branch ${target.branch} no longer exists on the remote, so this turn starts a new branch.`,
      );
      this.dropTarget();
      return;
    }
    const info = await scm.getPullRequest(repo.slug, target.number);
    if (
      this.reviewRequest &&
      (!info?.sameRepo || info.state !== "open" || info.url !== this.reviewRequest.url)
    ) {
      throw new PipelineFailure("The reviewed merge request is no longer open for updates.");
    }
    if (info?.state === "open" && info.sameRepo) {
      const check = this.reviewRequest?.check;
      if (check && (info.headSha !== check.headSha || info.baseBranch !== check.baseBranch)) {
        throw new PipelineFailure("The merge request changed since GitLab reported this issue.");
      }
      target.branch = info.headBranch;
      target.baseBranch = info.baseBranch;
      return;
    }
    const why = !info
      ? "no longer exists"
      : info.state === "open"
        ? "now comes from a fork"
        : `is ${info.state}`;
    await this.log(
      `Pull request #${target.number} ${why}, so this turn starts a new branch and pull request.`,
    );
    this.dropTarget();
  }

  private dropTarget(): void {
    this.state.pullRequest = null;
    this.state.continuation = null;
    this.state.branch = null;
  }

  /**
   * Start the turn from the branch as it is published: the base with the branch
   * merged in. Returns the resulting patch, which is also the turn's first
   * checkpoint.
   */
  private async seedFromBranch(
    sandbox: Sandbox,
    baseSha: string,
    target: PullRequestTarget,
  ): Promise<string> {
    const merge = await mergeIntoWorkspace(
      sandbox,
      baseSha,
      `refs/remotes/origin/${target.branch}`,
    );
    if (!merge) {
      if (this.reviewRequest) throw new PipelineFailure("The reviewed branch no longer exists.");
      await this.log(
        `Branch ${target.branch} no longer exists, so this turn starts a new branch${target.number === null ? "" : " and pull request"}.`,
      );
      this.dropTarget();
      await this.deps.store.saveCheckpoint(this.task.id, { baseSha, patch: "" });
      this.state.checkpointTurn = this.state.turn;
      return "";
    }
    const check = this.reviewRequest?.check;
    if (check && merge.headSha !== check.headSha) {
      throw new PipelineFailure("The branch changed since GitLab reported this issue.");
    }
    if (check?.kind === "conflict" && !merge.conflicts.length) {
      throw new PipelineFailure("The merge no longer has conflicts. No update was published.");
    }
    const patch = await captureDiff(sandbox, baseSha);
    await this.deps.store.saveCheckpoint(this.task.id, { baseSha, patch });
    this.state.checkpointTurn = this.state.turn;
    this.state.continuation = {
      headSha: merge.headSha,
      mergedBase: merge.mergedBase,
      conflicts: merge.conflicts,
      seedHash: sha256(patch),
    };
    this.seedTree = merge.tree;

    const base = this.state.baseBranch ?? "the base branch";
    const merged = !merge.mergedBase
      ? `It is up to date with ${base}.`
      : merge.conflicts.length === 0
        ? `${base} has moved and was merged in without conflicts.`
        : `${base} has moved; merging it in left conflicts for the author to resolve in: ${merge.conflicts.join(", ")}.`;
    await this.log(
      `Continuing on branch ${target.branch}${target.number === null ? "" : ` (pull request #${target.number})`}. ${merged}`,
    );
    return patch;
  }

  // -------------------------------------------------------------------------
  // helpers
  // -------------------------------------------------------------------------

  private throwIfStopped(): void {
    if (this.signal?.aborted) throw new AgentError("aborted", "The run was stopped.");
  }

  private requireBaseSha(): string {
    if (!this.state.baseSha) throw new Error("The base commit has not been pinned yet.");
    return this.state.baseSha;
  }

  private async repo(): Promise<Repo> {
    if (this.repoCache) return this.repoCache;
    if (!this.task.repoId) throw new Error("The task has no repository yet.");
    const repo = await this.deps.store.getRepo(this.task.repoId);
    if (!repo) throw new PipelineFailure("The task's repository is no longer in the catalog.");
    this.repoCache = repo;
    return repo;
  }

  private async tla(): Promise<Tla> {
    if (this.tlaCache) return this.tlaCache;
    const repo = await this.repo();
    const tla = await this.deps.store.getTla(repo.tlaId);
    if (!tla) throw new PipelineFailure("The task's TLA is no longer in the catalog.");
    this.tlaCache = tla;
    return tla;
  }

  private async requester(): Promise<User> {
    const user = await this.deps.store.getUser(this.task.requesterId);
    if (!user) throw new PipelineFailure("The requester no longer exists.");
    return user;
  }

  private scm(repo: Repo): ScmProvider {
    return this.deps.scm.get(repo.scmProvider);
  }

  private models(): ModelRegistry {
    if (this.deps.models) return this.deps.models;
    throw new Error("No model provider is configured for the in-process agent loop.");
  }

  private addUsage(usage: ModelUsage): void {
    this.state.usage.inputTokens += usage.inputTokens;
    this.state.usage.outputTokens += usage.outputTokens;
    this.state.usage.cachedInputTokens += usage.cachedInputTokens;
  }

  /** Say where an agent's run went: thinking, or waiting for commands it ran. */
  private async addAgentTiming(
    role: AgentRole,
    run: { timing: AgentTiming; turns: number; usage: ModelUsage },
  ): Promise<void> {
    const { totalMs, modelMs, toolMs, toolCalls } = run.timing;
    this.state.timing.model += modelMs;
    this.state.timing.agentTools += toolMs;
    await this.log(
      `The ${role} took ${seconds(totalMs)}: ${seconds(modelMs)} in ${run.turns} model calls (${run.usage.outputTokens} output tokens), ${seconds(toolMs)} in ${toolCalls} tool calls.`,
      { kind: "agent.timing", role, ...run.timing, turns: run.turns, usage: run.usage },
    );
  }

  /** One line for the end of a turn: what the wall-clock time was spent on. */
  private async logTiming(): Promise<void> {
    const timing = this.state.timing;
    const total = Object.values(timing).reduce((sum, ms) => sum + ms, 0);
    if (total === 0) return;
    const parts: [string, number][] = [
      ["model", timing.model],
      ["commands the agents ran", timing.agentTools],
      ["pipeline checks", timing.verify],
      ["base-commit checks", timing.baseline],
      ["setup", timing.setup],
      [this.reusedWorkspace ? "workspace refresh" : "sandbox and clone", timing.sandbox],
    ];
    await this.log(
      `Time this turn: ${parts
        .filter(([, ms]) => ms > 0)
        .map(([name, ms]) => `${name} ${seconds(ms)} (${Math.round((ms / total) * 100)}%)`)
        .join(", ")}.`,
      { kind: "task.timing", ...timing },
    );
  }

  /** Persist state, plus any task fields that change with it. */
  private async save(patch: {
    phase?: Task["phase"];
    title?: string;
    tlaId?: string;
    repoId?: string;
  }): Promise<void> {
    this.task = await this.deps.store.updateTask(this.task.id, { ...patch, state: this.state });
    if (patch.phase)
      await this.emit("task.status", { status: this.task.status, phase: patch.phase });
  }

  private async ask(
    kind: InputKind,
    request: { question: string; options: InputOption[]; details: unknown },
  ): Promise<void> {
    this.throwIfStopped();
    await this.deps.store.requestInput(this.task.id, { kind, ...request });
  }

  /** The task's result while it works on `target`, keeping what is known about it. */
  private targetResult(target: PullRequestTarget): TaskResult {
    const previous = this.task.result;
    if (target.number === null) {
      if (previous?.kind === "branch" && previous.branch === target.branch) return previous;
      return {
        kind: "branch",
        branch: target.branch,
        commit: this.state.continuation?.headSha ?? "",
        url: target.url || null,
      };
    }
    if (previous?.kind === "pull_request" && previous.number === target.number) return previous;
    return {
      kind: "pull_request",
      url: target.url,
      number: target.number,
      branch: target.branch,
      draft: false,
      reviewerRequested: null,
    };
  }

  /** Run a step whose failure should be reported but must not fail the task. */
  private async bestEffort(what: string, action: () => Promise<void>): Promise<void> {
    this.throwIfStopped();
    try {
      await action();
    } catch (error) {
      await this.log(`Could not ${what}: ${errorMessage(error)}`);
    }
  }

  private async complete(result: TaskResult, outcome = describeResult(result)): Promise<void> {
    this.throwIfStopped();
    await this.logTiming();
    const summary = this.state.author?.summary ?? "";
    this.state.history = this.state.history.filter((entry) => entry.turn !== this.state.turn);
    this.state.history.push({
      turn: this.state.turn,
      title: this.state.author?.title ?? this.task.title,
      summary,
      outcome,
    });
    this.task = await this.deps.store.updateTask(this.task.id, {
      status: "completed",
      phase: "done",
      result,
      state: this.state,
    });
    if (this.task.status === "cancelled") return;
    // `summary` is the author's reply to the requester for this turn.
    await this.emit("task.completed", {
      result,
      usage: this.state.usage,
      turn: this.state.turn,
      summary,
    });
  }

  private async finishCancelled(reason: string): Promise<void> {
    this.task = await this.deps.store.updateTask(this.task.id, {
      status: "cancelled",
      state: this.state,
    });
    await this.emit("task.cancelled", { reason });
  }

  private async emit(type: TaskEventType, payload: Record<string, unknown>): Promise<void> {
    await this.deps.store.appendEvent(this.task.id, type, payload);
  }

  /** `extra` adds structured fields beside the message, for clients that read them. */
  private async log(message: string, extra: Record<string, unknown> = {}): Promise<void> {
    await this.emit("task.log", { ...extra, message });
  }

  private async onAgentEvent(event: AgentEvent): Promise<void> {
    const role: AgentRole = event.role;
    if (event.type === "message") {
      let text = event.text;
      if (role === "author" && this.needsOpeningTitle()) {
        const opening = /^TASK_TITLE:[ \t]*([^\r\n]+)/i.exec(text);
        if (opening) {
          const title = taskTitle(opening[1]!, this.ticket());
          if (title) {
            this.state.hasOpeningTitle = true;
            await this.save({ title });
            text = text.slice(opening[0].length).trimStart();
          }
        }
      }
      if (text) await this.emit("agent.message", { role, text: text.slice(0, 4000) });
    } else if (event.type === "tool") {
      await this.emit("agent.tool", {
        role,
        tool: event.tool,
        summary: event.summary,
        ...(event.stepIndex !== undefined && { stepIndex: event.stepIndex }),
      });
    } else {
      // The same event type as the call, so clients that predate results still read
      // it: they show `summary`. Newer ones use `phase` and the fields beside it.
      const exit = /^exit code: (-?\d+)/.exec(event.output);
      const timedOut = /^exit code: -?\d+ \(timed out/.test(event.output);
      const status = timedOut
        ? "timed out"
        : exit
          ? `exit ${exit[1]}`
          : event.isError
            ? "error"
            : "ok";
      await this.emit("agent.tool", {
        role,
        tool: event.tool,
        phase: "finished",
        ...(event.stepIndex !== undefined && { stepIndex: event.stepIndex }),
        summary: `-> ${status} in ${seconds(event.durationMs)}`,
        durationMs: event.durationMs,
        isError: event.isError,
        exitCode: exit ? Number(exit[1]) : null,
        timedOut,
        outputTail: event.output.slice(-TOOL_OUTPUT_TAIL),
      });
    }
  }
}

/** Characters of each tool call's output kept in its event, from the end. */
const TOOL_OUTPUT_TAIL = 3000;

function seconds(ms: number): string {
  return ms < 10_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 1000)}s`;
}

function describeResult(result: TaskResult | null): string {
  switch (result?.kind) {
    case "pull_request":
      return `opened pull request #${result.number}`;
    case "branch":
      return `pushed branch ${result.branch}`;
    case "patch":
      return "produced a patch, no pull request";
    case "no_changes":
      return "changed nothing";
    default:
      return "no result";
  }
}

/** A command as markdown inline code: the activity shows log lines as markdown. */
function inlineCode(command: string): string {
  const longest = Math.max(0, ...(command.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const pad = command.startsWith("`") || command.endsWith("`") ? " " : "";
  return `${fence}${pad}${command}${pad}${fence}`;
}

// ---------------------------------------------------------------------------
// Pull request targets
// ---------------------------------------------------------------------------

/** A pull request named outright: its URL, "PR #12", "pull request 12". */
export function findPullRequestNumber(text: string): number | undefined {
  const match =
    /\/(?:merge_requests|pull)\/(\d+)\b/.exec(text) ??
    /\b(?:pr|pull[ -]request|merge[ -]request)\s*#?\s*(\d+)\b/i.exec(text);
  const number = match?.[1] ? Number(match[1]) : undefined;
  return number && Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

/**
 * Whether the text speaks of a pull request that already exists ("the open PR",
 * "my pull request") rather than one to be opened. A cheap guess, which is why
 * the requester confirms it.
 */
export function refersToExistingPullRequest(text: string): boolean {
  return /\b(?:the|that|this|my|our|your|existing|same)\s+(?:[\w-]+\s+){0,2}(?:prs?|pull[ -]requests?)\b/i.test(
    text,
  );
}

export const NEW_PULL_REQUEST_OPTION = "new";

export interface PullRequestConfirmationDetails {
  note: string;
  candidates: { option: string; number: number; title: string; branch: string }[];
}

export function buildPullRequestConfirmation(
  open: readonly PullRequestInfo[],
  note: string,
): { question: string; options: InputOption[]; details: PullRequestConfirmationDetails } {
  const options: InputOption[] = [
    ...open.map((pr) => ({
      id: `pr-${pr.number}`,
      label: `#${pr.number} ${pr.title}`,
      description: `${pr.headBranch} → ${pr.baseBranch}${pr.draft ? ", draft" : ""}`,
    })),
    {
      id: NEW_PULL_REQUEST_OPTION,
      label: "Start a new pull request",
      description: "Leave the open ones alone",
    },
  ];
  const question = [
    note,
    "Should this update an open pull request?",
    ...options.map(
      (option, index) => `  ${index + 1}. ${option.label}  (${option.description ?? ""})`,
    ),
    "Reply with a number from the list, or with a pull request number such as #12.",
  ]
    .filter(Boolean)
    .join("\n");
  return {
    question,
    options,
    details: {
      note,
      candidates: open.map((pr) => ({
        option: `pr-${pr.number}`,
        number: pr.number,
        title: pr.title,
        branch: pr.headBranch,
      })),
    },
  };
}

/** `"new"`, a pull request number, or null when the answer names neither. */
function readPullRequestChoice(answer: InputAnswer): number | "new" | null {
  const raw = (answer.choice ?? answer.text ?? "").trim().toLowerCase();
  if (raw === NEW_PULL_REQUEST_OPTION) return "new";
  const match = /^(?:pr-|#|pr\s*#?)?(\d+)$/.exec(raw);
  const number = match?.[1] ? Number(match[1]) : null;
  return number && Number.isSafeInteger(number) && number > 0 ? number : null;
}

export { label as repoLabel };
