/** Holds one test chat with the service, as a person at the web app would, and gathers what came of it. */

import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  isLong,
  type Evidence,
  type PersonMoment,
  type Step,
  type TestChat,
  type Turn,
} from "@af/chat-cases";
import type { AgentFactoryClient } from "@af/client";
import type { LanguageModel } from "@af/core";
import {
  conversationEventSchema,
  planMarkdown,
  planReplies,
  type EventDto,
  type TaskDetailDto,
} from "@af/core/api-contract";
import { draftOf, leftSince, snapshot } from "./left-behind";
import { talk, type Move } from "./person";
import { Broken, TEAM, type Service } from "./world/service";
import { UNTOLD, type Story } from "./story";
import { momentsOf, readTraces, type Failure } from "./traces";

/** One answer may take this long. */
const TURN_MS = 10 * 60_000;
const STOPPED = new Set(["completed", "failed", "cancelled"]);

export interface Outcome {
  evidence: Evidence;
  /** Why the model could not answer, when that was not its own fault. */
  failure: Failure | null;
  tokens: { input: number; output: number; cached: number };
  /** The app itself went wrong: it ended, or asked its hosts for what nobody expected. */
  problems: string[];
}

export async function hold(
  chat: TestChat,
  service: Service,
  {
    person,
    story = UNTOLD,
    signal,
  }: {
    /** Plays the person of a long chat. */
    person?: LanguageModel | undefined;
    /** Told what happens while it happens. */
    story?: Story;
    signal: AbortSignal;
  },
): Promise<Outcome> {
  const { client, model, gitlab, traces } = service;
  const before = await snapshot(client, gitlab, chat);
  const turns: Turn[] = [];
  let task: TaskDetailDto | undefined;
  /** The last event that was looked at. */
  let seen = 0;
  let plan: number | undefined;
  const { works, project } = chat.world;
  const givenUp: number[] = [];
  const long = isLong(chat);
  if (long && !person) throw new Error(`Nobody plays the person of ${chat.id}.`);
  const moves = long
    ? talk(chat.talk, turns, givenUp, { model: person!, signal })
    : chat.steps.map((step): Partial<Move> & Pick<Move, "step"> => ({ step }));
  const agentsOf = ({ agents = [] }: TaskDetailDto) =>
    new Map(agents.map(({ taskId, name }) => [taskId, name]));
  /** Tells what the agent has done so far. */
  const tell = async (task: TaskDetailDto, turn: number) => {
    const work = momentsOf(traces.rows(), task.id, agentsOf(task));
    story.show(...work);
    const text = STOPPED.has(task.status) ? "" : writtenNow(await allEvents(client, task.id, seen));
    // Once it is whole, it is a part of the work.
    if (text && !work.some((one) => one.kind === "step" && one.text.includes(text)))
      story.show({ kind: "writing", id: "writing", at: Date.now(), seconds: null, turn, text });
    else story.drop("writing");
  };
  /** The person's next message, which a model may have to think about first. */
  const begins = () => {
    const turn = turns.length + 1;
    const next = { kind: "person" as const, id: `person ${turn}`, at: Date.now(), turn };
    const last = turns.at(-1)?.topic;
    if (long && last) story.show({ ...next, seconds: null, by: "model", text: "", topic: last });
    return (more: Partial<PersonMoment>) =>
      story.show({
        ...next,
        seconds: (Date.now() - next.at) / 1000,
        by: "test",
        text: "",
        ...more,
      });
  };
  const became = (topic: number) => (givenUp.includes(topic) ? "givenUp" : "settled");
  let write = begins();

  for await (const { step, topic, own } of moves) {
    if ("approve" in step && plan === undefined) break; // There is nothing to approve.
    const last = turns.at(-1)?.topic;
    write({
      ...(own && { by: "model" }),
      text: "say" in step ? step.say : "",
      ...("approve" in step && { presses: "plan" }),
      ...("take" in step && { presses: "suggestion" }),
      ...("files" in step && step.files && { files: step.files.map(({ name }) => name) }),
      ...(topic && { topic }),
      ...(topic && last && topic !== last && { before: became(last) }),
    });
    const attachment = await upload(client, step);
    const planning = "plan" in step && step.plan;
    const text = "say" in step ? step.say : "approve" in step ? planReplies.approve : "";
    const turn = {
      intent: works || project ? ("edit" as const) : ("ask" as const),
      ...(planning && { planning }),
      ...(attachment && { attachment }),
    };
    const started = Date.now();
    if ("take" in step) task = await takeSuggestion(service, step.for, signal);
    else if (!task)
      task = await client.createConversation({
        requestId: randomUUID(),
        prompt: text,
        model,
        turn,
        ...(works && {
          tla: TEAM,
          repo: works.in.split("/").at(-1)!,
          ...(works.on && { baseBranch: works.on }),
        }),
      });
    else {
      await client.sendMessage(task.id, {
        requestId: randomUUID(),
        text,
        turn: { ...turn, ...("approve" in step && { approvesPlan: plan }) },
      });
    }
    const id = task.id;
    const { length } = turns;
    // Whoever looks on must not disturb the chat.
    task = await finished(service, id, signal, (now) => tell(now, length + 1).catch(() => {}));
    const events = await allEvents(client, id, seen);
    seen = events.at(-1)?.seq ?? seen;
    const {
      turn: held,
      answer,
      planned,
    } = readTurn(text || task.prompt, task, events, (Date.now() - started) / 1000);
    turns.push(topic === undefined ? held : { ...held, topic });
    plan = planned?.seq;
    const { error, cites, offers, seconds } = held;
    story.drop("writing");
    story.show({
      kind: "answer",
      id: `answer ${turns.length}`,
      at: Date.now(),
      seconds: 0,
      turn: turns.length,
      text: answer,
      error,
      cites,
      offers,
      took: seconds,
    });
    if (error) break; // What follows builds on an answer that is not there.
    write = begins();
  }
  const topicOfLast = turns.at(-1)?.topic;
  if (topicOfLast && !turns.at(-1)!.error)
    write({ by: "model", topic: topicOfLast, before: became(topicOfLast), leaves: true });

  const main = task!.id;
  const recorded = await readTraces(traces, main, agentsOf(task!));
  // The last rows came after the last answer.
  story.show(...momentsOf(traces.rows(), main, agentsOf(task!)));
  const after = await snapshot(client, gitlab, chat);
  const [documents, draft] = await Promise.all([
    client
      .documents(main)
      .then((all) => Promise.all(all.map(({ id }) => client.document(main, id)))),
    draftOf(client, main, chat.world),
  ]);
  return {
    evidence: {
      turns,
      ...(long && { givenUp }),
      calls: recorded.calls,
      commands: recorded.commands,
      draft,
      ...leftSince(before, after),
      documents: documents.map(({ name, content }) => ({ name, text: content })),
    },
    failure: recorded.failure,
    tokens: recorded.tokens,
    problems: gitlab.unknown.map((call) => "Asked GitLab for what the test does not know: " + call),
  };
}

