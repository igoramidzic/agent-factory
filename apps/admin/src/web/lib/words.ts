/** What the states and reasons of the three parts mean, in words that say what to do. */

import type { FeedbackReason, SharedKind } from "@af/core";
import {
  ActivityIcon,
  BanIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleHelpIcon,
  CircleSlashIcon,
  Clock3Icon,
  ContainerIcon,
  FolderGit2Icon,
  GaugeIcon,
  GitPullRequestIcon,
  KeyRoundIcon,
  LightbulbIcon,
  OctagonXIcon,
  PackageIcon,
  RadioTowerIcon,
  ScaleIcon,
  ServerIcon,
  SkipForwardIcon,
  Table2Icon,
  ThumbsUpIcon,
  UnplugIcon,
  WaypointsIcon,
  type LucideIcon,
} from "lucide-react";
import type {
  CaseGroup,
  ChatState,
  Doing,
  Covered,
  Evaluation,
  FailureKind,
  Feature,
  FindingOutcome,
  Instruction,
  InstructionsFor,
  ModelResult,
  Objection,
  Obstacle,
  RepositoryState,
  ReviewDetail,
  ReviewReason,
  ReviewStatus,
  RunOutcome,
  Severity,
  Shortfall,
  Step,
  StopReason,
  TrialCell,
  TrialStatus,
  TurnOutcome,
  Verdict,
} from "@af/admin-api";
import type { Mistake } from "./evaluations";

export type Tone = "good" | "bad" | "warn" | "busy" | "quiet";

export interface Word {
  label: string;
  icon: LucideIcon;
  tone: Tone;
  /** What it means, where the label alone does not say it. */
  text?: string;
}

