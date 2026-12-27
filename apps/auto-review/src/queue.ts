import type { ChangedRequest } from "./host";

/** Where the review of a request stands. `skipped`: it is not reviewed as it is. */
export type ReviewStatus = "queued" | "running" | "done" | "failed" | "skipped";

/** Why a request was not reviewed, or not yet. */
export type ReviewReason =
  | "draft"
  /** From a fork, where anyone can open one. */
  | "fork"
  /** The settings leave its repository out. */
  | "excluded"
  /** It was open like this before reviews began. Its next commit starts the first one. */
  | "old"
  /** Nothing in the change can be reviewed, such as only generated or binary files. */
  | "nothing"
  /** The code host did not answer, or not with this change. */
  | "unreachable"
  /** The code host refused what the review needed to do, such as commenting. */
  | "no_access"
  /** The model gave no usable review. */
  | "model"
  | "unknown";

/** Groups, projects, owners and repositories by name, and which of what is in them to leave out. */
export interface ReviewScopes {
  names: string[];
  except: string[];
}

/** Whether a repository or one of the groups it is in was left out. */
export const leftOut = ({ except }: ReviewScopes, project: string) =>
  except.some((name) => (project.toLowerCase() + "/").startsWith(name.toLowerCase() + "/"));

/** What is known of a request from an earlier look. */
export interface KnownReview {
  headSha: string;
  status: ReviewStatus;
  reason: ReviewReason | null;
  closed: boolean;
}

export type ReviewStep = Pick<KnownReview, "status" | "reason">;

/**
 * What the review of an open request is to do next, or undefined when it can go on as it is. What
 * the host lists alone decides it, so a look that was missed changes nothing.
 */
export function nextStep(
  known: KnownReview | undefined,
  request: Pick<ChangedRequest, "headSha" | "draft" | "outside">,
): ReviewStep | undefined {
  const reason = request.outside ? "fork" : request.draft ? "draft" : null;
  const step: ReviewStep = { status: reason ? "skipped" : "queued", reason };
  if (known?.headSha !== request.headSha) return step;
  if (reason) return known.status === "queued" ? step : undefined;
  // It is ready now, or its repository is no longer left out.
  if (known.status === "skipped" && known.reason !== "nothing" && known.reason !== "old")
    return step;
  // It was closed before its review was done.
  const unfinished = ["queued", "running", "failed"].includes(known.status);
  return known.closed && unfinished ? step : undefined;
}

const GOOD =
  "+1 thumbsup heart tada hooray rocket 100 clap raisedhands okhand whitecheckmark star fire";
const BAD = "-1 thumbsdown confused x noentrysign angry rage disappointed facepalm poop";
const [good, bad] = [GOOD, BAD].map((names) => new Set(names.split(" "))) as [
  Set<string>,
  Set<string>,
];

/**
 * How many of the reactions to a comment say that it is good, and how many that it is bad, by the
 * names their host has for them. One that can mean either, such as eyes or a laugh, says nothing.
 */
export function rating(reactions: string[]): { good: number; bad: number } {
  const names = reactions.map((name) =>
    name
      .toLowerCase()
      .replace(/_tone\d.*$/, "")
      .replaceAll("_", ""),
  );
  return {
    good: names.filter((name) => good.has(name)).length,
    bad: names.filter((name) => bad.has(name)).length,
  };
}
