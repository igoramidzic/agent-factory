/** What happened in a test chat, put in order for whoever reads it. */

import { CircleCheckIcon, Clock3Icon, EyeIcon, ScanSearchIcon } from "lucide-react";
import type { ChatTrialDetail, Moment as MomentOf } from "@af/admin-api";
import type { Json } from "./api";
import { VERDICTS } from "./chat-evaluations";
import { count } from "./format";
import type { Word } from "./words";

type Detail = Json<ChatTrialDetail>;
export type Moment = Json<MomentOf>;
type Kind<K extends Moment["kind"]> = Extract<Moment, { kind: K }>;
export type PersonMoment = Kind<"person">;
export type StepMoment = Kind<"step">;
export type CallMoment = Kind<"call">;
export type AnswerMoment = Kind<"answer">;
export type WritingMoment = Kind<"writing">;
export type LookMoment = Kind<"look">;
export type Grade = Detail["grades"][number];

/** What stays of a text when all that Markdown, JSON and line breaks do to it is gone. */
export const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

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

export type Role = "person" | "agent" | "judge";
export interface Stretch {
  id: string;
  from: number;
  /** Null: it goes on. */
  to: number | null;
  /** A model works, a tool runs, or something came out wrong. */
  look: "model" | "tool" | "bad";
}

/** When each of them was busy. */
export function stretchesOf(moments: Moment[], role: Role): Stretch[] {
  return moments.flatMap((moment): Stretch[] => {
    const { id, at, seconds } = moment;
    const stretch = { id, from: at, to: seconds === null ? null : at + 1000 * seconds };
    if (role === "person")
      return moment.kind === "person" && moment.by === "model"
        ? [{ ...stretch, look: "model" }]
        : [];
    if (role === "judge")
      return moment.kind === "look"
        ? [{ ...stretch, look: moment.verdict === "missed" ? "bad" : "model" }]
        : [];
    if (moment.kind === "call") return [{ ...stretch, look: moment.failed ? "bad" : "tool" }];
    if (moment.kind !== "step") return [];
    return [{ ...stretch, look: moment.failure ? "bad" : moment.check ? "tool" : "model" }];
  });
}

/** The time that all of them share. Null: nobody kept it. */
export function spanOf(moments: Moment[], now: number): { from: number; to: number } | null {
  const timed = moments.filter(({ at }) => at > 0);
  if (!timed.length) return null;
  const from = Math.min(...timed.map(({ at }) => at));
  const ends = timed.map(({ at, seconds }) => (seconds === null ? now : at + 1000 * seconds));
  return { from, to: Math.max(from + 1000, ...ends) };
}

/** What somebody does now, or did. `busy`: right now. */
export interface Doing {
  text: string;
  busy: boolean;
  since?: number;
}

const usedTool = ({ tool, agent }: CallMoment) =>
  agent ? `${agent} uses ${tool}` : `Uses ${tool}`;

/** What goes on right now, by whom. Null: nothing has begun, so its chat service only starts. */
export function doingNow(moments: Moment[]): (Doing & { who: Role }) | null {
  const last = moments.at(-1);
  if (!last) return null;
  const look = moments.findLast((one) => one.kind === "look");
  if (look)
    return {
      who: "judge",
      text: look.look === 2 && look.seconds === null ? "Looks again" : "Grades",
      busy: true,
      since: look.at,
    };
  const talk = moments.findLast((one) => one.kind === "person" || one.kind === "answer")!;
  if (talk?.kind === "person" && talk.leaves)
    return { who: "judge", text: "Reads the chat", busy: true };
  if (talk?.kind === "answer") return { who: "agent", text: "Has answered", busy: false };
  if (talk?.kind === "person" && talk.seconds === null)
    return { who: "person", text: "Decides what to write", busy: true, since: talk.at };
  const calls = moments.filter((one) => one.kind === "call" && one.seconds === null);
  const call = calls.at(-1) as CallMoment | undefined;
  if (call) return { who: "agent", text: usedTool(call), busy: true, since: call.at };
  const writes = moments.some(({ kind }) => kind === "writing");
  const from = last.at + 1000 * (last.seconds ?? 0);
  return { who: "agent", text: writes ? "Writes" : "Thinks", busy: true, since: from };
}

