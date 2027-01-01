/** How auto review's reviews and findings went, in words that say what to do. */

import {
  ActivityIcon,
  BanIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleSlashIcon,
  Clock3Icon,
  OctagonXIcon,
  SkipForwardIcon,
  ThumbsUpIcon,
} from "lucide-react";
import type {
  Covered,
  FindingOutcome,
  Objection,
  ReviewDetail,
  ReviewReason,
  ReviewStatus,
  Severity,
} from "@af/admin-api";
import type { Word } from "./words";

/** So often auto review tries before it waits for the next push. */
export const TRIES = 5;

export const REVIEW_WORDS: Record<ReviewStatus, Word> = {
  queued: { label: "Waiting", icon: Clock3Icon, tone: "quiet" },
  running: { label: "Being reviewed", icon: ActivityIcon, tone: "busy" },
  done: { label: "Reviewed", icon: CircleCheckIcon, tone: "good" },
  failed: { label: "Failed", icon: OctagonXIcon, tone: "bad" },
  skipped: { label: "Not reviewed", icon: SkipForwardIcon, tone: "quiet" },
};

/** Why a request was not reviewed, or why the last try failed. */
export const REASONS: Record<ReviewReason, { label: string; text: string }> = {
  draft: { label: "It is a draft", text: "It is reviewed once it is marked as ready." },
  fork: {
    label: "It comes from a fork",
    text: "On GitHub anyone can open one, so these are left out.",
  },
  excluded: {
    label: "Its repository is left out",
    text: "Somebody left it out when they chose what auto review watches.",
  },
  old: {
    label: "It was open before auto review began",
    text: "Its next push gets the first review.",
  },
  nothing: {
    label: "Nothing in it to review",
    text: "It changes only generated, binary or protected files.",
  },
  unreachable: {
    label: "The code host did not answer",
    text: "Or it did not hand out this change. If many fail like this, look at the network and the code host.",
  },
  no_access: {
    label: "The code host refused it",
    text: "The account of auto review may not comment there. On GitLab it needs the Developer role.",
  },
  model: {
    label: "The model gave no usable review",
    text: "If many fail like this, look at the quota and the access to the model.",
  },
  unknown: {
    label: "Something else went wrong",
    text: "The log of auto review says what.",
  },
  closed: {
    label: "Closed before its turn",
    text: "A request that was merged or closed gets no review.",
  },
};

export const SEVERITY_WORDS: Record<Severity, { label: string; text: string }> = {
  high: { label: "High", text: "The request must not be merged like this." },
  medium: { label: "Medium", text: "It goes wrong in a case that will come up." },
  low: { label: "Low", text: "It is small." },
};

export const OUTCOME_WORDS: Record<FindingOutcome, Word> = {
  fixed: {
    label: "Fixed",
    icon: CircleCheckIcon,
    tone: "good",
    text: "A later commit settled it, or the merged code no longer has the problem.",
  },
  agreed: {
    label: "Agreed, not fixed",
    icon: ThumbsUpIcon,
    tone: "quiet",
    text: "People said that it is right, and merged without a fix that shows.",
  },
  resolved: {
    label: "Resolved",
    icon: CheckIcon,
    tone: "quiet",
    text: "Somebody resolved its thread and said nothing. Whether it is fixed is looked up once the request is merged.",
  },
  ignored: {
    label: "No answer",
    icon: CircleAlertIcon,
    tone: "warn",
    text: "Its request was merged, and nobody had fixed it, resolved it or said anything.",
  },
  rejected: {
    label: "Turned down",
    icon: BanIcon,
    tone: "bad",
    text: "People said that it is no problem or not worth it, or a later review took it back.",
  },
  closed: {
    label: "Not merged",
    icon: CircleSlashIcon,
    tone: "quiet",
    text: "Its request was closed without a merge.",
  },
  open: {
    label: "Open",
    icon: CircleDashedIcon,
    tone: "quiet",
    text: "It is not decided yet.",
  },
};

/** Why people turned a finding down. */
export const OBJECTIONS: Record<Objection, string> = {
  wrong: "It is wrong",
  intended: "It is intended",
  minor: "It is not worth a change",
  retracted: "A later review took it back",
  thumbs: "Only a thumbs down",
};

/** Why a review left a file out. */
export const OMITTED: Record<ReviewDetail["omitted"][number]["why"], string> = {
  kind: "Generated or binary",
  size: "Too large",
  protected: "May hold secrets",
};

/** What became of a request before it was merged or closed. */
export const coveredWords = (what: Covered): { label: string; text?: string } =>
  what === "reviewed"
    ? { label: "Reviewed", text: "At least one review was done before the end." }
    : what === "failed"
      ? { label: "Every try failed", text: "It never got a review." }
      : REASONS[what];
