/** What the states and reasons of the three parts mean, in words that say what to do. */

import type { SharedKind } from "@af/core";
import {
  ActivityIcon,
  BanIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  Clock3Icon,
  ContainerIcon,
  FolderGit2Icon,
  OctagonXIcon,
  PackageIcon,
  RadioTowerIcon,
  ServerIcon,
  SkipForwardIcon,
  Table2Icon,
  UnplugIcon,
  WaypointsIcon,
  type LucideIcon,
} from "lucide-react";
import type { ChatState, Doing, FailureKind, TurnOutcome } from "../../server/chats";
import type { RepositoryState } from "../../server/codebase-index/repositories";
import type { RunOutcome } from "../../server/codebase-index/runs";
import type { FindingOutcome, ReviewReason, ReviewStatus, Severity } from "../../server/reviews";

export type Tone = "good" | "bad" | "warn" | "busy" | "quiet";

export interface Word {
  label: string;
  icon: LucideIcon;
  tone: Tone;
  /** What it means, where the label alone does not say it. */
  text?: string;
}

/** The kinds of names that tie repositories together. */
export const KINDS: Record<
  SharedKind,
  {
    one: string;
    many: string;
    icon: LucideIcon;
    text: string;
    /** What tells one state of it from another, where it is released in several. */
    version?: string;
  }
> = {
  package: {
    one: "Package",
    many: "Packages",
    version: "Version",
    icon: PackageIcon,
    text: "A library that one repository publishes and others build in.",
  },
  project: {
    one: "Shared repository",
    many: "Shared repositories",
    icon: FolderGit2Icon,
    text: "A repository that others take workflows, modules, hooks or settings from, or name by its address.",
  },
  service: {
    one: "Service",
    many: "Services",
    icon: ServerIcon,
    text: "A running program that others call by its host name.",
  },
  endpoint: {
    one: "Endpoint",
    many: "Endpoints",
    icon: WaypointsIcon,
    text: "A path of an HTTP API. {} stands for a part that changes, such as an ID.",
  },
  topic: {
    one: "Topic",
    many: "Topics",
    icon: RadioTowerIcon,
    text: "A queue or stream that some write to and others read.",
  },
  table: {
    one: "Table",
    many: "Tables",
    icon: Table2Icon,
    text: "A table or procedure of a database.",
  },
  image: {
    one: "Image",
    many: "Images",
    version: "Tag",
    icon: ContainerIcon,
    text: "A container image that one repository builds and others run or build on.",
  },
};

export const ALL_KINDS = Object.keys(KINDS) as SharedKind[];

export const REPOSITORY_WORDS: Record<RepositoryState, Word> = {
  current: {
    label: "Up to date",
    icon: CircleCheckIcon,
    tone: "good",
    text: "Nothing has changed since it was read.",
  },
  waiting: {
    label: "Waiting",
    icon: Clock3Icon,
    tone: "quiet",
    text: "It has changed, or an older version of the job read it. The next run reads it again.",
  },
  unread: {
    label: "Not read yet",
    icon: CircleDashedIcon,
    tone: "quiet",
    text: "It is on the code host, and no run has read it so far.",
  },
  failed: {
    label: "Could not be read",
    icon: OctagonXIcon,
    tone: "bad",
    text: "The last tries to read it failed. What was read before still answers.",
  },
  empty: {
    label: "Empty",
    icon: CircleDashedIcon,
    tone: "quiet",
    text: "It has no commits, so there is nothing to read.",
  },
};

export const RUN_WORDS: Record<RunOutcome, Word> = {
  running: { label: "Running", icon: ActivityIcon, tone: "busy" },
  done: { label: "Done", icon: CircleCheckIcon, tone: "good" },
  partly: {
    label: "Not all done",
    icon: CircleAlertIcon,
    tone: "warn",
    text: "Something could not be listed or read. The rest is up to date.",
  },
  stopped: {
    label: "Stopped",
    icon: BanIcon,
    tone: "quiet",
    text: "Somebody or the platform ended it. What it had read is kept, and the next run goes on.",
  },
  lost: {
    label: "Cut off",
    icon: UnplugIcon,
    tone: "bad",
    text: "Its process went away without a word, often for want of memory. What it had read is kept, and the next run goes on.",
  },
};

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
    text: "The settings of auto review leave it out with an exclamation mark.",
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
    text: "A later commit settled it.",
  },
  dismissed: {
    label: "Dismissed",
    icon: BanIcon,
    tone: "quiet",
    text: "Somebody resolved its thread or showed that it is wrong.",
  },
  open: {
    label: "Open",
    icon: CircleDashedIcon,
    tone: "quiet",
    text: "Nobody has settled it yet.",
  },
  left: {
    label: "Left open",
    icon: CircleAlertIcon,
    tone: "warn",
    text: "Its request was merged or closed with it.",
  },
};

