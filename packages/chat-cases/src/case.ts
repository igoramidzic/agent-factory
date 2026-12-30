import type { Check } from "./checks";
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
  steps: Step[];
  checks: Check[];
  needs?: Need[];
}
