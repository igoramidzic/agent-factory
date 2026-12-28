/**
 * Tracing port: records what the agent did, so that people can look into it, compare models and
 * score the results. @af/tracing sends it to Braintrust and decides what may leave the service.
 * Without a tracer nothing is recorded. Work never waits for a tracer and never fails with it.
 */

import { AgentError } from "../agent/loop";
import { RepositoryError } from "./repository";
import { StoreError } from "./store";

/** Words that people, models or files wrote. Only asked for where a deployment records content. */
export type Content = () => unknown;

export interface SpanRecord {
  input?: Content;
  output?: Content;
  /** What the output should have been. */
  expected?: Content;
  /** Names, IDs, settings and fixed codes. They are always recorded, so nobody's words go here. */
  facts?: Record<string, string | number | boolean | null | undefined>;
  metrics?: Record<string, number | undefined>;
  /** From 0 to 1. Null takes back one that was given before. */
  scores?: Record<string, number | null | undefined>;
  /** A fixed code. An error's own words can hold a prompt or a credential. */
  error?: string;
}

export type SpanType = "task" | "llm" | "tool" | "function" | "eval" | "review";

/** A span that another process can find again. Without a key it is the first one of its trace. */
export interface SpanRef {
  /** Names the trace, such as by a chat and its turn. */
  trace?: string;
  /** Names a span within its trace, such as by the ID of a tool call. */
  key?: string;
}

export interface SpanOptions extends SpanRef, SpanRecord {
  name: string;
  type?: SpanType;
  /** When the work began, if that was before now. */
  startedAt?: number;
  /** Its words, and those of all that runs within it, are never recorded, whatever is set. */
  private?: boolean;
  /** The trace is one try of a test case in an experiment, and no real work. */
  experiment?: { name: string; case: string };
}

export interface Span {
  add(record: SpanRecord): void;
  /** Runs work whose own spans belong to this one. */
  within<T>(work: () => T): T;
  end(): void;
}

export interface Tracer {
  /** Without a trace it belongs to the span that runs now, or else begins a trace of its own. */
  start(options: SpanOptions): Span;
  /** Adds to a span that was recorded before, maybe by another process. */
  amend(options: SpanOptions & { endedAt?: number }): void;
}

const silent: Span = { add: () => undefined, within: (work) => work(), end: () => undefined };
const none: Tracer = { start: () => silent, amend: () => undefined };
let tracer = none;

/** Each process sets its own when it starts. Null: nothing is recorded any more. */
export function setTracer(next: Tracer | null): void {
  tracer = next ?? none;
}

export const isTracing = (): boolean => tracer !== none;
export const startSpan = (options: SpanOptions): Span => tracer.start(options);
export const amendSpan: Tracer["amend"] = (options) => tracer.amend(options);

/** What went wrong, as a fixed code. Provider errors may contain prompts and credentials. */
export function failureCode(error: unknown): string {
  if (error instanceof AgentError) return error.diagnostic ?? error.reason;
  if (error instanceof StoreError) return "store_" + error.code;
  if (error instanceof RepositoryError) return "repository_" + error.code;
  return "unknown";
}

function endedBy(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  return name === "AbortError"
    ? "aborted"
    : name === "TimeoutError"
      ? "timeout"
      : failureCode(error);
}

/** Records a piece of work, from its start to its end. */
export async function traced<T>(
  options: SpanOptions,
  work: (span: Span) => Promise<T>,
): Promise<T> {
  const span = startSpan(options);
  try {
    return await span.within(() => work(span));
  } catch (error) {
    span.add({ error: endedBy(error) });
    throw error;
  } finally {
    span.end();
  }
}
