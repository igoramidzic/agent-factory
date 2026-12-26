import type { JiraWrite } from "../jira-plugin";

export interface JiraAccess {
  accessToken: string;
  cloudId: string;
  site: string;
}

export type JiraQuery =
  | { action: "search"; jql: string; nextPageToken: string | null }
  | { action: "issue" | "transitions"; issue: string }
  | { action: "comments"; issue: string; startAt: number }
  | { action: "projects"; query: string; startAt: number }
  | { action: "issueTypes"; project: string; startAt: number }
  | { action: "users"; query: string };

/** The agent receives a read-only port and a private proposal queue, never a write capability. */
export type JiraClient = (query: JiraQuery, signal: AbortSignal) => Promise<unknown>;
export interface JiraPlugin {
  client: JiraClient;
  /** The turn has turned to Jira, so what it says may rest on what it read there. */
  readonly used: boolean;
  demo?: boolean;
  propose: (write: JiraWrite) => Promise<void>;
}

const errors = {
  denied: "Check your Jira connection and permissions.",
  invalid: "Check the Jira fields, issue key or JQL.",
  unavailable: "Jira is unavailable. Try again later.",
  stale: "Check the current workflow with jira_transitions before proposing a transition.",
};
export class JiraError extends Error {
  constructor(readonly code: keyof typeof errors) {
    super(errors[code]);
  }
}