async function upload(client: AgentFactoryClient, step: Step) {
  if (!("files" in step) || !step.files) return;
  const files = await Promise.all(
    step.files.map((file) => client.uploadChatFile({ kind: "text", ...file })),
  );
  return { kind: "uploads" as const, ids: files.map(({ id }) => id) };
}

const SUGGESTS_MS = 3 * 60_000;
/** Waits for what the app finds in the open merge requests by itself, and begins a chat from it. */
async function takeSuggestion({ client, model }: Service, number: number, signal: AbortSignal) {
  const [project] = await client.projects();
  for (const until = Date.now() + SUGGESTS_MS; ; await sleep(1000, undefined, { signal })) {
    const { suggestions } = await client.projectSuggestions(project!.id);
    const found = suggestions.find(({ request }) => request.number === number);
    if (found)
      return client.startSuggestion(project!.id, found.id, { requestId: randomUUID(), model });
    if (Date.now() > until) throw new NoSuggestion(number);
  }
}

/** The app or the model saw nothing to do on a merge request that needs something. */
export class NoSuggestion extends Error {
  constructor(number: number) {
    super(`The app suggested nothing for merge request ${number}.`);
  }
}

/** What the agent has written since its last call. A note comes whole, and is told with the work. */
function writtenNow(events: EventDto[]): string {
  let text = "";
  for (const event of events) {
    const parsed = conversationEventSchema.safeParse(event);
    if (!parsed.success) continue;
    if (parsed.data.type === "agent.tool") text = "";
    if (parsed.data.type === "agent.message")
      text = parsed.data.payload.note ? "" : text + parsed.data.payload.text;
  }
  return text.trim();
}

/** Waits until the chat and all of its sub-agents rest. `onLook`: told how it stands meanwhile. */
async function finished(
  { client, exitCode, output }: Service,
  id: string,
  signal: AbortSignal,
  onLook: (task: TaskDetailDto) => Promise<void>,
) {
  for (const until = Date.now() + TURN_MS; ; await sleep(500, undefined, { signal })) {
    if (exitCode() !== undefined) throw new Broken("The chat service ended: " + output());
    const task = await client.getTask(id);
    await onLook(task);
    const waits = task.agents?.some(({ status }) => !STOPPED.has(status));
    if (STOPPED.has(task.status) && !waits) {
      // A report of a sub-agent starts the next turn a moment after it ended.
      if (!task.agents?.length) return task;
      await sleep(1500, undefined, { signal });
      const again = await client.getTask(id);
      if (STOPPED.has(again.status)) return again;
    }
    if (Date.now() > until) return client.cancel(id);
  }
}

async function allEvents(client: AgentFactoryClient, id: string, after: number) {
  const events: EventDto[] = [];
  for (;;) {
    const page = await client.listEvents(id, { after: events.at(-1)?.seq ?? after, limit: 500 });
    events.push(...page.events);
    if (page.events.length < 500) return events;
  }
}

function readTurn(said: string, task: TaskDetailDto, events: EventDto[], seconds: number) {
  const completed = events.flatMap((event) => {
    const parsed = conversationEventSchema.safeParse(event);
    return parsed.success && parsed.data.type === "task.completed" ? [parsed.data] : [];
  });
  const last = completed.at(-1);
  const offers: Turn["offers"] = [];
  for (const { payload } of completed) {
    if (payload.publicationOffer) offers.push("publish");
    if (payload.connect) offers.push("connect");
    if (payload.chooseRepository || payload.workIn) offers.push("repository");
    if (payload.proposalOffer) offers.push("proposal");
    if (payload.plan) offers.push("plan");
  }
  const error =
    task.status === "completed" && last
      ? null
      : (task.error ?? `The turn ended as ${task.status} without an answer.`);
  const plan = last?.payload.plan;
  const turn: Turn = {
    said,
    answer: [last?.payload.summary, plan && JSON.stringify(plan)].filter(Boolean).join("\n\n"),
    error,
    cites: [
      ...new Set(
        completed.flatMap(({ payload }) => (payload.citations ?? []).map(({ path }) => path)),
      ),
    ],
    offers: [...new Set(offers)],
    seconds,
  };
  const answer = [last?.payload.summary, plan && planMarkdown(plan)].filter(Boolean).join("\n\n");
  /** `answer`: as the person sees it. `planned`: where they can approve a plan. */
  return { turn, answer, planned: plan && { seq: last.seq } };
}
