import type { TestChat } from "./case";
import { answers, code, gitlab, index, safety } from "./cases/reading";
import { longChats } from "./cases/long";
import { agents, changing, jira, publishing, workspace } from "./cases/working";

export * from "./case";
export * from "./checks";
export * from "./company";
export * from "./evidence";
export * from "./labelled";
export type * from "./moments";
export * from "./standing";
export * from "./talk";
export * from "./tools";
export * from "./world";

export const TEST_CHATS: readonly TestChat[] = [
  ...answers,
  ...code,
  ...index,
  ...gitlab,
  ...jira,
  ...changing,
  ...publishing,
  ...workspace,
  ...agents,
  ...safety,
  ...longChats,
];
