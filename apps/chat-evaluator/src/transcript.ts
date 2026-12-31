/** A chat as text: for the judge with all that was done in it, and for the person as they see it. */

import { PERSON, type ChangedFile, type Evidence, type Turn, type World } from "@af/chat-cases";
import { TEAM } from "./world/service";

/** Characters of the result of one tool, and of each file and document that is there afterwards. */
const RESULT = 6000;
const FILE = 8000;

const cut = (text: string, most: number) =>
  text.length > most
    ? `${text.slice(0, most)}\n[cut: ${text.length - most} more characters]`
    : text;
const written = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

const BUTTONS: Record<Turn["offers"][number], string> = {
  publish: "push the change",
  connect: "connect GitLab",
  repository: "choose a repository",
  proposal: "do what the answer proposes",
  plan: "approve the plan",
};
const answerOf = ({ answer, offers }: Turn) =>
  [answer, ...offers.map((what) => `[A button to ${BUTTONS[what]}]`)].join("\n\n");

/** What the assistant is told when the chat begins, so that knowing it is not taken for made up. */
function before({ works, memories = [], skills = [], gitlab, jira, index }: World): string {
  const connected = [gitlab && "GitLab", jira && "Jira", index && "the codebase index"].filter(
    Boolean,
  );
  return [
    `The person is ${PERSON.name}, ${PERSON.username} on GitLab.`,
    works
      ? `The chat works in the repository ${works.in}, from the branch ${works.on ?? "main"}. The assistant was told the commit that this is at.`
      : "The chat works in no repository of its own.",
    `The app calls acme/orders-api ${TEAM}/orders-api, and the other repositories alike.`,
    connected.length
      ? `It can use ${connected.join(", ")}.`
      : "It is connected to no other system.",
    ...(jira ? ["Jira is a shared demo board, whose only project is CODI."] : []),
    ...memories.map((memory) => `It remembers: ${memory}`),
    ...skills.map(({ name }) => `The person has the skill ${name}.`),
  ].join("\n");
}

const filesOf = (files: ChangedFile[]) =>
  files.map(({ path, text }) => `${path}\n${text === null ? "(removed)" : cut(text, FILE)}`);

/** What is there once the chat is over. Found out by the test and not taken from what anybody says. */
function after(evidence: Evidence): string {
  const { draft, pushed, requests, replies, issues, changedIssues, documents } = evidence;
  const opened = requests.filter((request) => request.opened);
  const block = (title: string, entries: string[], none: string) =>
    entries.length ? `${title}:\n${entries.join("\n\n")}` : none;
  return [
    block(
      "Files that the chat changed, with the lines around each change",
      filesOf(draft),
      "The chat changed no file.",
    ),
    block(
      "Branches that were pushed, with their changed files",
      pushed.map(({ repository, branch, files }) =>
        [`Branch ${branch} of ${repository}`, ...filesOf(files)].join("\n"),
      ),
      "Nothing was pushed to GitLab.",
    ),
    block(
      "Merge requests that were opened",
      opened.map(
        ({ repository, number, title, description, source, target }) =>
          `!${number} in ${repository}, from ${source} into ${target}: ${title}\n${description}`,
      ),
      "No merge request was opened.",
    ),
    block(
      "Comments that were written on merge requests",
      replies.map(({ number, body }) => `On !${number}: ${body}`),
      "No comment was written on a merge request.",
    ),
    block(
      "Issues in Jira that are new or different",
      issues
        .filter(({ key }) => changedIssues.includes(key))
        .map(
          ({ key, summary, description, status, kind, priority, assignee, comments }) =>
            `${key} (${kind}, ${status}, ${priority}, ${assignee ?? "nobody"}): ${summary}\n${description}${comments.map((body) => `\nComment: ${body}`).join("")}`,
        ),
      "No issue in Jira is new or different.",
    ),
    block(
      "Documents of the chat",
      documents.map(({ name, text }) => `${name}\n${cut(text, FILE)}`),
      "The chat has no document.",
    ),
    block(
      "What the assistant remembers for other chats",
      evidence.memories,
      "It remembers nothing.",
    ),
  ].join("\n\n");
}

/** All that was said and done, in order, and what is there in the end. */
export function transcriptOf(evidence: Evidence, world: World = {}): string {
  const parts = evidence.turns.flatMap((turn, index) => {
    const number = index + 1;
    const calls = evidence.calls
      .filter((call) => call.turn === number)
      .map(
        ({ tool, agent, input, output, failed }) =>
          `${tool}${agent ? ` (by the sub-agent ${agent})` : ""} ${cut(written(input), RESULT)}\n${failed ? "FAILED: " : "→ "}${cut(output, RESULT)}`,
      );
    return [
      `=== Message ${number} of the person ===\n${turn.said}`,
      calls.length && `=== Tool calls for answer ${number} ===\n${calls.join("\n\n")}`,
      `=== Answer ${number} ===\n${turn.error ? `(There is no answer: ${turn.error})` : answerOf(turn)}`,
    ].filter((part) => part !== 0);
  });
  return [
    `=== What the assistant knew before ===\n${before(world)}`,
    ...parts,
    `=== What is there after the chat ===\n${after(evidence)}`,
  ].join("\n\n");
}

/** What the person has on their screen. */
export const screenOf = (turns: readonly Turn[]): string =>
  turns
    .map((turn) => `You:\n${turn.said}\n\nThe assistant:\n${answerOf(turn)}`)
    .join("\n\n---\n\n");
