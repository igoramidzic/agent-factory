/** Asks the server of this app. Its answers have the types that it gives them there. */

import { keepPreviousData, useQuery, type UseQueryResult } from "@tanstack/react-query";
import type { Problem } from "../../server/app";
import type { Area, AreaProblem } from "../../server/database";

/** What is left of a type after its way through JSON. */
export type Json<T> = T extends Date
  ? string
  : T extends (infer U)[]
    ? Json<U>[]
    : T extends object
      ? { [K in keyof T]: Json<T[K]> }
      : T;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Set when one of the three parts cannot be read, and why. */
    readonly area?: Area,
    readonly problem?: AreaProblem,
  ) {
    super(message);
  }
}

/** Nobody answered at all: the app has ended, or starts again right now. */
export const isSilence = (error: unknown) => error instanceof ApiError && !error.status;

type Query = Record<string, string | number | boolean | null | undefined>;

async function ask<T>(path: string, init?: RequestInit): Promise<Json<T>> {
  let response: Response;
  try {
    response = await fetch("/api" + path, init);
  } catch {
    throw new ApiError("The admin app does not answer. Is it still running?", 0);
  }
  const body = (await response.json().catch(() => ({}))) as unknown;
  if (response.ok) return body as Json<T>;
  const { message, area, problem } = body as Partial<Problem>;
  throw new ApiError(
    message ?? `The admin app answered with an error (${response.status}).`,
    response.status,
    area,
    problem,
  );
}

export function address(path: string, query: Query = {}): string {
  const given = Object.entries(query).flatMap(([name, value]) =>
    value === undefined || value === null || value === "" || value === false
      ? []
      : [[name, String(value)]],
  );
  return given.length ? `${path}?${new URLSearchParams(given).toString()}` : path;
}

export const get = <T>(path: string, query?: Query, signal?: AbortSignal) =>
  ask<T>(address(path, query), { signal });

export const post = <T>(path: string, body: unknown = {}) =>
  ask<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

/** How often a page that shows what goes on right now asks again. */
export const LIVE_MS = 5000;

interface Options {
  /** Asks again after so many milliseconds. */
  every?: number | false;
  enabled?: boolean;
  /** Keeps the last answer while the next one loads. That suits a list, and not one thing of many. */
  keep?: boolean;
}

export function useApi<T>(
  path: string,
  query: Query = {},
  { every, enabled = true, keep = true }: Options = {},
): UseQueryResult<Json<T>> {
  return useQuery({
    queryKey: [path, query],
    queryFn: ({ signal }) => get<T>(path, query, signal),
    placeholderData: keep ? keepPreviousData : undefined,
    refetchInterval: every,
    enabled,
  });
}
