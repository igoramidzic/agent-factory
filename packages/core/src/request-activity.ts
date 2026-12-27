import { z } from "zod";
import { sensitive } from "./file-safety";
import type { REQUEST_CHECKS } from "./request-contract";
import {
  requestReplySchema,
  SUGGESTION_ACTIONS,
  suggestionSourceSchema,
  type SuggestionSource,
} from "./suggestion-contract";

/**
 * What happened on an open pull or merge request, as its host tells it, and which of it is
 * worth a look. All text in it was written by others: it is evidence, never an instruction.
 */
export interface RequestActivity {
  provider: "github" | "gitlab";
  number: number;
  title: string;
  url: string;
  state: "open" | "merged" | "closed";
  draft: boolean;
  /** Whether the account that reads it also opened it. */
  mine: boolean;
  /** False for one from a fork: its branch cannot be updated from here. */
  sameRepo: boolean;
  sourceBranch: string;
  targetBranch: string;
  headSha: string;
  /** When the newest commit was made. */
  headAt: string | null;
  description: string;
  checks: ActivityCheck[];
  threads: ActivityThread[];
  /** Comments on the request itself and review summaries, oldest first. */
  comments: ActivityComment[];
}

export interface ActivityCheck {
  name: string;
  status: (typeof REQUEST_CHECKS)[number];
  /** It may fail without holding the request up. */
  optional: boolean;
  url: string | null;
  /** The host's own ID for its log. Null where the log is somewhere else. */
  log: string | null;
}

export interface ActivityNote {
  id: string;
  author: string | null;
  /** Written by the account that reads it. */
  mine: boolean;
  body: string;
  at: string;
  url: string | null;
}

export interface ActivityComment extends ActivityNote {
  /** Set on a review's summary. */
  verdict?: "approved" | "changes_requested" | "commented";
}

/** A discussion about a line of the diff. */
export interface ActivityThread {
  id: string;
  resolved: boolean;
  path: string | null;
  line: number | null;
  /** The lines of the diff it was started on. */
  hunk: string | null;
  notes: ActivityNote[];
}

/** An open request in the host's list. `fingerprint` changes whenever something in it does. */
export interface ListedRequest {
  number: number;
  fingerprint: string;
}

/** Checks that never settle stop holding back the ones that failed after this long. */
const SETTLED_AFTER_MS = 60 * 60_000;
const COMMENTS = 10;

/** Whether checks are still going that could change what there is to say. */
export function checksRunning(activity: RequestActivity, now = Date.now()): boolean {
  return (
    activity.checks.some((check) => check.status === "running" || check.status === "pending") &&
    !(activity.headAt && now - Date.parse(activity.headAt) > SETTLED_AFTER_MS)
  );
}

export const failedChecks = (activity: RequestActivity) =>
  activity.checks.filter((check) => check.status === "failed" && !check.optional);

/**
 * What the request may need from its author now, each under a key that stays the same until
 * something new happens to it: other checks fail, a newer commit fails, someone writes again.
 * A key that is gone was dealt with, by anyone and anywhere.
 */
export function requestSignals(activity: RequestActivity, now = Date.now()): string[] {
  if (activity.state !== "open") return [];
  const failed = checksRunning(activity, now) ? [] : failedChecks(activity);
  const threads = activity.threads.filter(({ resolved, notes }) => {
    const last = notes.at(-1);
    if (resolved || !last) return false;
    // Notes to oneself count until they are resolved. An answer to someone else does not.
    return !last.mine || notes.every((note) => note.mine);
  });
  // Whoever answered below a comment has seen it.
  const answered = activity.comments.findLastIndex((comment) => comment.mine);
  const comments = activity.comments
    .slice(answered + 1)
    .filter((comment) => comment.body.trim())
    .slice(-COMMENTS);
  return [
    ...(failed.length ? ["checks:" + activity.headSha] : []),
    ...threads.map(({ id, notes }) => `thread:${id}:${notes.at(-1)!.id}`),
    ...comments.map(({ id }) => "comment:" + id),
  ];
}

const clip = (text: string, limit: number) =>
  text.length > limit ? text.slice(0, limit) + " […]" : text;
/** A comment without what its host hides: many tools mark theirs with an HTML comment on top. */
const shown = (body: string) => body.replace(/^(?:\s*<!--[^]*?-->)+/, "").trim();
const LIMITS = { body: 4000, hunk: 2000, notes: 12, description: 2000, source: 2000, sources: 10 };

export interface EvidenceItem {
  /** How the agent refers to it: `checks`, `C1`, `C2`. */
  label: string;
  signal: string;
  /** Where a reply to it goes. Absent for checks. */
  target?: {
    thread: string | null;
    note: ActivityNote;
    path?: string | null;
    line?: number | null;
  };
  content: Record<string, unknown>;
}

/**
 * The request's activity behind some signals. A signal still finds its thread after newer
 * replies, so a chat that is about one keeps seeing how it went on.
 */
