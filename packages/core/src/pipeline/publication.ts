import { createHash } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import { runAgent } from "../agent/loop";
import { sensitive } from "../agent/repository";
import { reviewerTools } from "../agent/tools";
import type { Publication, PublicationEvidence, PublicationProgress } from "../api-contract";
import type { ModelRegistry } from "../ports/model";
import type {
  PublicationClaim,
  PublicationTransport,
  PublicationUpdate,
} from "../ports/publication";
import {
  privateIsolation,
  PRIVATE_LABEL,
  TASK_LABEL,
  type SandboxProvider,
  type Sandbox,
  type PnpmBundle,
  type PnpmMirror,
  type PackageRegistry,
  type TestService,
} from "../ports/sandbox";
import type { ScmProvider } from "../ports/scm";
import { StoreError } from "../ports/store";
import { buildReviewerPrompt, reviewerSystem, type CheckReport } from "../review/prompts";
import { applyReview, assess, type ReviewSubmission } from "../review/protocol";
import { submitReview } from "../review/tools";
import { validateContent, type DraftContent } from "./drafts";
import { checkoutSnapshot, privateSandbox } from "./execution";
import { materialize } from "./materialize";
import type { PipelineConfig } from "./orchestrator";
import { planVerification, runChecks } from "./verify";
import { allowsPublicDependencies, automaticDownloads } from "./automatic-dependencies";
import { detectTestServices } from "./test-services";
import { prepareServices, runPrivateSetup } from "./private-setup";

export function validatePublicText(a: Publication, draft: DraftContent) {
  const text = [
    a.message,
    a.repository,
    a.branch,
    a.target,
    a.request?.title,
    a.request?.body,
    ...validateContent(a.base, draft).files.flatMap((f) => [f.path, f.before, f.after]),
  ];
  if (
    text.some((s) => s && (sensitive.test(s) || /\p{Cf}|\p{Cs}/u.test(s) || s.includes("\0"))) ||
    /(^|[^\w])@[\w-]/m.test(a.message) ||
    (a.request &&
      (/^\s*\/\w+/m.test(a.request.body) ||
        /(^|[^\w])@[\w-]/m.test(a.request.body + " " + a.request.title)))
  )
    throw new StoreError(
      "conflict",
      "Remove suspected credentials, hidden characters, mentions or provider commands before publishing.",
    );
}

interface Deps {
  config: PipelineConfig;
  models: ModelRegistry;
  sandboxes: SandboxProvider;
  mirror?: PnpmMirror;
  registry?: PackageRegistry;
  automaticServices?: boolean;
  resolveImage?: (signal: AbortSignal) => Promise<string>;
  authorize: () => Promise<ScmProvider>;
  update: (change: PublicationUpdate) => Promise<boolean>;
}
type Identity = Awaited<ReturnType<PublicationTransport["identity"]>>;
type Issue = Extract<PublicationUpdate, { phase: "halt" }>["issue"];
class Refusal extends Error {
  constructor(
    readonly issue: Issue,
    readonly setup?: Extract<PublicationUpdate, { phase: "halt" }>["setup"],
  ) {
    super(issue);
  }
}
function requireState(ok: unknown, issue: Issue = "conflict"): asserts ok {
  if (!ok) throw new Refusal(issue);
}

// Hosted drafts rely on the repository's CI after push. Older receipts and
// branch-only git still need the original local verification evidence.
export const hostCiPolicy = "host-ci-v1";
export function publicationReady(
  provider: Publication["base"]["provider"],
  evidence: PublicationEvidence,
) {
  if (evidence.policy === hostCiPolicy)
    return (
      provider !== "git" &&
      evidence.chatChecks !== undefined &&
      evidence.checks.length === 0 &&
      evidence.review === "skipped" &&
      evidence.findings.length === 0
    );
  return (
    evidence.review === "passed" &&
    evidence.checks.length > 0 &&
    evidence.checks.every((check) => check.outcome === "passed")
  );
}