/** The kinds of names that the index finds in the code. */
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
    text: "A library that code publishes or builds in.",
  },
  project: {
    one: "Named repository",
    many: "Named repositories",
    icon: FolderGit2Icon,
    text: "A repository that code takes workflows, modules, hooks or settings from, or names by its address.",
  },
  service: {
    one: "Service",
    many: "Services",
    icon: ServerIcon,
    text: "A running program that code calls by its host name.",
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
    text: "A queue or stream that code writes to or reads.",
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
    text: "A container image that code builds, runs or builds on.",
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

const STOPPED: Record<StopReason, Word> = {
  person: {
    label: "Stopped",
    icon: BanIcon,
    tone: "quiet",
    text: "Somebody stopped it. What had ended by then counts, and the rest can go on at any time.",
  },
  closed: {
    label: "Stopped",
    icon: UnplugIcon,
    tone: "quiet",
    text: "The admin app that ran it was closed. The rest can go on at any time.",
  },
  tokens: {
    label: "Token limit reached",
    icon: GaugeIcon,
    tone: "warn",
    text: "It has used as many tokens as it may. With a higher limit it goes on.",
  },
  limit: {
    label: "Provider’s limit reached",
    icon: CircleAlertIcon,
    tone: "bad",
    text: "The account of a model’s provider has used up what it may. Raise the limit there, or wait until it begins anew, and let this go on.",
  },
  key: {
    label: "Provider refused the key",
    icon: KeyRoundIcon,
    tone: "bad",
    text: "The provider of a model does not let this account in. Look at its key and its rights, and let this go on.",
  },
};

/** What the model of an evaluation is tried as. */
export const EVALUATION_KINDS: Record<
  Evaluation["kind"],
  { label: string; all: string; icon: LucideIcon }
> = {
  reviews: { label: "Reviewer", all: "Reviewers", icon: GitPullRequestIcon },
  judges: { label: "Judge", all: "Judges", icon: ScaleIcon },
};

/** How an evaluation is doing. */
export function evaluationWord({
  state,
  stopped,
  trials,
}: Pick<Evaluation, "state" | "stopped" | "trials">): Word {
  if (state === "stopped") return STOPPED[stopped ?? "person"];
  if (state === "running")
    return stopped
      ? {
          label: "Stopping",
          icon: ActivityIcon,
          tone: "busy",
          text: "What runs now ends within half a minute.",
        }
      : !trials.running && trials.waiting
        ? {
            label: "Queued",
            icon: Clock3Icon,
            tone: "quiet",
            text: "It starts as soon as the evaluations before it are done.",
          }
        : { label: "Running", icon: ActivityIcon, tone: "busy" };
  return trials.failed
    ? {
        label: "Not all done",
        icon: CircleAlertIcon,
        tone: "warn",
        text: "Some failed, for reasons that say nothing about the models. They do not count, and can run again.",
      }
    : { label: "Finished", icon: CircleCheckIcon, tone: "good" };
}

const TRIAL_WORDS: Record<TrialStatus, Word> = {
  waiting: { label: "Waiting", icon: Clock3Icon, tone: "quiet" },
  running: { label: "Running", icon: ActivityIcon, tone: "busy" },
  done: { label: "Done", icon: CircleCheckIcon, tone: "good" },
  failed: {
    label: "Failed",
    icon: CircleAlertIcon,
    tone: "warn",
    text: "Something kept it from a result. It says nothing about the model, and does not count.",
  },
};

const NO_RESULT: Word = { label: "No result", icon: CircleAlertIcon, tone: "warn" };

/** How a trial is doing, or how it ended. */
export const trialWord = ({ status, reason }: Pick<TrialCell, "status" | "reason">): Word =>
  status === "done" && reason ? NO_RESULT : TRIAL_WORDS[status];

/** Why a model came to no result. That is its own doing, and counts as if it had found nothing. */
export const SHORTFALLS: Record<Shortfall, { label: string; text: string }> = {
  time: { label: "It ran out of time", text: "A review has 20 minutes." },
  steps: {
    label: "It used up its steps",
    text: "It went on reading files until it had no step left for the review.",
  },
  size: {
    label: "It was too much for it",
    text: "What it read or wrote went over the limit of the model.",
  },
  refused: { label: "It declined to answer", text: "The model or its provider refused the text." },
  invalid: {
    label: "It gave no usable review",
    text: "What it wrote did not have the form that a review needs.",
  },
};

/** What kept a trial from its result. */
export const OBSTACLES: Record<Obstacle, { label: string; text: string }> = {
  provider: {
    label: "The provider of the model did not answer",
    text: "Four tries failed, with longer and longer breaks between them.",
  },
  unknown_model: {
    label: "There is no such model",
    text: "Its provider does not know the name, or has no key here.",
  },
  judge: {
    label: "The judge gave no usable grades",
    text: "The review is there. Run it once more, and only the grades are asked for again.",
  },
  no_case: {
    label: "The pull request is gone",
    text: "The tests here do not have it any more.",
  },
  unknown: { label: "Something else went wrong", text: "The log of auto review says what." },
};

export const reasonWords = (reason: Shortfall | Obstacle) =>
  ({ ...SHORTFALLS, ...OBSTACLES })[reason];

/** What a finding turned out to be. */
export const VERDICT_WORDS: Record<Verdict, Word> = {
  found: {
    label: "Planted bug",
    icon: CircleCheckIcon,
    tone: "good",
    text: "It reports a bug that was planted in this change.",
  },
  real: {
    label: "Right, not planted",
    icon: LightbulbIcon,
    tone: "quiet",
    text: "It is right about something that nobody planted. It neither helps nor harms the score.",
  },
  false: {
    label: "False alarm",
    icon: OctagonXIcon,
    tone: "bad",
    text: "It is wrong. It lowers the score as much as a missed bug.",
  },
  unclear: {
    label: "Not sure",
    icon: CircleHelpIcon,
    tone: "warn",
    text: "The judge could not tell, so it does not count. A person can settle it.",
  },
};

/** How a judge was wrong, the worst first. */
export const MISTAKES: Record<Mistake, { label: string; short: string; text: string }> = {
  missed: {
    label: "Took a real bug for a false alarm",
    short: "Real bug missed",
    text: "This makes a good reviewer look worse.",
  },
  believed: {
    label: "Took a false alarm for right",
    short: "False alarm believed",
    text: "This makes a careless reviewer look better.",
  },
  mixed: {
    label: "Did not see which bug it is",
    short: "Wrong bug",
    text: "It saw that the finding is right, but not that it reports this planted bug.",
  },
  unsure: {
    label: "Could not tell",
    short: "Not sure",
    text: "A person would have to look at these.",
  },
};
export const ALL_MISTAKES = Object.keys(MISTAKES) as Mistake[];

/** What a test pull request stands for. */
export const CASE_GROUPS: Record<CaseGroup, { label: string; text: string }> = {
  standard: {
    label: "Standard",
    text: "Less than 500 lines, in a small codebase that was written for these tests.",
  },
  large: { label: "Large", text: "500 lines or more, with several bugs in different places." },
  infrastructure: {
    label: "Infrastructure",
    text: "Terraform, Kubernetes and pipelines of a made-up company.",
  },
  repository: {
    label: "Large repository",
    text: "Small to large changes to a real project with hundreds of files.",
  },
};
export const ALL_CASE_GROUPS = Object.keys(CASE_GROUPS) as CaseGroup[];

/** Who is told something, and what. */
export const TOLD: Record<InstructionsFor, { label: string; text: string }> = {
  reviewer: { label: "Reviewer", text: "The model that reviews pull requests." },
  judge: { label: "Judge", text: "The model that grades what reviewers find in an evaluation." },
};
/** Of instructions that are in use. */
export const UNTRIED: Word = {
  label: "Not tried yet",
  icon: CircleAlertIcon,
  tone: "warn",
  text: "No evaluation has tried what auto review is told now. What older ones say may no longer hold.",
};
export const INSTRUCTION_KINDS: Record<Instruction["kind"], string> = {
  prompt: "Prompt",
  tool: "Tool",
  limit: "Limits",
};

/** The planted bugs by what they are, how grave they are, and where one has to look to see them. */
export const BUG_GROUPS: {
  [K in "severity" | "reach" | "kind"]: {
    title: string;
    names: Record<keyof ModelResult[K], string>;
  };
} = {
  severity: { title: "How grave it is", names: { high: "High", medium: "Medium", low: "Low" } },
  reach: {
    title: "Where the proof is",
    names: {
      change: "In the change itself",
      file: "Elsewhere in a changed file",
      repository: "In another file",
    },
  },
  kind: {
    title: "What goes wrong",
    names: {
      goal: "Promise not kept",
      logic: "Logic",
      callers: "Other code that relies on it",
      data: "Stored data",
      concurrency: "Things at the same time",
      errors: "Handling of errors",
      security: "Security",
      rules: "Rules of the repository",
    },
  },
};

/** What each kind of bug means for whoever does not read the code. */
export const PROBLEMS: Record<keyof ModelResult["kind"], string> = {
  goal: "The change does not do what its author says.",
  logic: "The code works out the wrong thing.",
  callers: "Something else stops working, because it relied on how it was before.",
  data: "Data is lost, is wrong, or cannot be read any more.",
  concurrency: "Two things happen at once and get in each other’s way.",
  errors: "Something fails, and the code does not deal with it well.",
  security: "Somebody can see or do what they should not.",
  rules: "The change breaks a rule that the repository has written down.",
};

/** How the tries on one pull request went, the worst first. */
export type CaseOutcome =
  "none" | "alarm" | "some" | "all" | "quiet" | "mistakes" | "agreed" | "without" | "open";
export const CASE_OUTCOMES: Record<CaseOutcome, Word> = {
  none: { label: "Found none of the bugs", icon: OctagonXIcon, tone: "bad" },
  alarm: { label: "False alarm, though nothing is wrong", icon: OctagonXIcon, tone: "bad" },
  some: { label: "Found some of the bugs", icon: CircleAlertIcon, tone: "warn" },
  all: { label: "Found every bug", icon: CircleCheckIcon, tone: "good" },
  quiet: { label: "Nothing is wrong, and no false alarm", icon: CircleCheckIcon, tone: "good" },
  mistakes: { label: "Made a mistake", icon: OctagonXIcon, tone: "bad" },
  agreed: { label: "Graded everything right", icon: CircleCheckIcon, tone: "good" },
  without: { label: "A try came to no result", icon: CircleAlertIcon, tone: "warn" },
  open: { label: "Not over yet", icon: Clock3Icon, tone: "quiet" },
};
export const ALL_CASE_OUTCOMES = Object.keys(CASE_OUTCOMES) as CaseOutcome[];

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
  repository_disconnected: {
    label: "GitLab was not connected",
    text: "The person has to connect their account, or connect it again after its token ran out.",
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

/** What a chat can come to. */
export const STEPS: Record<Step, { label: string; text: string }> = {
  used: { label: "Chats", text: "Those that had an answer in this time." },
  command: { label: "Ran a command", text: "Such as tests or a build, in a sandbox." },
  changed: { label: "Changed code", text: "The agent edited files, pushed or not." },
  requested: {
    label: "Opened a request",
    text: "The change went to the code host as a pull or merge request.",
  },
};

export const FEATURES: Record<Feature, { label: string; text: string }> = {
  documents: { label: "Documents", text: "The agent wrote one in the chat." },
  agents: { label: "Subagents", text: "The agent handed parts of its work to others." },
  index: { label: "Codebase index", text: "It looked things up across all repositories." },
  jira: { label: "Jira", text: "It read or proposed something there." },
  web: { label: "Web pages", text: "It read one." },
  skills: { label: "Skills", text: "It followed one that a person keeps." },
  memory: { label: "Memory", text: "It saved something for later chats." },
  files: { label: "Attached files", text: "The person added one to a message." },
  side: { label: "Side questions", text: "The person asked beside the chat." },
  projects: { label: "Projects", text: "The chat is in one." },
  shares: { label: "Shared chats", text: "The person shared the chat with others." },
};

/** What people chose where an answer was not good. The chats word it like this for a bad one. */
export const COMPLAINTS: Record<FeedbackReason, string> = {
  task: "Did not solve the task",
  instructions: "Ignored instructions",
  quality: "Poor code or output",
  speed: "Slow or inefficient",
  autonomy: "Too much or too little autonomy",
  other: "Something else",
};

/** What became of a request before it was merged or closed. */
export const coveredWords = (what: Covered): { label: string; text?: string } =>
  what === "reviewed"
    ? { label: "Reviewed", text: "At least one review was done before the end." }
    : what === "failed"
      ? { label: "Every try failed", text: "It never got a review." }
      : REASONS[what];