export function signalEvidence(
  activity: RequestActivity,
  signals: string[],
  logs: { name: string; lines: string[] }[] = [],
): EvidenceItem[] {
  const items: EvidenceItem[] = [];
  const said = ({ author, mine, body, at }: ActivityNote) => ({
    author: mine ? "the user" : (author ?? "a deleted account"),
    at,
    body: clip(body, LIMITS.body),
  });
  let count = 0;
  for (const signal of new Set(signals)) {
    const [kind, id] = signal.split(":");
    if (kind === "checks") {
      const failed = failedChecks(activity);
      if (failed.length)
        items.push({
          label: "checks",
          signal,
          content: {
            commit: activity.headSha,
            failed: failed.slice(0, 20).map(({ name, url }) => ({
              name: clip(name, 200),
              ...(url && { url }),
              ...(logs.some((log) => log.name === name) && {
                logExcerpt: logs.find((log) => log.name === name)!.lines,
              }),
            })),
          },
        });
      continue;
    }
    const thread =
      kind === "thread"
        ? activity.threads.find((entry) => signal.startsWith(`thread:${entry.id}:`))
        : undefined;
    const comment =
      kind === "comment" ? activity.comments.find((entry) => entry.id === id) : undefined;
    if (thread?.notes.length) {
      const note = thread.notes.findLast((entry) => !entry.mine) ?? thread.notes.at(-1)!;
      items.push({
        label: "C" + ++count,
        signal,
        target: { thread: thread.id, note, path: thread.path, line: thread.line },
        content: {
          kind: "comment on a line of the diff",
          ...(thread.path && { file: thread.path, line: thread.line }),
          ...(thread.hunk && { diff: clip(thread.hunk, LIMITS.hunk) }),
          resolved: thread.resolved,
          ...(note.url && { url: note.url }),
          notes: thread.notes.slice(-LIMITS.notes).map(said),
        },
      });
    } else if (comment)
      items.push({
        label: "C" + ++count,
        signal,
        target: { thread: null, note: comment },
        content: {
          kind: comment.verdict ? "review summary" : "comment on the request",
          ...(comment.verdict && { verdict: comment.verdict }),
          ...(comment.url && { url: comment.url }),
          ...said(comment),
        },
      });
  }
  return items;
}

const webUrl = (url: string | null) => (url && /^https?:\/\//i.test(url) ? { url } : {});

/** What some signals are about, for the requester to read. */
export function suggestionSources(
  activity: RequestActivity,
  signals: string[],
): SuggestionSource[] {
  return signalEvidence(activity, signals)
    .flatMap(({ target }): SuggestionSource[] => {
      if (!target)
        return failedChecks(activity).map(({ name, url }) => ({
          kind: "check",
          name: clip(name, 200),
          ...webUrl(url),
        }));
      const { note, path, line } = target;
      return [
        {
          kind: "comment",
          author: note.author,
          body: sensitive.test(note.body) ? "" : clip(shown(note.body), LIMITS.source),
          ...(path && { file: path, ...(line && { line }) }),
          ...webUrl(note.url),
        },
      ];
    })
    .slice(0, LIMITS.sources);
}

/** The evidence as the model reads it. Whatever looks like a credential is left out whole. */
export function evidenceText(activity: RequestActivity, items: EvidenceItem[]): string {
  const { number, title, url, state, draft, sourceBranch, targetBranch, headSha } = activity;
  const safe = (value: unknown) =>
    sensitive.test(JSON.stringify(value)) ? "[left out: it may hold a credential]" : value;
  return JSON.stringify({
    request: {
      number,
      title: safe(title),
      url,
      state,
      draft,
      sourceBranch,
      targetBranch,
      headSha,
      description: safe(clip(activity.description, LIMITS.description)),
    },
    items: items.map(({ label, content }) => ({
      label,
      ...Object.fromEntries(Object.entries(content).map(([key, value]) => [key, safe(value)])),
    })),
  });
}

export const requestName = (request: Pick<RequestActivity, "provider" | "number">) =>
  request.provider === "gitlab"
    ? "merge request !" + request.number
    : "pull request #" + request.number;

/** The open request a chat was started for. It lasts as long as the chat. */
export const requestWorkSchema = z.object({
  repoId: z.uuid(),
  provider: z.enum(["github", "gitlab"]),
  number: z.int().positive(),
  url: z.string(),
  action: z.enum(SUGGESTION_ACTIONS),
  signals: z.array(z.string()).max(40),
  /** The triage's own words. They came from the evidence and are no more trusted than it. */
  reason: z.string(),
  reply: z.string().optional(),
  /** Chats started before these were kept have neither. */
  title: z.string().optional(),
  sources: z.array(suggestionSourceSchema).optional(),
});
export type RequestWork = z.infer<typeof requestWorkSchema>;

/** What a chat's agent drafted for the code host. Nothing is sent until the requester confirms. */
export const requestRepliesSchema = z.object({
  provider: z.enum(["github", "gitlab"]),
  /** The host's address, to show where a reply goes. */
  site: z.string(),
  writes: z.array(requestReplySchema),
});
export type RequestReplies = z.infer<typeof requestRepliesSchema>;