function testCount(report: CheckReport) {
  // Vitest and Jest print their file/suite count before the actual test count.
  const out = stripVTControlCharacters(report.outputTail).replace(
    /^\s*Test (?:Files|Suites)\b.*$/gim,
    "",
  );
  const counts = [
    ...out.matchAll(/(?:^|\s)(?:(\d+) (?:tests? passed|passed)\b|pass(?:ed)?[: ]+(\d+)\b)/gim),
  ];
  if (counts.length) return counts.reduce((sum, m) => sum + Number(m[1] ?? m[2]), 0);
  if (/^go test\b/.test(report.command)) return out.match(/^ok\s+\S+/gm)?.length;
  return undefined;
}

function result(r: CheckReport, count: number | undefined) {
  const out = stripVTControlCharacters(r.outputTail);
  if (
    r.timedOut ||
    [124, 126, 127, 137].includes(r.exitCode) ||
    /command not found|cannot find module/i.test(out)
  )
    return "infrastructure";
  if (!r.passed) return "failed";
  if (out.startsWith("[...]\n")) return "partial";
  const skipped = out.replace(
    /\b(?:0 (?:skipped|pending|todo|cancelled)|(?:skipped|pending|todo|cancelled)[: ]+0)\b/gi,
    "",
  );
  if (
    /\b(skipped|pending|todo|partial|cancelled|aborted|no tests?|0 tests?|not run|incomplete)\b/i.test(
      skipped,
    )
  )
    return "partial";
  if (
    !/^((npm|yarn|pnpm) (run )?)?(lint|typecheck|tsc|eslint|ruff|gofmt|go vet|cargo (fmt|clippy))\b/.test(
      r.command,
    ) &&
    !count
  )
    return "partial";
  return "passed";
}
export function publicationChecks(
  base: CheckReport[],
  checks: CheckReport[],
): PublicationEvidence["checks"] {
  return checks.map((r, i) => {
    const baseCount = testCount(base[i]!);
    const count = testCount(r);
    const before = result(base[i]!, baseCount);
    const after = result(r, count);
    const reduced = baseCount !== undefined && (count === undefined || count < baseCount);
    return {
      command: r.command,
      base: before,
      ...(baseCount !== undefined && { baseCount }),
      ...(count !== undefined && { count }),
      outcome:
        after === "passed" && reduced
          ? "partial"
          : after === "failed"
            ? before === "failed"
              ? "baseline"
              : before === "passed"
                ? "regression"
                : before
            : after === "passed" && before !== "passed" && before !== "failed"
              ? before
              : after,
    };
  });
}

