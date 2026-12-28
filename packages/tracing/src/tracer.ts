/** Turns spans into the rows that Braintrust shows as traces. */

import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import type { Content, Span, SpanOptions, SpanRecord, Tracer } from "@af/core";
import type { Place, Row } from "./braintrust";
import { presentable } from "./content";

/** Characters of a name or a setting. */
const FACT = 500;

export interface TracerOptions {
  put: (place: Place, row: Row) => void;
  /** Whether the words of people, models and files may leave the service. */
  content: boolean;
  /** Which part of the factory this is. */
  service: string;
  /** Told once that recording fails here. The work that is recorded goes on. */
  broken: (error: unknown) => void;
}

interface Position {
  place: Place;
  root: string;
  span: string;
  /** Without anyone's words. */
  private: boolean;
}

/** The same in every process, so that each can add to what another one began. */
const idFrom = (...names: string[]) =>
  createHash("sha256").update(JSON.stringify(names)).digest("hex").slice(0, 32);
const freshId = () => randomUUID().replaceAll("-", "");
const seconds = (ms: number) => ms / 1000;

function numbers(values: Record<string, number | null | undefined>) {
  return Object.entries(values).filter(
    (entry): entry is [string, number | null] =>
      entry[1] === null || (typeof entry[1] === "number" && Number.isFinite(entry[1])),
  );
}

export function createTracer({ put, content, service, broken }: TracerOptions): Tracer {
  const current = new AsyncLocalStorage<Position>();
  let told = false;
  /** Whatever goes wrong in here must not reach the work. */
  function guarded(action: () => void): void {
    try {
      action();
    } catch (error) {
      if (!told) broken(error);
      told = true;
    }
  }

  function fill(row: Row, at: Position, record: SpanRecord): void {
    const { facts, metrics, scores, error, ...words } = record;
    if (facts)
      for (const [name, value] of Object.entries(facts))
        if (value !== undefined)
          (row.metadata ??= {})[name] = typeof value === "string" ? value.slice(0, FACT) : value;
    if (metrics)
      for (const [name, value] of numbers(metrics))
        if (value !== null) (row.metrics ??= {})[name] = value;
    if (scores)
      for (const [name, value] of numbers(scores))
        (row.scores ??= {})[name] = value === null ? null : Math.min(1, Math.max(0, value));
    if (error) row.error = error;
    if (content && !at.private)
      for (const name of ["input", "output", "expected"] as const) {
        const said: Content | undefined = words[name];
        if (said) row[name] = presentable(said());
      }
  }

  function placed(options: SpanOptions): Position & { parent?: string } {
    const { trace, key, experiment } = options;
    const around = trace === undefined ? current.getStore() : undefined;
    const place = experiment?.name ?? around?.place ?? null;
    const root = around?.root ?? (trace === undefined ? freshId() : idFrom(trace));
    const parent = around?.span ?? (key === undefined ? undefined : root);
    const span = key !== undefined ? idFrom(root, key) : around ? freshId() : root;
    const isPrivate = options.private ?? around?.private ?? false;
    return { place, root, span, private: isPrivate, ...(parent && { parent }) };
  }

  /** A row with what every write says, so that it does not matter which one comes first. */
  function rowFor({ name, type }: SpanOptions, { root, span, parent }: ReturnType<typeof placed>) {
    const row: Row = {
      id: span,
      span_id: span,
      root_span_id: root,
      span_attributes: { name, ...(type && { type }) },
    };
    if (parent) row.span_parents = [parent];
    else row.metadata = { service };
    return row;
  }

  return {
    start(options): Span {
      const at = placed(options);
      const startedAt = options.startedAt ?? Date.now();
      let row = rowFor(options, at);
      let ended = false;
      guarded(() => {
        row.created = new Date(startedAt).toISOString();
        row.metrics = { start: seconds(startedAt) };
        fill(row, at, options);
        // Trials of one case are compared by it.
        if (options.experiment) row.input = { case: options.experiment.case };
        if (at.parent) return;
        // A trace shows as soon as it begins. What it is part of can take many minutes.
        put(at.place, { ...row, error: null });
        row = rowFor(options, at);
      });
      return {
        add(record) {
          if (!ended) guarded(() => fill(row, at, record));
        },
        within: (work) => current.run(at, work),
        end() {
          if (ended) return;
          ended = true;
          guarded(() => {
            (row.metrics ??= {}).end = seconds(Date.now());
            put(at.place, row);
          });
        },
      };
    },
    amend({ startedAt, endedAt, ...options }) {
      guarded(() => {
        const at = placed(options);
        const row = rowFor(options, at);
        fill(row, at, options);
        if (startedAt !== undefined) (row.metrics ??= {}).start = seconds(startedAt);
        if (endedAt !== undefined) (row.metrics ??= {}).end = seconds(endedAt);
        put(at.place, row);
      });
    },
  };
}
