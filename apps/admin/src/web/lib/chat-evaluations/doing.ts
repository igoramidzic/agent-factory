/** Who takes part in a test chat, what each of them does, and when each was busy. */

import { count } from "../format";
import type { CallMoment, Detail, Moment } from "./moments";
import { tallyOf, type Rated } from "./rated";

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
