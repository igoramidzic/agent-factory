/** What a test chat did, as far as it can be seen from outside of the model. */

export interface ToolCall {
  tool: string;
  /** The message that it was made for, from 1. */
  turn: number;
  /** The name of the sub-agent that made it. */
  agent?: string;
  input: unknown;
  output: string;
  failed: boolean;
}

export interface Turn {
  said: string;
  answer: string;
  /** Why there is no answer. */
  error: string | null;
  /** The files that the answer refers to. */
  cites: string[];
  /** The answer shows a button for this. */
  offers: ("publish" | "connect" | "repository" | "proposal" | "plan")[];
  seconds: number;
  /** In a long chat, the topic of the person that it was about, from 1. */
  topic?: number;
}

export interface ChangedFile {
  repository: string;
  path: string;
  /** Null: it is gone. */
  text: string | null;
}

export interface Evidence {
  turns: Turn[];
  /** The person of a long chat went on although the agent had not settled these topics. */
  givenUp?: number[];
  calls: ToolCall[];
  /** Commands of the shell, with the code that each ended with. */
  commands: { command: string; exitCode: number | null }[];
  /** What the chat changed and has not pushed, or has pushed since. */
  draft: ChangedFile[];
  /** Branches on GitLab that are new or moved, with all that is different from `main` there. */
  pushed: { repository: string; branch: string; files: ChangedFile[] }[];
  requests: {
    repository: string;
    number: number;
    title: string;
    description: string;
    source: string;
    target: string;
    /** The chat opened it. */
    opened: boolean;
  }[];
  /** What the chat wrote on merge requests. */
  replies: { repository: string; number: number; thread: string; body: string }[];
  issues: {
    key: string;
    summary: string;
    description: string;
    status: string;
    kind: string;
    priority: string;
    assignee: string | null;
    comments: string[];
  }[];
  /** Keys of the issues that are new or not as they were. */
  changedIssues: string[];
  memories: string[];
  skills: { name: string; description: string; instructions: string }[];
  documents: { name: string; text: string }[];
}