async function verify(
  deps: Deps,
  claim: PublicationClaim,
  scm: ScmProvider,
  evidence: PublicationEvidence,
  signal: AbortSignal,
  bundle: PnpmBundle | undefined,
  progress: (step: PublicationProgress) => Promise<void>,
) {
  const { repo, action: a, draft } = claim;
  const { sandboxes, config } = deps;
  const sha = a.base.sha;
  const start = Date.now();
  const access = await scm.getCloneAccess(repo.slug);
  requireState(access.snapshot && privateIsolation(sandboxes), "infrastructure");
  const bytes = await access.snapshot(sha, signal);
  // Independent pristine boxes. Neither setup nor a check can change the
  // source shown to the reviewer or supply any bytes to the transport.
  async function isolated<T>(
    target: "base" | "draft" | "review",
    work: (box: Sandbox) => Promise<T>,
  ) {
    await progress(target === "review" ? { step: "review" } : { step: "setup", target });
    const box = await sandboxes.create({
      privateWorkspace: "prepare",
      image: repo.sandboxImage ?? config.sandboxImage,
      labels: { [TASK_LABEL]: a.taskId, [PRIVATE_LABEL]: "true" },
      signal,
    });
    try {
      const guarded = privateSandbox(box, signal);
      await checkoutSnapshot(guarded, sha, bytes);
      if (target !== "base")
        requireState(
          (await materialize(box, a.base, draft, signal, "stage")) === evidence.tree,
          "incomplete",
        );
      return await work(guarded);
    } finally {
      await box.destroy();
    }
  }
  let services: TestService[] = [];
  let packages: Parameters<typeof runPrivateSetup>[6];
  const run = async (
    box: Sandbox,
    plan: Awaited<ReturnType<typeof planVerification>>,
    baseline: CheckReport[] | null,
  ) => {
    requireState(
      plan.verify.length > 0 && plan.verify.every((c) => c.trim() && !sensitive.test(c)),
      "incomplete",
    );
    // Package scripts and Make targets are executable verification policy.
    // A draft must not replace a trusted entry point with a successful no-op.
    if (
      baseline &&
      draft.files.some(
        (f) =>
          (f.path === "package.json" && plan.verify.some((c) => /\b(npm|pnpm|yarn)\b/.test(c))) ||
          (f.path === "Makefile" && plan.verify.some((c) => /\bmake\b/.test(c))),
      )
    )
      throw new Refusal("incomplete");
    const failure = await runPrivateSetup(
      box,
      plan.setup,
      config.verifyTimeoutMs,
      undefined,
      undefined,
      bundle,
      packages,
    );
    if (failure)
      throw new Refusal("infrastructure", { target: baseline ? "candidate" : "base", failure });
    const tree = baseline ? evidence.tree : sha + "^{tree}";
    const clean = await box.exec(
      `test "$(git rev-parse HEAD)" = ${sha} && test "$(git write-tree)" = "$(git rev-parse ${tree})" && git diff --quiet --`,
    );
    requireState(clean.exitCode === 0, "incomplete");
    if (baseline) await materialize(box, a.base, draft, signal, "verify");
    const started = await prepareServices(box, services, signal);
    if (started.failure)
      throw new Refusal("infrastructure", {
        target: baseline ? "candidate" : "base",
        failure: started.failure,
      });
    const reports = [];
    for (const [i, command] of plan.verify.entries()) {
      const kind = command.replace(/^(?:npm|pnpm|yarn) (?:run )?/, "");
      await progress({
        step: "check",
        target: baseline ? "draft" : "base",
        index: i + 1,
        total: plan.verify.length,
        ...(kind === "test" || kind === "lint" || kind === "typecheck" ? { kind } : {}),
      });
      reports.push(
        ...(await runChecks(box, [command], baseline, config.verifyTimeoutMs, {
          env: started.env,
        })),
      );
    }
    const stillClean = await box.exec(
      `test "$(git write-tree)" = "$(git rev-parse ${tree})" && git diff --quiet --`,
    );
    requireState(stillClean.exitCode === 0, "incomplete");
    return reports;
  };
  const { plan, baseline } = await isolated("base", async (box) => {
    const plan = await planVerification(box, repo, "private");
    // Resolve only on the pristine base. Both sides must see the same service plan.
    if (deps.automaticServices && !claim.environment)
      services = await detectTestServices(box, signal);
    if (
      deps.registry &&
      !deps.mirror &&
      allowsPublicDependencies(repo, claim.environment) &&
      plan.source !== "repo-file"
    )
      packages = {
        registry: deps.registry,
        downloads: await automaticDownloads(box, plan.setup),
        signal,
      };
    return { plan, baseline: await run(box, plan, null) };
  });
  const reports = await isolated("draft", (box) => run(box, plan, baseline));
  evidence.checks = publicationChecks(baseline, reports);
  evidence.timing.verify = Date.now() - start;
  if (evidence.checks.some((c) => c.outcome !== "passed")) return;
  const reviewStart = Date.now();
  const review = await isolated("review", async (box) =>
    runAgent<ReviewSubmission>({
      role: "reviewer",
      model: deps.models.languageModel(evidence.reviewer),
      system: reviewerSystem(scm.opensPullRequests),
      prompt: buildReviewerPrompt({
        task: a.message,
        repo,
        baseBranch: a.base.ref,
        baseSha: sha,
        round: 1,
        advisory: false,
        authorTitle: a.request?.title ?? a.message,
        authorSummary: a.request?.body ?? "",
        authorTesting: "",
        diff: evidence.diff,
        diffStat: draft.files.map((f) => f.path).join("\n"),
        checks: reports,
        open: [],
        decisions: [],
      }),
      tools: reviewerTools(box),
      finish: submitReview,
      contextBudget: config.contextBudget,
      maxTurns: config.reviewerMaxTurns,
      effort: claim.effort ?? config.effort,
      signal,
    }),
  );
  const { ledger } = applyReview([], 1, review.result, { reviewerModel: review.model });
  evidence.review = assess(ledger, 1, 1).outcome === "agreed" ? "passed" : "blocked";
  evidence.findings = ledger.map((f) =>
    sensitive.test(f.title) ? "[redacted]" : f.severity + " · " + f.title.slice(0, 300),
  );
  evidence.timing.review = Date.now() - reviewStart;
}

