/** How the chats are doing, in words that say what to do. */

import type { FeedbackReason } from "@af/core";
import {
  ActivityIcon,
  BanIcon,
  CircleCheckIcon,
  Clock3Icon,
  OctagonXIcon,
  UnplugIcon,
} from "lucide-react";
import type { ChatState, Doing, FailureKind, Feature, Step, TurnOutcome } from "@af/admin-api";
import type { Word } from "./words";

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
