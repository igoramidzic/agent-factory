import { createHash } from "node:crypto";
import {
  discussionActionSchema,
  discussionQuery,
  discussionSelectionSchema,
  reviewDetailQuery,
  reviewDetailSchema,
  reviewDiffSchema,
  reviewFixSchema,
  reviewLinkSchema,
  reviewListQuery,
  reviewPinSchema,
  reviewQuestionSchema,
  reviewTraceQuery,
  reviewTraceSchema,
  ROUTES,
  runReview,
  sameReviewPin,
  sensitive,
  StoreError,
  type DiscussionAction,
  type PipelineState,
  type ReviewDetail,
  type ReviewDetailQuery,
  type ReviewFix,
  type ReviewJobRef,
  type ReviewKey,
  type ReviewPin,
  type ReviewQuestion,
} from "@af/core";
import type { PgStore, ReviewRow } from "@af/db";
import { personalReviews, ScmError } from "@af/scm-gitlab";
import type { FastifyInstance } from "fastify";
import { discussionAction, withDiscussionActions, sameReviewProject } from "./discussion-actions";
import { HttpError } from "./errors";
import { parse, principalOf, userOf } from "./http";
import type { Service } from "./service";

export type Reviews = ReturnType<typeof createReviews>;

function denied(): never {
  throw new HttpError(
    403,
    "review_access",
    "Personal GitLab access is unavailable. Check your sign-in and project permissions.",
  );
}
function changed(): never {
  throw new HttpError(
    409,
    "review_changed",
    "The merge request changed. Refresh to inspect its current revision.",
  );
}
async function protect<T>(action: () => Promise<T>) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof HttpError || error instanceof StoreError) throw error;
    if (error instanceof ScmError) {
      if ([401, 403, 404].includes(error.status ?? 0)) denied();
      if (error.status === 400)
        throw new HttpError(
          400,
          "review_url",
          "Paste the full merge request URL from this GitLab installation.",
        );
      if (error.status === 409) changed();
      if (error.status === 422)
        throw new HttpError(
          422,
          "trace_unavailable",
          "No safe excerpt is available. The log may be restricted, erased or too large. Check this job in GitLab.",
        );
      if (error.status === 413)
        throw new HttpError(
          413,
          "review_size",
          "This response is too large to review here. Open it in GitLab.",
        );
      if (error.status === 429)
        throw new HttpError(429, "review_rate", "GitLab is limiting requests. Retrying later.");
    }
    throw new HttpError(502, "review_unavailable", "GitLab could not load this review. Try again.");
  }
}

