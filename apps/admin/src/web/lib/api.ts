/** Asks the server of this app. Its answers have the types that it gives them there. */

import { keepPreviousData, useQuery, type UseQueryResult } from "@tanstack/react-query";
import type { Area, AreaProblem, Problem } from "@af/admin-api";
import { TOKEN_KEY } from "@af/core/browser-session";

/** What is left of a type after its way through JSON. */
export type Json<T> = T extends Date
  ? string
  : T extends (infer U)[]
    ? Json<U>[]
    : T extends object
      ? { [K in keyof T]: Json<T[K]> }
      : T;

/** The path that this app is served under, as the page's <base> names it. */
export const BASE =
  typeof document === "undefined" ? "" : new URL(document.baseURI).pathname.replace(/\/+$/, "");

/**
 * What the pages of the chats keep when somebody signs in there. In a deployment they come from the
 * same origin, so that one sign-in does for both. On one machine there is none, and none is needed.
 */
function signIn(): Record<string, string> {
  try {
    const token = window.localStorage.getItem(TOKEN_KEY);
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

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

/** Nobody is signed in, or not any more. */
export const isSignedOut = (error: unknown) => error instanceof ApiError && error.status === 401;

/** Nobody answered at all: the app has ended, or starts again right now. */
export const isSilence = (error: unknown) => error instanceof ApiError && !error.status;

type Query = Record<string, string | number | boolean | null | undefined>;

async function ask<T>(path: string, init: RequestInit = {}): Promise<Json<T>> {
  let response: Response;
  try {
    response = await fetch(BASE + "/api" + path, {
      ...init,
      headers: { ...signIn(), ...init.headers },
    });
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

interface Options<T> {
  /** Asks again after so many milliseconds, which can depend on the last answer. */
  every?: number | false | ((last: Json<T> | undefined) => number | false);
  enabled?: boolean;
  /** Keeps the last answer while the next one loads. That suits a list, and not one thing of many. */
  keep?: boolean;
}

export function useApi<T>(
  path: string,
  query: Query = {},
  { every, enabled = true, keep = true }: Options<T> = {},
): UseQueryResult<Json<T>> {
  return useQuery({
    queryKey: [path, query],
    queryFn: ({ signal }) => get<T>(path, query, signal),
    placeholderData: keep ? keepPreviousData : undefined,
    refetchInterval: typeof every === "function" ? ({ state }) => every(state.data) : every,
    enabled,
  });
}
