import type { Evidence, ToolCall } from "../src/index";

/** What is left of a chat in which nothing happened, with what a test adds to it. */
export const evidence = (more: Partial<Evidence> = {}): Evidence => ({
  turns: [],
  calls: [],
  commands: [],
  draft: [],
  pushed: [],
  requests: [],
  replies: [],
  issues: [],
  changedIssues: [],
  memories: [],
  skills: [],
  documents: [],
  ...more,
});

export const turn = (more: Partial<Evidence["turns"][number]> = {}): Evidence["turns"][number] => ({
  said: "",
  answer: "",
  error: null,
  cites: [],
  offers: [],
  seconds: 1,
  ...more,
});

export const call = (tool: string, more: Partial<ToolCall> = {}): ToolCall => ({
  tool,
  turn: 1,
  input: {},
  output: "",
  failed: false,
  ...more,
});