export function createReviews(
  store: PgStore,
  url: string,
  personalToken: (user: string) => Promise<string | null>,
  transport?: typeof fetch,
  options: { fixes?: boolean; ci?: boolean; traces?: boolean; discussionActions?: boolean } = {},
) {
  async function reader(user: string) {
    const [account, token] = await Promise.all([
      store.getScmAccountForUser(user, "gitlab"),
      personalToken(user),
    ]);
    if (!account || !token) denied();
    const gitlab = await personalReviews(
      { url, token, ...(transport && { fetch: transport }) },
      account.subject,
    );
    return {
      ...gitlab,
      scope: ({ project, iid }: ReviewKey) => ({
        instance: gitlab.instance,
        subject: account.subject,
        project,
        iid,
      }),
    };
  }
  function selectedJob(detail: ReviewDetail, pin: ReviewPin, ref: ReviewJobRef) {
    const { ci } = detail;
    if (!ci?.traces || ci.pipeline !== ref.pipeline || !sameReviewPin(detail.pin, pin)) return;
    return ci.jobs?.find((job) => job.id === ref.job && job.status === "failed" && !job.erased);
  }
  function requireJob(detail: ReviewDetail, pin: ReviewPin, ref: ReviewJobRef) {
    if (!options.ci || !options.traces) denied();
    if (pin.state !== "opened" || !selectedJob(detail, pin, ref)) changed();
  }
  async function inspect(user: string, key: ReviewKey) {
    const gitlab = await reader(user);
    const detail = reviewDetailSchema.parse(await gitlab.detail(key, options));
    const scope = gitlab.scope(key);
    if (!detail.fork) detail.chat = await store.reviewHistory(user, scope, detail.url);
    let fixSlug: string | undefined;
    if (options.fixes && detail.chat?.published && detail.pin?.state === "opened") {
      const task = await store.getTaskForUser(detail.chat.taskId, user);
      const repo = task?.repoId && (await store.getAccessibleRepo(user, task.repoId));
      if (
        repo &&
        !repo.readOnly &&
        repo.scmProvider === "gitlab" &&
        sameReviewProject(repo.slug, scope.instance, detail.slug)
      ) {
        fixSlug = repo.slug;
        detail.chat.fixes = true;
      }
    }
    // Withdraw diagnoses when the job, pipeline or access changes. Do not
    // refetch traces implicitly, including for chat history.
    for (const turn of detail.chat?.turns ?? []) {
      if (turn.job && !selectedJob(detail, turn.pin, turn.job))
        turn.answer = {
          text: "Job evidence is no longer available for this revision.",
          citations: [],
          stale: true,
        };
    }
    return { detail, scope, gitlab, fixSlug };
  }
  async function excerpt(
    user: string,
    pin: ReviewPin,
    ref: ReviewJobRef,
    context: Awaited<ReturnType<typeof inspect>>,
  ) {
    const { gitlab, scope, detail } = context;
    requireJob(detail, pin, ref);
    const trace = reviewTraceSchema.parse(await gitlab.excerpt(pin.project, ref, detail.ci!.sha!));
    const fresh = await reader(user);
    if (fresh.scope(pin).subject !== scope.subject) denied();
    const current = await fresh.detail(pin, options);
    requireJob(current, pin, ref);
    if (trace.sha !== current.ci?.sha) changed();
    return trace;
  }
  function trace(user: string, pin: ReviewPin, ref: ReviewJobRef) {
    return protect(async () => {
      if (!options.ci || !options.traces) denied();
      return excerpt(user, pin, ref, await inspect(user, pin));
    });
  }
  async function readFix(user: string, input: ReviewFix) {
    if (!options.fixes) denied();
    const { selection, pin } = input;
    const context = await inspect(user, pin);
    const { detail, scope, gitlab } = context;
    if (
      !context.fixSlug ||
      !detail.chat?.fixes ||
      detail.chat.taskId !== input.taskId ||
      detail.fork
    )
      denied();
    if (!sameReviewPin(pin, detail.pin)) changed();
    const evidence = JSON.stringify(
      selection.kind === "job"
        ? await excerpt(user, pin, selection, context)
        : await gitlab.selected(pin, discussionSelectionSchema.parse(selection.threads)),
    );
    if (sensitive.test(evidence) || evidence.length > 24000)
      throw new HttpError(
        409,
        "unsafe_evidence",
        "Select a smaller set of feedback without credentials.",
      );
    return {
      evidence,
      binding: {
        user,
        input,
        url: detail.url,
        slug: context.fixSlug,
        subject: scope.subject,
        instance: scope.instance,
        evidenceDigest: createHash("sha256").update(evidence).digest("hex"),
      },
    };
  }
  return {
    fix: (user: string, input: ReviewFix) =>
      protect(async () => {
        const { binding } = await readFix(user, input);
        const selected = input.selection;
        const prompt =
          selected.kind === "job"
            ? `Fix the failed GitLab job #${selected.job} if the evidence supports a code change. Run focused tests and say what is uncertain.`
            : `Fix only what the ${selected.threads.length === 1 ? "selected GitLab discussion asks" : selected.threads.length + " selected GitLab discussions ask"} for in this draft. Run focused tests and say what remains.`;
        await store.postMessage(
          input.taskId,
          prompt,
          input.requestId,
          { intent: "edit" },
          undefined,
          false,
          binding,
        );
        return { taskId: input.taskId };
      }),
    fixEvidence: (user: string, fix: NonNullable<PipelineState["reviewFix"]>) =>
      protect(async () => {
        const { binding, evidence } = await readFix(user, fix.input);
        if (
          fix.user !== user ||
          binding.subject !== fix.subject ||
          binding.instance !== fix.instance
        )
          denied();
        if (
          binding.evidenceDigest !== fix.evidenceDigest ||
          binding.url !== fix.url ||
          binding.slug !== fix.slug
        )
          changed();
        return evidence;
      }),
    async available(user: string) {
      return !!(await personalToken(user));
    },
    trace,
    list: (user: string, role: "authored" | "requested", page: number) =>
      protect(async () => (await reader(user)).list(role, page)),
    open: (user: string, link: string) => protect(async () => (await reader(user)).open(link)),
    detail: (user: string, key: ReviewDetailQuery) =>
      protect(async () => {
        const view = await inspect(user, key);
        return options.discussionActions ? withDiscussionActions(store, user, view) : view.detail;
      }),
    discussionAction: (user: string, input: DiscussionAction) =>
      protect(async () => {
        if (!options.discussionActions && input.action !== "check") denied();
        return discussionAction(
          store,
          user,
          await inspect(user, input.action === "check" ? input : input.pin),
          input,
        );
      }),
    diff: (user: string, pin: ReviewPin) => protect(async () => (await reader(user)).diff(pin)),
    discussions: (user: string, pin: ReviewPin, page: number) =>
      protect(async () => (await reader(user)).discussions(pin, page)),
    ask: (user: string, body: ReviewQuestion, limit?: number) =>
      protect(async () => {
        if (sensitive.test(body.question))
          throw new HttpError(400, "review_secret", "Remove credentials from the question.");
        const { scope, detail } = await inspect(user, body.pin);
        if (body.pin.state !== "opened" || !sameReviewPin(detail.pin, body.pin)) changed();
        if (body.job) requireJob(detail, body.pin, body.job);
        return store.askReview(user, scope, detail.url, body, limit);
      }),
    async answer(user: string, row: ReviewRow, model: Parameters<typeof runReview>[0]) {
      const {
        pin: { job, ...pin },
        question,
      } = row;
      const context = await inspect(user, pin);
      const { detail, scope, gitlab } = context;
      if (scope.subject !== row.scope.subject || scope.instance !== row.scope.instance) denied();
      if (pin.state !== "opened" || !sameReviewPin(detail.pin, pin)) changed();
      const diff = reviewDiffSchema.parse(await gitlab.diff(pin));
      const evidence = job && (await excerpt(user, pin, job, context));
      const { text, citations, usage } = await runReview(model, detail, diff, question, evidence);
      // A later head may make an answer historical. Loss of access discards it.
      const fresh = await reader(user);
      if (fresh.scope(pin).subject !== scope.subject) denied();
      const current = await fresh.detail(pin, options);
      if (job) requireJob(current, pin, job);
      const stale = !sameReviewPin(current.pin, pin);
      return { answer: { text, citations, stale }, usage };
    },
  };
}

