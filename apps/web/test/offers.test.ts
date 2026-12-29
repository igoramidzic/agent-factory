import type { Draft, EventDto, ProposalOffer, PublicationOffer } from "@af/core/api-contract";
import { expect, it } from "vitest";
import { chatOffers } from "../src/lib/offers";
import { oldTask, taskDetail } from "./task-detail";

const task = taskDetail({ status: "completed", workflow: "conversation", turns: 2 });
const event = (seq: number, type: EventDto["type"], payload: EventDto["payload"]): EventDto => ({
  seq,
  type,
  payload,
  taskId: task.id,
  createdAt: task.createdAt,
});
const revision = crypto.randomUUID();
const draft: Draft = {
  id: task.id,
  publishable: true,
  headSha: null,
  history: [],
  checks: [],
  partial: null,
  base: { provider: "github", ref: "main", sha: "a".repeat(40) },
  latest: [],
  current: {
    id: revision,
    digest: "digest",
    turn: 2,
    action: "edit",
    parent: null,
    createdAt: "today",
    completedAt: "today",
  },
};
const publication: PublicationOffer = {
  revision,
  digest: "digest",
  message: "Rename the flag",
  request: { title: "Rename the flag", body: "Tests pass." },
};
const send: ProposalOffer = { label: "Send now", message: "Send the reply." };
const prompt = "Show me a retry example";
const answer = event(20, "task.completed", {
  turn: 2,
  promptSuggestion: prompt,
  publicationOffer: publication,
  proposalOffer: send,
});
const offers = (given: Partial<Parameters<typeof chatOffers>[0]> = {}) => {
  const events = given.events ?? [answer];
  return chatOffers({
    task,
    events,
    transition: events.at(-1),
    drafts: [draft],
    queued: false,
    ...given,
  });
};

it("offers what the latest answer came with", () => {
  expect(offers()).toEqual({ answer: 20, prompt, publication, draft, proposal: send });
  expect(offers({ events: [] })).toEqual({});
});

it.each([
  { when: "the chat went on to another turn", given: { task: { ...task, turns: 3 } } },
  { when: "another message waits", given: { queued: true } },
  { when: "the chat sets up a project", given: { task: { ...task, setupEnvironment: true } } },
  { when: "the task is from before chats", given: { task: oldTask({ turns: 2 }) } },
])("offers nothing once $when", ({ given }) => {
  expect(offers(given)).toEqual({ answer: 20 });
});

it("suggests a message before the task itself is known to be done, and nothing more", () => {
  const running = { ...task, status: "running" as const };
  expect(offers({ task: running })).toEqual({ answer: 20, prompt });
  // Something has happened since the answer, or the turn was stopped after it.
  expect(offers({ transition: undefined }).prompt).toBeUndefined();
  for (const status of ["failed", "cancelled"] as const)
    expect(offers({ task: { ...task, status } })).toEqual({ answer: 20 });
});

it.each([
  { what: "another revision", given: { ...draft, current: { ...draft.current!, id: "other" } } },
  { what: "other contents", given: { ...draft, current: { ...draft.current!, digest: "new" } } },
  { what: "an unfinished edit", given: { ...draft, partial: { turn: 2, files: 1 } } },
  { what: "a draft that cannot be published", given: { ...draft, publishable: false } },
  { what: "no draft", given: undefined },
])("does not offer to publish $what", ({ given }) => {
  expect(offers({ drafts: [given as Draft | undefined] })).toMatchObject({
    publication: undefined,
    proposal: send,
  });
});

it("offers to publish the repository it is about, whichever of the chat's that is", () => {
  const first = { ...draft, current: { ...draft.current!, id: "first", digest: "other" } };
  expect(offers({ drafts: [first, undefined, draft] })).toMatchObject({ publication, draft });
  expect(offers({ drafts: [first] })).toMatchObject({ publication: undefined, draft: undefined });
});

it("offers a sub-agent's work, but carries out nothing for it", () => {
  const agent = { parentId: task.id, name: "tests", ordinal: 1 };
  const given = offers({ task: { ...task, agent } });
  expect(given.prompt).toBe(prompt);
  expect(given.proposal).toBeUndefined();
});

it("offers what the answer proposed until the person says something else", () => {
  const pushed = event(25, "publication", { phase: "published" });
  expect(offers({ events: [answer, pushed] }).proposal).toEqual(send);
  const asked = event(26, "user.message", { text: "Wait." });
  expect(offers({ events: [answer, pushed, asked] }).proposal).toBeUndefined();
});

it("asks for GitLab once an answer needs it, and says the request again afterwards", () => {
  const needing = (continueRequest?: string) =>
    offers({
      events: [event(20, "task.completed", { turn: 2, connect: "gitlab", continueRequest })],
    }).connection;
  expect(needing("Open a merge request.")).toEqual({
    plugin: "gitlab",
    message: "GitLab is connected now.\n\nOpen a merge request.",
    required: expect.any(Boolean) as boolean,
  });
  // A skill only counts at the start of a message.
  expect(needing("/release the app")?.message).toBe("/release the app");
  const short = "GitLab is connected now. Go ahead with my request.";
  expect(needing()?.message).toBe(short);
  expect(needing("x".repeat(20_000))?.message).toBe(short);
  expect(offers().connection).toBeUndefined();
});
