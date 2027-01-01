/** What happened in a test chat, put in order for whoever reads it. */

import type { ChatTrialDetail, Moment as MomentOf } from "@af/admin-api";
import type { Json } from "../api";
import { letters } from "./quotes";

export type Detail = Json<ChatTrialDetail>;
export type Moment = Json<MomentOf>;
type Kind<K extends Moment["kind"]> = Extract<Moment, { kind: K }>;
export type PersonMoment = Kind<"person">;
export type StepMoment = Kind<"step">;
export type CallMoment = Kind<"call">;
export type AnswerMoment = Kind<"answer">;
export type WritingMoment = Kind<"writing">;
export type LookMoment = Kind<"look">;
export type Grade = Detail["grades"][number];

export type Block =
  /** What the person wants from here on. `became`: how that ended, once it has. */
  | { kind: "topic"; id: string; topic: number; became: PersonMoment["before"] }
  | PersonMoment
  /** What was done for an answer, in order. */
  | { kind: "work"; id: string; items: (StepMoment | CallMoment)[] }
  | WritingMoment
  | AnswerMoment;

/** All words in what a tool was given, whatever they are the value of. */
export function wordsIn(given: unknown): string {
  if (typeof given === "string") return given;
  if (typeof given !== "object" || given === null) return JSON.stringify(given) ?? "";
  return Object.values(given).map(wordsIn).join("\n");
}

/** The chat from its first message on. What the judge does stands beside it. */
export function blocksOf(moments: Moment[]): Block[] {
  const blocks: Block[] = [];
  const answers = moments
    .filter((one) => one.kind === "answer")
    .map(({ turn, text }) => ({ turn, text: letters(text) }));
  let topic: Extract<Block, { kind: "topic" }> | undefined;
  for (const moment of moments) {
    if (moment.kind === "look") continue;
    // What they are about to say stands at the end of the chat.
    if (moment.kind === "person" && moment.seconds === null) continue;
    if (moment.kind === "person") {
      if (topic && moment.before) topic.became = moment.before;
      if (moment.topic && moment.topic !== topic?.topic && !moment.leaves) {
        const id = `topic ${moment.topic}`;
        topic = { kind: "topic", id, topic: moment.topic, became: undefined };
        blocks.push(topic);
      }
      blocks.push(moment);
      continue;
    }
    if (moment.kind === "answer" || moment.kind === "writing") {
      blocks.push(moment);
      continue;
    }
    if (moment.kind === "step" && !moment.check && !moment.failure) {
      const text = letters(moment.text);
      // What only led to a call says nothing, and the answer has its last words itself.
      if (!text || (!moment.agent && answers.some((one) => one.text.startsWith(text)))) continue;
    }
    const last = blocks.at(-1);
    if (last?.kind === "work") last.items.push(moment);
    else blocks.push({ kind: "work", id: `work ${moment.id}`, items: [moment] });
  }
  return blocks;
}

/**
 * Where in the chat a moment is seen. Some have no place of their own, such as a request that only
 * led to calls: those are seen in what came next.
 */
export function seenAt(moments: Moment[], id: string): string | null {
  const places = new Set(
    blocksOf(moments).flatMap((block) =>
      block.kind === "work" ? block.items.map((item) => item.id) : [block.id],
    ),
  );
  const index = moments.findIndex((moment) => moment.id === id);
  if (index < 0) return null;
  return moments.slice(index).find((one) => places.has(one.id))?.id ?? null;
}

/** What a call is about, short enough for its line. */
export function gistOf(input: unknown): string {
  if (typeof input === "string") return input;
  if (typeof input !== "object" || input === null) return "";
  const given = input as Record<string, unknown>;
  const first = ["path", "command", "query", "pattern", "url", "name", "title", "issue"].find(
    (name) => typeof given[name] === "string" && given[name],
  );
  if (first) return given[first] as string;
  const { project, number } = given;
  if (typeof project === "string" && typeof number === "number") return `${project}!${number}`;
  for (const value of Object.values(given)) {
    if (typeof value === "string" && value) return value;
    if (typeof value === "number") return String(value);
    if (Array.isArray(value) && value.length) {
      const all = [...new Set(value.map(gistOf).filter(Boolean))];
      if (all.length) return all.join(", ");
    }
  }
  return "";
}

/** The model that wrote the answer to a message, as its provider calls it. Null: nobody kept it. */
export const writerOf = (moments: Moment[], turn: number): string | null =>
  moments.findLast(
    (one): one is StepMoment =>
      one.kind === "step" && one.turn === turn && !one.agent && !one.check && !one.failure,
  )?.model ?? null;
