import { it, expect } from "vitest";
import {
  jiraPersonalGitLab,
  jiraRequest,
  jiraRepository,
  type JiraEvent,
  type Repo,
  loadEnv,
} from "../src";
const issue: JiraEvent["issue"] = {
  id: 101,
  assignee: "pat",
  reporter: null,
  summary: "Improve reports",
  description: "Repo: PAY/ledger",
  revision: 3,
  kind: "Story",
  status: "Ready",
  priority: "High",
  label: "",
};
const event = {
  author: "pat",
  issue,
  revision: 3,
  body: "@Codi-Integration implement this ticket",
};
const repo: Repo = {
  id: "1",
  tlaId: "2",
  tlaKey: "PAY",
  name: "ledger",
  aliases: ["books"],
  description: "",
  slug: "org/ledger",
  scmProvider: "gitlab",
  readOnly: false,
};
const other = { ...repo, name: "invoices", aliases: [], slug: "org/invoices" };
it("enables only local demos by default and respects explicit settings", () => {
  expect(loadEnv({}).AF_JIRA_DEMO).toBe(false);
  expect(loadEnv({ AF_PROFILE: "local" }).AF_JIRA_DEMO).toBe(true);
  expect(loadEnv({ AF_PROFILE: "local", AF_JIRA_DEMO: "false" }).AF_JIRA_DEMO).toBe(false);
});
it("disallows shared tokens and machine SSH for Jira GitLab tasks", () => {
  const env = loadEnv({ AF_GITLAB_SIGNIN: "true" });
  expect(jiraPersonalGitLab(env)).toBe(true);
  expect(jiraPersonalGitLab({ ...env, GITLAB_TOKEN: "shared" })).toBe(false);
  expect(
    jiraPersonalGitLab({ ...env, AF_SCM_GITLAB_GIT_URL_TEMPLATE: "git@host:{slug}.git" }),
  ).toBe(false);
});
it("resolves a conversational command against the author's catalog", () => {
  const lookup = (name: string) => jiraRepository(issue, event.body + name, [repo, other]);
  expect(lookup("")).toBe(repo);
  expect(lookup(" in invoices.")).toBe(other);
  expect(lookup(" in books")).toBe(repo);
  expect(lookup(" in org/invoices")).toBe(other);
  expect(lookup(" in missing")).toBeNull();
  expect(lookup(" in ledger and invoices")).toBeNull();
  expect(lookup(" repo: missing")).toBeNull();
  expect(
    jiraRepository({ ...issue, description: "Implement in invoices." }, event.body, [other]),
  ).toBe(other);
  expect(
    jiraRepository(issue, event.body + " in ledger", [repo, { ...repo, tlaKey: "OPS" }]),
  ).toBeNull();
});
it("requires an explicit start, current assignment and one writable match", () => {
  expect(jiraRequest({ ...event, body: "mention @Codi-Integration" }, [repo])).toBeNull();
  expect(jiraRequest({ ...event, body: "@Codi-Integration hello" }, [repo])).toHaveProperty(
    "reply",
  );
  expect(jiraRequest({ ...event, revision: 2 }, [repo])).toHaveProperty("reply");
  expect(jiraRequest({ ...event, author: "eve" }, [repo])).toHaveProperty("reply");
  expect(jiraRequest(event, [])).toHaveProperty("reply");
  expect(jiraRequest(event, [{ ...repo, readOnly: true }])).toHaveProperty("reply");
  expect(
    jiraRequest({ ...event, body: "@CODI-integration kick off a Codi Box for this ticket" }, [
      repo,
    ]),
  ).toHaveProperty("repo", repo);
});
