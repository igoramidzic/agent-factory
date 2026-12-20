import { createHash } from "node:crypto";
import {
  discussionReceiptSchema,
  sameReviewPin,
  sensitive,
  type DiscussionAction,
  type ReviewDetail,
} from "@af/core";
import type { PgStore, ReviewScope } from "@af/db";
import { projectPath, type personalReviews } from "@af/scm-gitlab";
import { HttpError } from "./errors";

type Review = {
  gitlab: Awaited<ReturnType<typeof personalReviews>>;
  scope: ReviewScope;
  detail: ReviewDetail;
};

function denied(): never {
  throw new HttpError(
    403,
    "discussion_access",
    "Discussion actions are unavailable for this account or project.",
  );
}

function stale(): never {
  throw new HttpError(
    409,
    "discussion_changed",
    "This discussion or merge request changed. Refresh and check the thread.",
  );
}

// The catalog may use a full clone URL or an SSH remote. Comparing just
// projectPath would also admit a namesake on another GitLab installation.
export function sameReviewProject(slug: string, instanceUrl: string, project: string) {
  try {
    const instance = new URL(instanceUrl);
    const cloneHost = /^[\w.-]+@([\w.-]+):/.exec(slug)?.[1];
    if (cloneHost && cloneHost !== instance.hostname) return false;
    if (slug.includes("://")) {
      const url = new URL(slug);
      if (
        url.protocol === "ssh:"
          ? url.hostname !== instance.hostname
          : url.origin !== instance.origin
      )
        return false;
    }
    return projectPath(slug, instanceUrl) === project;
  } catch {
    return false;
  }
}

async function permitted(store: PgStore, user: string, view: Review) {
  const { detail, gitlab, scope } = view;
  if (!detail.pin || detail.state !== "opened" || detail.fork) return;
  const access = await gitlab.discussionAccess(detail.pin, detail.slug);
  if (!access) return;
  // Comment rights need no branch permission. Also respect local project
  // membership and read-only configuration independently of the GitLab role.
  const [repos, account] = await Promise.all([
    store.listReposForUser(user),
    store.getScmAccountForUser(user, "gitlab"),
  ]);
  if (account?.subject !== scope.subject || !account.credentials) denied();
  const writable = repos.some((repo) => {
    if (repo.scmProvider !== "gitlab" || repo.readOnly) return false;
    return sameReviewProject(repo.slug, scope.instance, detail.slug);
  });
  return writable ? access : undefined;
}

export async function withDiscussionActions(store: PgStore, user: string, view: Review) {
  const actor = await permitted(store, user, view);
  if (actor)
    view.detail.discussionActions = {
      ...actor,
      pending: await store.discussionActions.pending(user, view.scope),
    };
  return view.detail;
}

export async function discussionAction(
  store: PgStore,
  user: string,
  view: Review,
  input: DiscussionAction,
) {
  const { gitlab, scope, detail } = view;
  const { requestId } = input;
  const actions = store.discussionActions;
  const reply =
    input.action === "reply" ? createHash("sha256").update(input.body).digest("hex") : null;
  const prior = await actions.read(user, scope, requestId);
  if (input.action !== "check") {
    if (String(input.actor) !== scope.subject) denied();
    if (
      prior &&
      (prior.action !== input.action ||
        prior.thread !== input.thread.id ||
        prior.version !== input.thread.version ||
        prior.reply_digest !== reply ||
        !sameReviewPin(prior.pin, input.pin))
    )
      stale();
    if (
      input.action === "reply" &&
      (sensitive.test(input.body) ||
        /^\s*\//m.test(input.body) ||
        /[\p{Cf}\p{Cs}]/u.test(input.body) ||
        /\p{Cc}/u.test(input.body.replace(/[\n\t]/g, "")))
    )
      throw new HttpError(
        400,
        "discussion_reply",
        "Remove credentials, hidden characters or GitLab quick actions before posting.",
      );
  }
  // A lost client receipt and an ambiguous provider response both lead to
  // a read. Never send another mutation to find out whether the first worked.
  if (prior || input.action === "check") {
    if (!prior)
      throw new HttpError(
        404,
        "discussion_receipt",
        "No action found for this account and merge request.",
      );
    if (prior.status !== "uncertain") return discussionReceiptSchema.parse(prior);
  } else {
    if (!sameReviewPin(detail.pin, input.pin)) stale();
    const { thread } = await gitlab.discussion(input.pin, input.thread.id, input.pin);
    if (
      thread.version !== input.thread.version ||
      (input.action !== "reply" && thread.unresolved !== (input.action === "resolve"))
    )
      stale();
    const access = await permitted(store, user, view);
    if (!access || (input.action !== "reply" && !access.canResolve)) denied();
    const duplicate = await actions.reserve(
      user,
      scope,
      input,
      reply,
      thread.notes.map((n) => n.id),
    );
    if (!duplicate) {
      const status = await gitlab.sendDiscussion(input).catch(() => "uncertain" as const);
      if (status !== "uncertain")
        return discussionReceiptSchema.parse(await actions.finish(user, scope, requestId, status));
    }
  }
  const row = prior ?? (await actions.read(user, scope, requestId))!;
  const { thread, mine } = await gitlab.discussion(scope, row.thread);
  const observed =
    row.action === "reply"
      ? mine.some((n) => !row.existing_notes.includes(n.id) && n.digest === row.reply_digest)
      : thread.version && thread.unresolved === (row.action === "reopen");
  return discussionReceiptSchema.parse(
    observed ? await actions.finish(user, scope, requestId, "confirmed") : row,
  );
}