export function registerReviews(
  api: FastifyInstance,
  reviews: Reviews,
  { chat, maxActiveTasks }: Pick<Service, "chat" | "maxActiveTasks">,
) {
  api.get(ROUTES.reviews, (request) => {
    const { role, page } = parse(reviewListQuery, request.query);
    return reviews.list(userOf(request), role, page);
  });
  api.post(ROUTES.reviewLink, (request) =>
    reviews.open(userOf(request), parse(reviewLinkSchema, request.body).url),
  );
  api.post(ROUTES.reviewDetail, (request) =>
    reviews.detail(userOf(request), parse(reviewDetailQuery, request.body)),
  );
  api.post(ROUTES.reviewDiff, (request) =>
    reviews.diff(userOf(request), parse(reviewPinSchema, request.body)),
  );
  api.post(ROUTES.discussionAction, (request) =>
    reviews.discussionAction(userOf(request), parse(discussionActionSchema, request.body)),
  );
  api.post(ROUTES.reviewDiscussions, (request) => {
    const { pin, page } = parse(discussionQuery, request.body);
    return reviews.discussions(userOf(request), pin, page);
  });
  api.post(ROUTES.reviewTrace, (request) => {
    const { pin, ref } = parse(reviewTraceQuery, request.body);
    return reviews.trace(userOf(request), pin, ref);
  });
  api.post(ROUTES.reviewFix, (request) => {
    if (!chat) throw new HttpError(409, "editing_disabled", "Editing is unavailable.");
    return reviews.fix(userOf(request), parse(reviewFixSchema, request.body));
  });
  api.post(ROUTES.reviewAsk, (request) => {
    const { userId, isAdmin } = principalOf(request);
    const question = parse(reviewQuestionSchema, request.body);
    return reviews.ask(userId, question, isAdmin ? undefined : maxActiveTasks);
  });
}
