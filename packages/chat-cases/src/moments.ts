/**
 * What happens in a test chat, one thing after the other, for whoever looks at it, also while it goes
 * on. The evidence is what the test and the judge go by. This also has who wrote what, with which
 * model, and when.
 */

import type { ToolCall, Turn } from "./evidence";

interface When {
  /** Stays the same while the moment goes on. */
  id: string;
  /** When it began, in milliseconds since 1970. */
  at: number;
  /** How long it took. Null: it goes on. */
  seconds: number | null;
}

/** A message of the person. While it is written it has no text yet. */
export interface PersonMoment extends When {
  kind: "person";
  turn: number;
  /** In a long chat, the topic that it is about, from 1. */
  topic?: number;
  /** Who chose the words. */
  by: "model" | "test";
  text: string;
  /** They pressed a button in place of writing. */
  presses?: "plan" | "suggestion";
  /** The names of the files that came with it. */
  files?: string[];
  /** What became of the topic before, as far as the person is concerned. */
  before?: "settled" | "givenUp";
  /** There is nothing left that they want, so there is no message. */
  leaves?: true;
}

/** One request to a model, with what it wrote. The tools that it asked for are moments of their own. */
export interface StepMoment extends When {
  kind: "step";
  turn: number;
  /** The name of the sub-agent that made it. */
  agent?: string;
  /** What its provider calls the model that answered. */
  model: string;
  text: string;
  tokens: { input: number; output: number; cached: number };
  /** Why no answer came. */
  failure?: string;
  /** The app asked by itself, and this is what for. */
  check?: string;
}

export interface CallMoment extends When, ToolCall {
  kind: "call";
}

/** What the agent is writing right now. */
export interface WritingMoment extends When {
  kind: "writing";
  turn: number;
  text: string;
}

/** An answer as the person got it. */
export interface AnswerMoment extends When, Pick<Turn, "error" | "cites" | "offers"> {
  kind: "answer";
  turn: number;
  text: string;
  /** Seconds from the message to the answer. */
  took: number;
}

/** The judge looks at one requirement. It looks again before something counts as missed. */
export interface LookMoment extends When {
  kind: "look";
  requirement: string;
  look: 1 | 2;
  /** Null while it looks. */
  verdict: "met" | "missed" | "unclear" | null;
  because: string;
  quotes: string[];
}

export type Moment =
  PersonMoment | StepMoment | CallMoment | WritingMoment | AnswerMoment | LookMoment;