export async function publishDraft(deps: Deps, claim: PublicationClaim, stop: AbortSignal) {
  const { action: a, draft, repo } = claim;
  const cancel = new AbortController();
  const signal = AbortSignal.any([cancel.signal, stop, AbortSignal.timeout(1200000)]);
  const started = Date.now();
  let stage: Issue = "access";
  let last = started;
  async function send(change: PublicationUpdate) {
    signal.throwIfAborted();
    const at = Date.now();
    requireState(await deps.update(change), "interrupted");
    requireState(Date.now() - at < 25000, "interrupted");
    last = Math.max(last, at);
    signal.throwIfAborted();
  }
  let beating = false;
  const timer = setInterval(() => {
    if (Date.now() - last > 25000) cancel.abort();
    if (!beating) {
      beating = true;
      void send({ phase: "heartbeat" })
        .catch(() => cancel.abort())
        .finally(() => {
          beating = false;
        });
    }
  }, 2000);
  const reviewer = claim.reviewer ?? deps.config.reviewerModel;
  const verificationPolicy = (bundle?: PnpmBundle) =>
    createHash("sha256")
      .update(
        JSON.stringify([
          2, // Private setup policy changed. Re-verify pending confirmations.
          reviewer,
          claim.effort ?? deps.config.effort,
          repo.sandboxImage ?? deps.config.sandboxImage,
          deps.config.verifyTimeoutMs,
          deps.config.reviewerMaxTurns,
          deps.config.contextBudget,
          ...(bundle ? [bundle.key] : []),
          ...(deps.registry ? [deps.registry.key] : []),
          ...(deps.automaticServices && !claim.environment ? ["test-services-v1"] : []),
        ]),
      )
      .digest("hex");
  const reconcile = a.phase === "reconciling";
  let expected: Identity | undefined = a.evidence;
  async function inspect(pushed: boolean) {
    await send({ phase: "heartbeat" });
    const scm = await deps.authorize();
    requireState(
      scm.canWrite && scm.id === a.base.provider && scm.publication && !repo.readOnly,
      "access",
    );
    const transport = scm.publication(repo.slug);
    const identity = await transport.identity();
    requireState(
      !sensitive.test(JSON.stringify(identity)) &&
        (!expected ||
          (expected.account === identity.account &&
            expected.repository === identity.repository &&
            expected.identity === identity.identity)),
      "policy",
    );
    expected = identity;
    requireState((await transport.head(a.target)) === a.targetHead);
    const sha = pushed ? a.commit : a.sourceHead;
    requireState((await transport.head(a.branch)) === sha);
    let link;
    if (a.base.provider !== "git") {
      requireState(
        typeof transport.requests === "function" && typeof transport.create === "function",
        "access",
      );
      const matches = await transport.requests(a.branch);
      const open = matches.filter((r) => r.state === "open");
      const found = open[0];
      if (a.link || found) {
        requireState(
          found &&
            open.length === 1 &&
            found.sameRepo &&
            found.headBranch === a.branch &&
            found.headSha === sha &&
            found.baseBranch === a.target,
        );
        if (a.link) requireState(found.number === a.link.number && found.url === a.link.url);
        else
          requireState(
            pushed &&
              a.request &&
              !found.draft &&
              found.title === a.request.title &&
              found.body === a.request.body &&
              found.authorLogin === identity.account,
          );
        link = { number: found.number, url: found.url };
      } else requireState(matches.length === 0);
    }
    return { scm, transport, identity, link };
  }
  try {
    validatePublicText(a, draft);
    // Only reconciliation of a write already attempted may outlive a policy
    // change. No mirror access is needed to observe that provider outcome.
    stage = "policy";
    const hosted =
      a.base.provider !== "git" && (a.phase === "preparing" || a.evidence?.policy === hostCiPolicy);
    if (!hosted && !reconcile && deps.resolveImage && !repo.sandboxImage) {
      deps = { ...deps, config: { ...deps.config, sandboxImage: await deps.resolveImage(signal) } };
    }
    const readBundle = () => (hosted || reconcile ? undefined : deps.mirror?.(repo.id, signal));
    const bundle = await readBundle();
    const policy = hosted ? hostCiPolicy : verificationPolicy(bundle);
    const checkPolicy = async () =>
      requireState((await readBundle())?.key === bundle?.key, "policy");
    stage = "access";
    requireState(
      draft.id === a.revision && draft.digest === a.digest && draft.files.length,
      "incomplete",
    );
    if (a.phase === "preparing") {
      const progress = (progress: PublicationProgress) => send({ phase: "heartbeat", progress });
      await progress({ step: "building" });
      const { scm, transport, identity } = await inspect(false);
      stage = "incomplete";
      const built = await transport.build(a, draft, signal);
      requireState(
        built.diff && built.diff.length <= 80000 && !sensitive.test(built.diff),
        "incomplete",
      );
      const evidence: PublicationEvidence = {
        ...built,
        ...identity,
        policy,
        reviewer: hosted ? "" : reviewer,
        checks: [],
        findings: [],
        review: "skipped",
        timing: { prepare: Date.now() - started, verify: 0, review: 0 },
      };
      stage = "infrastructure";
      if (!hosted) await verify(deps, claim, scm, evidence, signal, bundle, progress);
      await progress({ step: "rechecking" });
      await inspect(false);
      await checkPolicy();
      await send({ phase: "verified", evidence });
      return;
    }
    requireState(
      a.approval &&
        a.commit &&
        a.evidence?.commit === a.commit &&
        publicationReady(a.base.provider, a.evidence) &&
        (reconcile || a.evidence.policy === policy),
      "policy",
    );
    if (a.phase === "queued") {
      const { transport } = await inspect(false);
      await transport.build(a, draft, signal, async () => {
        await inspect(false);
        await checkPolicy();
        await send({ phase: "pushing" });
        stage = "unknown";
      });
      await send({ phase: "pushed" });
    } else if (reconcile) {
      await inspect(true);
      if (!a.pushed) await send({ phase: "pushed" });
    } else requireState(a.phase === "finishing" && a.pushed);
    const { transport, link: existing } = await inspect(true);
    let link = existing;
    if (a.request && !link) {
      requireState(!reconcile && !a.attempted, "unknown");
      await checkPolicy();
      await send({ phase: "creating" });
      stage = "unknown";
      if ((await transport.create!(a)) === "rejected") {
        await send({ phase: "rejected" });
        return;
      }
      link = (await inspect(true)).link;
      requireState(link, "unknown");
    }
    await send({ phase: "published", link });
  } catch (error) {
    await deps.update({
      phase: "halt",
      ...(!signal.aborted && error instanceof Refusal && error.setup && { setup: error.setup }),
      issue: signal.aborted ? "interrupted" : error instanceof Refusal ? error.issue : stage,
    });
  } finally {
    clearInterval(timer);
    cancel.abort();
  }
}
