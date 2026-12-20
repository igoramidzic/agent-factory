import {
  runReview,
  sameReviewPin,
  reviewDetailSchema,
  reviewDiffSchema,
  sensitive,
  StoreError,
  type ReviewKey,
  type ReviewPin,
  type ReviewQuestion,
} from "@af/core";
import type { PgStore, ReviewRow } from "@af/db";
import { personalReviews, ScmError } from "@af/scm-gitlab";
import { HttpError } from "./errors";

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
  async function inspect(user: string, key: ReviewKey) {
    const gitlab = await reader(user);
    const detail = reviewDetailSchema.parse(await gitlab.detail(key));
    const scope = gitlab.scope(key);
    if (!detail.fork) detail.chat = await store.reviewHistory(user, scope, detail.url);
    return { detail, scope, gitlab };
  }
  return {
    async available(user: string) {
      return !!(await personalToken(user));
    },
    list: (user: string, role: "authored" | "requested", page: number) =>
      protect(async () => (await reader(user)).list(role, page)),
    open: (user: string, link: string) => protect(async () => (await reader(user)).open(link)),
    detail: (user: string, key: ReviewKey) =>
      protect(async () => (await inspect(user, key)).detail),
    diff: (user: string, pin: ReviewPin) => protect(async () => (await reader(user)).diff(pin)),
    discussions: (user: string, pin: ReviewPin, page: number) =>
      protect(async () => (await reader(user)).discussions(pin, page)),
    ask: (user: string, body: ReviewQuestion, limit?: number) =>
      protect(async () => {
        if (sensitive.test(body.question))
          throw new HttpError(400, "review_secret", "Remove credentials from the question.");
        const { scope, detail } = await inspect(user, body.pin);
        if (body.pin.state !== "opened" || !sameReviewPin(detail.pin, body.pin)) changed();
        return store.askReview(user, scope, detail.url, body, limit);
      }),
    async answer(user: string, row: ReviewRow, options: Parameters<typeof runReview>[0]) {
      const { pin, question } = row;
      const { detail, scope, gitlab } = await inspect(user, pin);
      if (scope.subject !== row.scope.subject || scope.instance !== row.scope.instance) denied();
      if (pin.state !== "opened" || !sameReviewPin(detail.pin, pin)) changed();
      const diff = reviewDiffSchema.parse(await gitlab.diff(pin));
      const { text, citations, usage } = await runReview(options, detail, diff, question);
      // A later head may make an answer historical. Loss of access discards it.
      const fresh = await reader(user);
      if (fresh.scope(pin).subject !== scope.subject) denied();
      const current = await fresh.detail(pin);
      const stale = !sameReviewPin(current.pin, pin);
      return { answer: { text, citations, stale }, usage };
    },
  };
}