export const CHAT_WORDS: Record<ChatState, Word> = {
  working: { label: "Working", icon: ActivityIcon, tone: "busy" },
  waiting: {
    label: "Waiting",
    icon: Clock3Icon,
    tone: "quiet",
    text: "All places are taken. It starts as soon as one is free.",
  },
  lost: {
    label: "Lost its process",
    icon: UnplugIcon,
    tone: "bad",
    text: "The process that worked on it has said nothing for half a minute. Another one takes it up again.",
  },
};

export const DOING: Record<Doing, string> = {
  answer: "Answering",
  command: "Running a command",
  push: "Pushing a change",
};

export const TURN_WORDS: Record<TurnOutcome, Word> = {
  answered: { label: "Answered", icon: CircleCheckIcon, tone: "good" },
  failed: { label: "Failed", icon: OctagonXIcon, tone: "bad" },
  stopped: { label: "Stopped", icon: BanIcon, tone: "quiet", text: "The person stopped it." },
};

/** Why an answer failed, and where an operator looks first. */
export const FAILURES: Record<FailureKind, { label: string; text: string }> = {
  model_request_failed: {
    label: "The request to the model failed",
    text: "Look at the quota, the key and the status of the model’s provider.",
  },
  timeout: {
    label: "The answer took too long",
    text: "It ran into the time limit of a turn. Many at once point to a slow model.",
  },
  repository_unreachable: {
    label: "The code host did not answer",
    text: "Look at the network between the service and the code host.",
  },
  repository: {
    label: "A repository could not be read",
    text: "Most often the person has no access to it, or their sign-in to the code host has run out.",
  },
  output_limit: {
    label: "The answer was cut off",
    text: "The model reached its limit for one reply.",
  },
  malformed_tool_call: {
    label: "The model asked for something unreadable",
    text: "It happens now and then. Many at once point to the model or its version.",
  },
  context_limit: {
    label: "The chat was too long for the model",
    text: "The person has to start a new chat.",
  },
  max_turns: {
    label: "The answer needed too many steps",
    text: "The person was asked to ask for a smaller part.",
  },
  refusal: { label: "The model declined to answer", text: "Nothing in the service is wrong." },
  unfinished: {
    label: "The answer could not be finished",
    text: "The log of the service says why.",
  },
  restarts: {
    label: "The service stopped again and again",
    text: "Its process went away several times during this answer. Look for restarts and for memory.",
  },
  publication: {
    label: "A push could not be prepared",
    text: "Look at the access to the repository and at its write policy.",
  },
  review: { label: "A review could not be finished", text: "The log of the service says why." },
  other: {
    label: "Another error",
    text: "Its text is not one of the service’s own, so it stays in the chat.",
  },
};

/** Why a command of a chat could not be run. */
export const COMMAND_FAILURES: Record<string, { label: string; text: string }> = {
  infrastructure: {
    label: "The sandbox broke",
    text: "Its container could not start or went away. Look at the sandbox provider and its memory.",
  },
  setup: {
    label: "Dependencies could not be installed",
    text: "Look at the access to the package registry, and at what the repository asks for.",
  },
  checkout: {
    label: "The repository could not be fetched",
    text: "Look at the access to the code host from the sandbox.",
  },
  timeout: { label: "The command took too long", text: "It ran into its time limit." },
  start: { label: "The command could not start", text: "Its program is missing in the sandbox." },
  restore: {
    label: "The workspace could not be restored",
    text: "What the chat had saved could not be put back.",
  },
  edit: { label: "An edit could not be applied", text: "The file had changed in the meantime." },
  uncertain: {
    label: "Nobody knows how it ended",
    text: "The process went away while the command ran.",
  },
  access: {
    label: "The person may not read the repository",
    text: "They lost access, or their sign-in has run out.",
  },
  expired: {
    label: "It waited too long",
    text: "No sandbox was free for half an hour. Allow more at once, or look for ones that hang.",
  },
};
