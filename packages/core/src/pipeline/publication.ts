import { sensitive } from "../agent/repository";
import type { Publication, PublicationEvidence, PublicationProgress } from "../api-contract";
import type {
  PublicationClaim,
  PublicationTransport,
  PublicationUpdate,
} from "../ports/publication";
import type { ScmProvider } from "../ports/scm";
import { StoreError } from "../ports/store";
import { validateContent, type DraftContent } from "./drafts";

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
  authorize: () => Promise<ScmProvider>;
  update: (change: PublicationUpdate) => Promise<boolean>;
}
type Identity = Awaited<ReturnType<PublicationTransport["identity"]>>;
type Issue = Extract<PublicationUpdate, { phase: "halt" }>["issue"];
class Refusal extends Error {
  constructor(readonly issue: Issue) {
    super(issue);
  }
}
function requireState(ok: unknown, issue: Issue = "conflict"): asserts ok {
  if (!ok) throw new Refusal(issue);
}

// Publication pushes the saved draft as it is. The repository's own CI checks
// the branch afterwards, and the checks run in the chat are shown beside it.
// Receipts verified in a sandbox by an earlier version stay valid.
export const hostCiPolicy = "host-ci-v1";
export function publicationReady(evidence: PublicationEvidence) {
  if (evidence.policy === hostCiPolicy)
    return (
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
    const target = await transport.head(a.target);
    // A new request is built on the target as it was. One that is open takes another
    // commit wherever its target has moved to since.
    requireState(a.sourceHead ? target : target === a.targetHead);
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
    stage = "access";
    requireState(
      draft.id === a.revision && draft.digest === a.digest && draft.files.length,
      "incomplete",
    );
    if (a.phase === "preparing") {
      const progress = (progress: PublicationProgress) => send({ phase: "heartbeat", progress });
      await progress({ step: "building" });
      const { transport, identity } = await inspect(false);
      stage = "incomplete";
      const built = await transport.build(a, draft, signal);
      requireState(
        built.diff && built.diff.length <= 80000 && !sensitive.test(built.diff),
        "incomplete",
      );
      const evidence: PublicationEvidence = {
        ...built,
        ...identity,
        policy: hostCiPolicy,
        reviewer: "",
        checks: [],
        findings: [],
        review: "skipped",
        timing: { prepare: Date.now() - started, verify: 0, review: 0 },
      };
      await progress({ step: "rechecking" });
      await inspect(false);
      await send({ phase: "verified", evidence });
      return;
    }
    requireState(
      a.approval && a.commit && a.evidence?.commit === a.commit && publicationReady(a.evidence),
      "policy",
    );
    if (a.phase === "queued") {
      const { transport } = await inspect(false);
      await transport.build(a, draft, signal, async () => {
        await inspect(false);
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
      if (reconcile && a.attempted) {
        // The host answered and has no request for this branch. Another try needs the
        // requester's confirmation, and checks the branch again before it writes.
        await send({ phase: "absent" });
        return;
      }
      requireState(!reconcile && !a.attempted, "unknown");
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
      issue: signal.aborted ? "interrupted" : error instanceof Refusal ? error.issue : stage,
    });
  } finally {
    clearInterval(timer);
    cancel.abort();
  }
}
