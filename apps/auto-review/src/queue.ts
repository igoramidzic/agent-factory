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
/** Where the two hosts have another name for the same one. GitLab's stands for both. */
const SAME: Record<string, string> = {
  thumbs_up: "thumbsup",
  "+1": "thumbsup",
  thumbs_down: "thumbsdown",
  "-1": "thumbsdown",
  hooray: "tada",
};

/** What people made of a comment with their reactions. */
export interface Rating {
  good: number;
  bad: number;
  /** All of them by name, also those that can mean either. */
  reactions: Record<string, number>;
}

/**
 * How many of the reactions to a comment say that it is good, and how many that it is bad, by the
 * names their host has for them. One that can mean either, such as eyes or a laugh, says nothing.
 */
export function rating(given: string[]): Rating {
  const reactions: Record<string, number> = {};
  for (const name of given) {
    const plain = name.toLowerCase().replace(/_tone\d.*$/, "");
    const known = SAME[plain] ?? plain;
    reactions[known] = (reactions[known] ?? 0) + 1;
  }
  const sum = (names: Set<string>) =>
    Object.entries(reactions).reduce(
      (sum, [name, count]) => sum + (names.has(name.replaceAll("_", "")) ? count : 0),
      0,
    );
  return { good: sum(good), bad: sum(bad), reactions };
}