/** What each of them does, or did in all. */
export function doingOf(
  role: Role,
  { moments, status, grades }: Pick<Detail, "moments" | "status" | "grades">,
  requirements: Rated[],
): Doing {
  const now = status === "running" ? doingNow(moments) : null;
  if (role === "judge") {
    const over = requirements.filter(({ verdict }) => verdict !== null);
    if (now?.who === "judge" && status === "running")
      return {
        text: moments.some(({ kind }) => kind === "look")
          ? `Has graded ${over.length} of ${requirements.length}`
          : now.text,
        busy: true,
      };
    if (status === "running" || status === "queued")
      return { text: "Waits for the end of the chat", busy: false };
    return { text: grades.length ? tallyOf(requirements) : "Graded nothing", busy: false };
  }
  if (now?.who === role) return now;
  if (role === "person") {
    const written = moments.filter((one) => one.kind === "person" && !one.leaves).length;
    return { text: written ? count(written, "message") : "Has not begun", busy: false };
  }
  const answers = moments.filter(({ kind }) => kind === "answer").length;
  const calls = moments.filter(({ kind }) => kind === "call").length;
  return {
    text:
      answers || calls ? `${count(answers, "answer")}, ${count(calls, "call")}` : "Has not begun",
    busy: false,
  };
}

export interface Rated {
  text: string;
  quality: string | null;
  guide: string | null;
  /** Null: the judge has not said yet. */
  verdict: Grade["verdict"] | null;
  word: Word;
  /** What it says, as far as it has. */
  because: string;
  quotes: string[];
  /** Once it is final, with what a person says to it. */
  grade: Grade | null;
}

const WAITS: Word = { label: "Waits", icon: Clock3Icon, tone: "quiet" };
const LOOKS: Word = { label: "Looks", icon: EyeIcon, tone: "busy" };
const AGAIN: Word = { label: "Looks again", icon: ScanSearchIcon, tone: "busy" };

/** What the judge makes of each requirement, also while it only looks. */
export function ratedOf({
  test,
  grades,
  moments,
  status,
}: Pick<Detail, "test" | "grades" | "moments" | "status">): Rated[] {
  const known = new Set(test.judged.map(({ text }) => text));
  const all = [
    ...test.judged,
    // The test chat asked for something else then.
    ...grades
      .filter(({ requirement }) => !known.has(requirement))
      .map(({ requirement, guide }) => ({ text: requirement, guide, quality: null })),
  ];
  return all
    .map((one): Rated => {
      const grade = grades.find(({ requirement }) => requirement === one.text) ?? null;
      if (grade) {
        const { verdict, ruling, because, quotes } = grade;
        const final = ruling ?? verdict;
        return { ...one, grade, verdict: final, word: VERDICTS[final], because, quotes };
      }
      return { ...one, grade: null, ...lookedAt(moments, one.text, status === "running") };
    })
    .filter(({ grade }) => grade || status === "running" || status === "queued");
}

/** One look that says it holds is enough. That it does not takes two. */
function lookedAt(
  moments: Moment[],
  requirement: string,
  running: boolean,
): Pick<Rated, "verdict" | "word" | "because" | "quotes"> {
  const looks = moments.filter(
    (one): one is LookMoment => one.kind === "look" && one.requirement === requirement,
  );
  const [first, second] = [
    looks.find(({ look }) => look === 1),
    looks.find(({ look }) => look === 2),
  ];
  const { because = "", quotes = [] } = first ?? {};
  const said = { because, quotes };
  if (!first || !running) return { verdict: null, word: WAITS, ...said };
  if (first.verdict === null) return { verdict: null, word: LOOKS, ...said };
  if (first.verdict === "missed" && !second?.verdict)
    return { verdict: null, word: AGAIN, ...said };
  const verdict =
    first.verdict !== "missed" || second?.verdict === "missed" ? first.verdict : "unclear";
  return { verdict, word: VERDICTS[verdict], ...said };
}

