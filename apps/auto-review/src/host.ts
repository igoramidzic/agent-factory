import type { ChangedFile, RequestActivity } from "@af/core";

/** A pull or merge request as its host lists it once something about it changed. */
export interface ChangedRequest {
  /** What the host calls its repository for good, and the name that has now, such as `group/app`. */
  projectId: string;
  project: string;
  number: number;
  url: string;
  author: string | null;
  createdAt: string;
  headSha: string;
  open: boolean;
  draft: boolean;
  /** From a fork, on a host where anyone can open one. */
  outside: boolean;
}

/**
 * Lists what changed since then in everything that a group, project, owner or repository holds,
 * the oldest change first, as much as one call gives. `next`: there is more, from this time on.
 */
export type ListChanges = (
  name: string,
  since: Date,
  signal: AbortSignal,
) => Promise<{ requests: ChangedRequest[]; next: Date | null }>;

/** The change at one commit, with the commits that a comment on one of its lines names. */
export interface RequestDiff {
  /** The commit it is compared with, on the target branch. */
  base: string;
  start: string;
  head: string;
  files: ChangedFile[];
  /** The host has more files than it sent. */
  partial: boolean;
}

/** A line of the change to comment on. */
export interface DiffLine {
  oldPath: string;
  newPath: string;
  /** Its number before and after the change. An added line has no old one, a removed one no new. */
  old: number | null;
  new: number | null;
}

/** Where a comment goes. `replaces`: the new lines it suggests to replace, its own among them. */
export interface CommentPlace {
  diff: Pick<RequestDiff, "base" | "start" | "head">;
  line: DiffLine;
  replaces?: { from: number; to: number };
}

export interface PostedComment {
  /** What the host calls its thread. The same as in RequestActivity where it can be resolved. */
  thread: string;
  url: string | null;
}

/** What people made of one comment. */
export interface CommentFeedback {
  /** Its thread as in PostedComment, and the comment that opened it. */
  thread: string;
  note: string;
  resolved: boolean;
  /** The reactions to that comment by name, once for each person who gave one. */
  reactions: string[];
  /** What was written below it, oldest first, without what a bot or the host itself wrote. */
  replies: Reply[];
}
export interface Reply {
  author: string | null;
  body: string;
}

/** How a request stands, and what people made of every comment on it, whoever wrote that. */
export interface RequestFeedback {
  /** Null while it is open. */
  ended: "merged" | "closed" | null;
  /** Its last commit. Null when the host does not say. */
  headSha: string | null;
  comments: CommentFeedback[];
}

/** What a reaction to the request itself says about its review. */
export type Progress = "reviewing" | "done" | "failed";

/** Those reactions to one request, as far as they are this account's own. */
export interface OwnReactions {
  own: Progress[];
  add(progress: Progress): Promise<unknown>;
  /** Only for one that is in `own`. */
  remove(progress: Progress): Promise<unknown>;
}

/**
 * A repository's requests, as the account that reviews them reads and answers them. Every call
 * checks that account's access again, at the host.
 */
export interface ReviewHost {
  provider: RequestActivity["provider"];
  /** When this commit was pushed. Null when the host cannot say yet. */
  pushedAt(number: number, head: string, signal: AbortSignal): Promise<Date | null>;
  /** Null when there is no such request. */
  read(number: number, signal: AbortSignal): Promise<RequestActivity | null>;
  /** Null until the host has worked out the change at this commit, or once there is a newer one. */
  diff(number: number, head: string, signal: AbortSignal): Promise<RequestDiff | null>;
  /**
   * Comments on a line of the change, or on the request itself without one. `rejected`: the
   * host refused this comment. Any other failure leaves it unknown whether it was posted.
   */
  comment(
    number: number,
    at: CommentPlace | null,
    body: string,
    signal: AbortSignal,
  ): Promise<PostedComment | "rejected">;
  /** False when the host refused it. */
  resolve(number: number, thread: string, signal: AbortSignal): Promise<boolean>;
  /**
   * Writes the one summary, over the last one where that is still there. Gives its ID, or null
   * when the host refused it.
   */
  summarize(
    number: number,
    note: string | null,
    body: string,
    signal: AbortSignal,
  ): Promise<string | null>;
  /** Null when there is no such request. */
  feedback(number: number, signal: AbortSignal): Promise<RequestFeedback | null>;
  /** The account's reactions to the request itself, which `feedback` leaves out. */
  reactions(number: number, signal: AbortSignal): Promise<OwnReactions>;
}

/** The host says that this account may not do this. Trying again changes nothing. */
export class NoAccessError extends Error {
  constructor() {
    super("The code host refused access.");
    this.name = "NoAccessError";
  }
}
