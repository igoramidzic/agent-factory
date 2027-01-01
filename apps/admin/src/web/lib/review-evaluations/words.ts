/** The states, results and tests of auto review's evaluations, in words. */

import {
  ActivityIcon,
  BanIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  Clock3Icon,
  GaugeIcon,
  GitPullRequestIcon,
  KeyRoundIcon,
  LightbulbIcon,
  OctagonXIcon,
  ScaleIcon,
  UnplugIcon,
  type LucideIcon,
} from "lucide-react";
import type {
  CaseGroup,
  Evaluation,
  Instruction,
  InstructionsFor,
  ModelResult,
  Obstacle,
  Shortfall,
  StopReason,
  TrialCell,
  TrialStatus,
  Verdict,
} from "@af/admin-api";
import type { Word } from "../words";
import type { Mistake } from "./results";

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
