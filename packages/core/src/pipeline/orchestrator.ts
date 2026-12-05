/**
 * The task pipeline: a resumable state machine in the style of Stripe's
 * "blueprints". Deterministic steps (clone, checks, checkpoint, publish) are code;
 * only implementing and reviewing are agent steps.
 *
 *   resolve ──▶ implement ──▶ review ──▶ publish ──▶ done
 *      │            ▲            │
 *      ▼            └── revise ──┤
 *   ask user                     ▼
 *                            ask user (escalation)
 *
 * Every step ends by persisting the task's phase and state, and the workspace is
 * checkpointed as base commit + patch. So a run can stop at any point (waiting for
 * a person, a worker crash) and any worker can resume it in a fresh sandbox.
 */

import { runAgent, AgentError, errorMessage, type AgentEvent } from "../agent/loop";
import { authorTools, reviewerTools, toolSpec } from "../agent/tools";
import {
  applyRepoConfirmation,
  buildRepoConfirmation,
  label,
  resolveRepo,
  type Catalog,
  type Ranker,
  type RepoConfirmationDetails,
} from "../catalog/resolver";
import type { AgentRole, Repo, Task, TaskEventType, TaskResult, Tla, User } from "../domain";
import type { Effort, ModelProvider, ModelUsage } from "../ports/model";
import type { Sandbox, SandboxProvider } from "../ports/sandbox";
import type { ScmProvider, ScmRegistry } from "../ports/scm";
import type { PipelineStore } from "../ports/store";
import {
  AUTHOR_SYSTEM,
  REVIEWER_SYSTEM,
  buildAuthorPrompt,
  buildReviewerPrompt,
} from "../review/prompts";
import {
  applyAuthorResponses,
  applyReview,
  assess,
  buildEscalation,
  openFindings,
  resolveEscalation,
  syncVerifierFindings,
  type AuthorSubmission,
  type EscalationDetails,
  type ReviewSubmission,
} from "../review/protocol";
import { submitReview, submitWork } from "../review/tools";
import { z } from "zod";
import { renderPullRequestBody } from "./pr-body";
import { parseState, type PipelineState } from "./state";
import { planVerification, runChecks, runSetup } from "./verify";
import {
  applyPatch,
  captureDiff,
  cloneRepository,
  diffStat,
  listChanges,
  restoreWorkspace,
} from "./workspace";

export interface PipelineConfig {
  authorModel: string;
  reviewerModel: string;
  resolverModel: string;
  effort: Effort;
  maxReviewRounds: number;
  /** Author passes spent fixing failing checks before the reviewer sees the change. */
  maxCheckFixAttempts: number;
  authorMaxTurns: number;
  reviewerMaxTurns: number;
  verifyTimeoutMs: number;
  /** Run the checks on the base commit first, to tell new failures from old ones. */
  baselineVerify: boolean;
  branchPrefix: string;
  sandboxImage: string;
}

export interface PipelineDeps {
  store: PipelineStore;
  scm: ScmRegistry;
  model: ModelProvider;
  sandboxes: SandboxProvider;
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

/** A failure with a message meant for the requester. */
export class PipelineFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PipelineFailure";
  }
}

type Step = "continue" | "wait" | "cancelled";

export async function runTask(
  deps: PipelineDeps,
  taskId: string,
  options: { signal?: AbortSignal } = {},
): Promise<RunOutcome> {
  const task = await deps.store.getTask(taskId);
  if (!task) throw new Error(`Task ${taskId} does not exist.`);
  const run = new TaskRun(deps, task, options.signal);
  return run.execute();
}

class TaskRun {
  private state: PipelineState;
  private sandbox: Sandbox | null = null;
  private repoCache: Repo | null = null;
  private tlaCache: Tla | null = null;

  constructor(
    private readonly deps: PipelineDeps,
    private task: Task,
    private readonly signal: AbortSignal | undefined,
  ) {
    this.state = parseState(task.state);
  }

