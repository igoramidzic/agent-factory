/** How all three parts are doing. One that cannot be read does not hide the others. */

import { chatSummary, type ChatSummary } from "./chats";
import type { IndexState } from "./codebase-index/runs";
import { AreaError, type Area, type AreaProblem, type Database } from "./database";
import { reviewQueue, watched, type ReviewQueue, type WatchedScope } from "./reviews";

export type Look<T> =
  { data: T; problem: null } | { data: null; problem: AreaProblem; said: string };

export interface Overview {
  index: Look<IndexState>;
  reviews: Look<
    Omit<ReviewQueue, "rows"> & {
      /** The groups that it cannot get at. */
      blocked: Pick<WatchedScope, "provider" | "name" | "problem">[];
      watched: number;
    }
  >;
  chats: Look<ChatSummary>;
}

async function look<T>(area: Area, work: () => Promise<T | null>): Promise<Look<T>> {
  try {
    const data = await work();
    if (data) return { data, problem: null };
    return { data: null, problem: "missing", said: `The tables of the ${area} do not exist.` };
  } catch (error) {
    if (!(error instanceof AreaError)) throw error;
    return { data: null, problem: error.problem, said: error.said };
  }
}

export async function overview(
  database: Database,
  indexState: () => Promise<IndexState | null>,
): Promise<Overview> {
  const [index, reviews, chats] = await Promise.all([
    look("index", indexState),
    look("reviews", async () => {
      const { rows: _, ...queue } = await reviewQueue(database);
      const scopes = (await watched(database)).scopes.filter(({ watched }) => watched);
      const blocked = scopes.filter(({ problem }) => problem);
      return {
        ...queue,
        blocked: blocked.map(({ provider, name, problem }) => ({ provider, name, problem })),
        watched: scopes.length,
      };
    }),
    look("chats", () => chatSummary(database)),
  ]);
  return { index, reviews, chats };
}
