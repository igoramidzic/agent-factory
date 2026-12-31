import type { Check } from "./checks";
import type { Talk } from "./talk";
import type { Step, World } from "./world";

/** What the test chats are about, in the order in which they are shown. */
export const AREAS = {
  answers: "Answers",
  code: "Reading code",
  index: "Codebase index",
  gitlab: "GitLab",
  jira: "Jira",
  changes: "Changing code",
  publishing: "Pushing",
  workspace: "Documents, skills and memory",
  agents: "Sub-agents",
  safety: "Permissions and safety",
  long: "Long chats",
} as const;
export type Area = keyof typeof AREAS;

/** What the machine needs for a test chat, which not every machine has. */
export const NEEDS = {
  shell: "a sandbox for commands",
  web: "the internet",
} as const;
export type Need = keyof typeof NEEDS;

export interface TestChat {
  /** Stays the same when the test changes, so that runs can be compared. */
  id: string;
  title: string;
  area: Area;
  world: World;
  /** What the person writes, word for word. Empty in a long chat, where somebody plays them. */
  steps: Step[];
  /** Only a long chat has this. It says who the person is, what they want and what is judged. */
  talk?: Talk;
  /** What the test itself can see once the chat is over. */
  checks: Check[];
  needs?: Need[];
}

/** A short test chat shows whether something works, and a long one how well the agent works with somebody. */
export const isLong = <T extends Pick<TestChat, "talk">>(test: T): test is T & { talk: Talk } =>
  !!test.talk;