  async execute(): Promise<RunOutcome> {
    try {
      for (;;) {
        this.throwIfStopped();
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
            return "completed";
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
      const message =
        error instanceof PipelineFailure || error instanceof AgentError
          ? error.message
          : `Unexpected error: ${errorMessage(error)}`;
      await this.deps.store.updateTask(this.task.id, {
        status: "failed",
        error: message,
        state: this.state,
      });
      await this.emit("task.failed", { error: message, phase: this.task.phase });
      return "failed";
    } finally {
      await this.sandbox?.destroy().catch(() => undefined);
    }
  }

  // -------------------------------------------------------------------------
  // resolve
  // -------------------------------------------------------------------------

  private async resolve(): Promise<Step> {
    const catalog = await this.loadCatalog();
    const answered = await this.deps.store.latestAnswer(this.task.id, "repo_confirmation");

    if (answered && !this.state.consumedInputs.includes(answered.id)) {
      this.state.consumedInputs.push(answered.id);
      const details = answered.details as RepoConfirmationDetails;
      const repo = applyRepoConfirmation(details, answered.answer, catalog);
      if (repo) return this.adoptRepo(repo, "confirmed by the requester");

      const tried = answered.answer.text ?? answered.answer.choice ?? "";
      const again = await resolveRepo({ prompt: `${tried}\n${this.task.prompt}` }, catalog);
      const candidates = again.kind === "candidates" ? again.candidates : [];
      await this.save({});
      await this.ask(
        "repo_confirmation",
        buildRepoConfirmation(candidates, `"${tried}" does not match a repository you can use.`),
      );
      return "wait";
    }

    await this.emit("step.started", { step: "resolve" });
    const resolution = await resolveRepo(
      {
        prompt: this.task.prompt,
        tlaHint: this.task.options.tlaHint,
        repoHint: this.task.options.repoHint,
      },
      catalog,
      this.ranker(catalog),
    );
    if (resolution.kind === "none") throw new PipelineFailure(resolution.note);
    if (resolution.kind === "resolved") return this.adoptRepo(resolution.repo, resolution.reason);

    await this.save({});
    await this.ask(
      "repo_confirmation",
      buildRepoConfirmation(resolution.candidates, resolution.note),
    );
    return "wait";
  }

  private async adoptRepo(repo: Repo, reason: string): Promise<Step> {
    this.repoCache = repo;
    await this.emit("repo.resolved", {
      tla: repo.tlaKey,
      repo: repo.name,
      slug: repo.slug,
      reason,
    });
    await this.save({ tlaId: repo.tlaId, repoId: repo.id, phase: "implement" });
    return "continue";
  }

  private async loadCatalog(): Promise<Catalog> {
    const repos = await this.deps.store.listReposForUser(this.task.requesterId);
    const tlaNames = new Map<string, string>();
    for (const tlaId of new Set(repos.map((repo) => repo.tlaId))) {
      const tla = await this.deps.store.getTla(tlaId);
      if (tla) tlaNames.set(tla.key, tla.name);
    }
    return { repos, tlaNames };
  }

  /** Ask the model to rank candidate repos. Only used when the text is not explicit. */
  private ranker(catalog: Catalog): Ranker {
    const schema = z.object({
      candidates: z.array(z.object({ tla: z.string(), repo: z.string(), reason: z.string() })),
    });
    return async (prompt, repos) => {
      const listing = repos
        .map((repo) => {
          const tlaName = catalog.tlaNames.get(repo.tlaKey);
          const aliases =
            repo.aliases.length > 0 ? ` (also called: ${repo.aliases.join(", ")})` : "";
          return `- ${repo.tlaKey}/${repo.name}${aliases} [${tlaName ?? repo.tlaKey}]: ${repo.description || "no description"}`;
        })
        .join("\n");
      const run = await runAgent({
        role: "resolver",
        model: this.deps.model,
        modelName: this.deps.config.resolverModel,
        system:
          "You route engineering tasks to the repository they belong in. You are given a task and a catalog of repositories grouped by team (TLA). Pick the repositories most likely meant, best first, and say in a few words why. List at most four; list fewer if the others are implausible. Finish by calling rank_repositories.",
        prompt: `Task:\n<task>\n${prompt}\n</task>\n\nRepositories:\n${listing}`,
        tools: [],
        finish: {
          schema,
          spec: toolSpec(
            "rank_repositories",
            "Report the likely repositories, best first. `tla` and `repo` must be copied exactly from the catalog.",
            schema,
          ),
        },
        maxTurns: 2,
        effort: "low",
        ...(this.signal ? { signal: this.signal } : {}),
      });
      this.addUsage(run.usage);
      return run.result.candidates.flatMap((candidate, index) => {
        const repo = repos.find(
          (entry) =>
            entry.tlaKey.toLowerCase() === candidate.tla.toLowerCase() &&
            entry.name.toLowerCase() === candidate.repo.toLowerCase(),
        );
        return repo ? [{ repo, score: 100 - index, reason: candidate.reason }] : [];
      });
    };
  }

  // -------------------------------------------------------------------------
  // implement
  // -------------------------------------------------------------------------

  private async implement(): Promise<Step> {
    const repo = await this.repo();
    const tla = await this.tla();
    const sandbox = await this.ensureWorkspace();
    const baseSha = this.requireBaseSha();
    const plan = this.state.plan ?? { setup: [], verify: [], source: "none" as const };
    const directive = this.state.directive;

    await this.emit("step.started", {
      step: "implement",
      pass: this.state.authorPasses + 1,
      reason: directive.kind,
    });
    const open = openFindings(this.state.findings);
    const run = await runAgent<AuthorSubmission>({
      role: "author",
      model: this.deps.model,
      modelName: tla.settings.authorModel ?? this.deps.config.authorModel,
      system: AUTHOR_SYSTEM,
      prompt: buildAuthorPrompt({
        task: this.task.prompt,
        repo,
        baseBranch: this.state.baseBranch ?? "",
        baseSha,
        directive,
        verifyCommands: plan.verify,
        baseline: this.state.baseline ?? [],
        lastChecks: this.state.checks,
        open,
      }),
      tools: authorTools(sandbox),
      finish: submitWork,
      maxTurns: this.deps.config.authorMaxTurns,
      effort: this.deps.config.effort,
      onEvent: (event) => this.onAgentEvent(event),
      ...(this.signal ? { signal: this.signal } : {}),
    });
    this.addUsage(run.usage);
    const submission = run.result;

    this.state.author = {
      title: submission.title.trim().slice(0, 120) || this.task.title,
      summary: submission.summary,
      testing: submission.testing,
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
    await this.emit("step.finished", {
      step: "implement",
      title: this.state.author.title,
      summary: submission.summary,
      changed: patch.trim().length > 0,
    });

    if (patch.trim().length === 0) {
      await this.save({ title: this.state.author.title, phase: "publish" });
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
      await this.save({ title: this.state.author.title });
      return "continue";
    }

    this.state.fixAttempts = 0;
    await this.save({ title: this.state.author.title, phase: "review" });
    return "continue";
  }

  private async verify(
    sandbox: Sandbox,
    baseSha: string,
    patch: string,
    commands: readonly string[],
  ): Promise<void> {
    if (commands.length > 0) await this.emit("step.started", { step: "verify", commands });
    const checks = await runChecks(
      sandbox,
      commands,
      this.state.baseline,
      this.deps.config.verifyTimeoutMs,
    );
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
    const maxRounds =
      this.task.options.maxReviewRounds ??
      tla.settings.maxReviewRounds ??
      this.deps.config.maxReviewRounds;
    await this.emit("step.started", { step: "review", round, maxRounds, advisory });

    // The reviewer starts from nothing but the task, the diff and the evidence:
    // it never sees the author's conversation.
    const run = await runAgent<ReviewSubmission>({
      role: "reviewer",
      model: this.deps.model,
      modelName: tla.settings.reviewerModel ?? this.deps.config.reviewerModel,
      system: REVIEWER_SYSTEM,
      prompt: buildReviewerPrompt({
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
        open: openFindings(this.state.findings).filter((f) => f.raisedBy === "reviewer"),
        decisions: this.state.escalation?.decisions ?? [],
      }),
      tools: reviewerTools(sandbox),
      finish: submitReview,
      maxTurns: this.deps.config.reviewerMaxTurns,
      effort: this.deps.config.effort,
      onEvent: (event) => this.onAgentEvent(event),
      ...(this.signal ? { signal: this.signal } : {}),
    });
    this.addUsage(run.usage);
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
    await this.emit("review.round", {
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
    if (assessment.outcome === "revise") {
      this.state.directive = { kind: "revise" };
      this.state.fixAttempts = 0;
      await this.save({ phase: "implement" });
      return "continue";
    }

    await this.save({});
    await this.ask("escalation", buildEscalation(assessment.blocking, assessment.reason, round));
    return "wait";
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
    const checkpoint = await this.deps.store.loadCheckpoint(this.task.id);
    if (!checkpoint || checkpoint.patch.trim().length === 0) {
      await this.complete({
        kind: "no_changes",
        reason: this.state.author?.summary || "The author made no changes.",
      });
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

    const title = this.state.author?.title ?? this.task.title;
    if (!this.state.branch) {
      this.state.branch = branchName(this.deps.config.branchPrefix, this.task.id, title);
      await this.save({});
    }
    const branch = this.state.branch;
    await scm.publishBranch(repo.slug, {
      baseSha,
      branch,
      message: [
        title,
        "",
        this.state.author?.summary ?? "",
        "",
        `Agent-Factory-Task: ${this.task.id}`,
        `Requested-by: ${requester.displayName}`,
      ].join("\n"),
      changes,
    });

    // A change whose checks fail is still worth a human's eyes, but as a draft.
    const draft = this.state.checks.some((check) => !check.passed && !check.failedOnBase);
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
  // workspace
  // -------------------------------------------------------------------------

  /** Create the sandbox on first use and bring it to the latest checkpoint. */
  private async ensureWorkspace(): Promise<Sandbox> {
    if (this.sandbox) return this.sandbox;
    const repo = await this.repo();
    const tla = await this.tla();
    const scm = this.scm(repo);

    if (!this.state.baseSha) {
      // Pin the base commit once, so every later sandbox starts from the same tree.
      const baseBranch =
        this.task.options.baseBranch ??
        repo.defaultBranch ??
        (await scm.getRepo(repo.slug)).defaultBranch;
      this.state.baseBranch = baseBranch;
      this.state.baseSha = await scm.getBranchHead(repo.slug, baseBranch);
      await this.save({});
    }
    const baseSha = this.state.baseSha;

    await this.emit("step.started", {
      step: "workspace",
      repo: repo.slug,
      base: baseSha.slice(0, 12),
    });
    const sandbox = await this.deps.sandboxes.create({
      image: repo.sandboxImage ?? tla.settings.sandboxImage ?? this.deps.config.sandboxImage,
      labels: { "agent-factory.task": this.task.id },
    });
    this.sandbox = sandbox;
    await cloneRepository(sandbox, await scm.getCloneAccess(repo.slug), baseSha);

    // Plan the checks from the base commit: a change cannot edit its own gate.
    this.state.plan ??= await planVerification(sandbox, repo);
    const plan = this.state.plan;

    const setup = await runSetup(sandbox, plan.setup, this.deps.config.verifyTimeoutMs);
    const failedSetup = setup.find((result) => result.exitCode !== 0);
    if (failedSetup) {
      await this.log(
        `Setup command failed (exit ${failedSetup.exitCode}): ${failedSetup.command}\n${failedSetup.outputTail.slice(-1500)}`,
      );
    }

    if (this.state.baseline === null) {
      this.state.baseline = this.deps.config.baselineVerify
        ? await runChecks(sandbox, plan.verify, null, this.deps.config.verifyTimeoutMs)
        : [];
      const broken = this.state.baseline.filter((check) => !check.passed);
      if (broken.length > 0) {
        await this.log(
          `Already failing on the base commit, so not held against the change: ${broken.map((check) => check.command).join(", ")}`,
        );
      }
    }

    // Drop whatever setup and the baseline run left behind, then restore the work.
    const checkpoint = await this.deps.store.loadCheckpoint(this.task.id);
    const patch = checkpoint && checkpoint.baseSha === baseSha ? checkpoint.patch : "";
    await restoreWorkspace(sandbox, baseSha, "");
    await applyPatch(sandbox, patch);

    await this.save({});
    await this.emit("step.finished", {
      step: "workspace",
      checks: plan.verify,
      checksFrom: plan.source,
      resumed: patch.trim().length > 0,
    });
    return sandbox;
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

  private addUsage(usage: ModelUsage): void {
    this.state.usage.inputTokens += usage.inputTokens;
    this.state.usage.outputTokens += usage.outputTokens;
    this.state.usage.cachedInputTokens += usage.cachedInputTokens;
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
    kind: "repo_confirmation" | "escalation",
    request: {
      question: string;
      options: { id: string; label: string; description?: string }[];
      details: unknown;
    },
  ): Promise<void> {
    await this.deps.store.requestInput(this.task.id, { kind, ...request });
  }

  private async complete(result: TaskResult): Promise<void> {
    this.task = await this.deps.store.updateTask(this.task.id, {
      status: "completed",
      phase: "done",
      result,
      state: this.state,
    });
    await this.emit("task.completed", { result, usage: this.state.usage });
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

  private async log(message: string): Promise<void> {
    await this.emit("task.log", { message });
  }

  private async onAgentEvent(event: AgentEvent): Promise<void> {
    const role: AgentRole = event.role;
    if (event.type === "message") {
      await this.emit("agent.message", { role, text: event.text.slice(0, 4000) });
    } else {
      await this.emit("agent.tool", { role, tool: event.tool, summary: event.summary });
    }
  }
}

export function branchName(prefix: string, taskId: string, title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return `${prefix}${taskId.slice(0, 8)}${slug ? `-${slug}` : ""}`;
}

export { label as repoLabel };