const KEPT: Word = { label: "The person kept to the brief", icon: CircleCheckIcon, tone: "good" };
/** Whether the person was played well, which the judge looks at before all else. Null: it did not say. */
export function characterOf({
  test,
  moments,
  status,
}: Pick<Detail, "test" | "moments" | "status">): { word: Word; because: string } | null {
  const known = new Set(test.judged.map(({ text }) => text));
  const look = moments.findLast(
    (one): one is LookMoment => one.kind === "look" && !known.has(one.requirement),
  );
  if (!look) return null;
  const { verdict, because } = look;
  if (verdict === null)
    return status === "running"
      ? { word: { ...LOOKS, label: "Did the person keep to the brief?" }, because }
      : null;
  if (verdict === "missed")
    return {
      word: { ...VERDICTS.missed, label: "The person did not keep to the brief" },
      because,
    };
  return { word: KEPT, because };
}

/** "5 hold, 1 does not, 1 not sure". */
export function tallyOf(requirements: Rated[]): string {
  const of = (which: Rated["verdict"]) =>
    requirements.filter(({ verdict }) => verdict === which).length;
  const [met, missed, unclear] = [of("met"), of("missed"), of("unclear")];
  return [
    `${met} ${met === 1 ? "holds" : "hold"}`,
    ...(missed ? [`${missed} ${missed === 1 ? "does" : "do"} not`] : []),
    ...(unclear ? [`${unclear} not sure`] : []),
  ].join(", ");
}

const textsOf = (moment: Moment): string[] => {
  if (moment.kind === "answer" || moment.kind === "person") return [moment.text];
  return moment.kind === "call" ? [wordsIn(moment.input), moment.output] : [];
};
const RANK: Partial<Record<Moment["kind"], number>> = { answer: 0, person: 1, call: 2 };

/** Finds where in the chat something was said, preferably in an answer. */
export function finderIn(moments: Moment[]): (quote: string) => string | null {
  const places = moments
    .filter(({ kind }) => kind in RANK)
    .toSorted((a, b) => RANK[a.kind]! - RANK[b.kind]!)
    .map((moment) => ({ id: moment.id, texts: textsOf(moment).map(letters) }));
  return (quote) => {
    const wanted = letters(quote);
    // Two letters stand everywhere.
    if (wanted.length < 3) return null;
    return places.find(({ texts }) => texts.some((text) => text.includes(wanted)))?.id ?? null;
  };
}

/** What the judge says about each place that it quotes. */
export function remarksOf(
  requirements: Rated[],
  find: (quote: string) => string | null,
): Map<string, Rated[]> {
  const remarks = new Map<string, Rated[]>();
  for (const requirement of requirements) {
    if (!requirement.verdict) continue;
    for (const id of new Set(requirement.quotes.map(find)))
      if (id) remarks.set(id, [...(remarks.get(id) ?? []), requirement]);
  }
  return remarks;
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

/** The place of some words within an element, whatever marks and lines lie between them. */
export function rangeOf(element: Element, quote: string): Range | null {
  const wanted = letters(quote);
  if (!wanted) return null;
  const at: { node: Text; offset: number }[] = [];
  let text = "";
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    for (const { index, 0: letter } of node.textContent!.matchAll(/[\p{L}\p{N}]/gu)) {
      // A letter can have more than one in lower case.
      for (const one of letter.toLowerCase()) {
        text += one;
        for (let unit = 0; unit < one.length; unit++)
          at.push({ node: node as Text, offset: index });
      }
    }
  const start = at[text.indexOf(wanted)];
  if (!text.includes(wanted) || !start) return null;
  const end = at[text.indexOf(wanted) + wanted.length - 1]!;
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, Math.min(end.offset + 1, end.node.length));
  return range;
}

/** The model that wrote the answer to a message, as its provider calls it. Null: nobody kept it. */
export const writerOf = (moments: Moment[], turn: number): string | null =>
  moments.findLast(
    (one): one is StepMoment =>
      one.kind === "step" && one.turn === turn && !one.agent && !one.check && !one.failure,
  )?.model ?? null;
