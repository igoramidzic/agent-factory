import type { TaskDto } from "@af/core";
import type { AgentFactoryClient } from "@af/client";
import { UsageError } from "./errors";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFIX = /^[0-9a-f-]{6,}$/i;
export const MIN_PREFIX = 6;

/** Pure part of prefix resolution, so the matching rules are testable without a client. */
export function matchTaskPrefix(tasks: readonly TaskDto[], prefix: string): TaskDto[] {
  const wanted = prefix.toLowerCase();
  return tasks.filter((task) => task.id.toLowerCase().startsWith(wanted));
}

/**
 * Accepts a full UUID or a unique prefix of at least 6 characters. Resolution is a
 * client-side convenience over `listTasks`; the server only ever sees full ids.
 */
export async function resolveTaskId(client: AgentFactoryClient, input: string): Promise<string> {
  const value = input.trim();
  if (UUID.test(value)) return value.toLowerCase();
  if (!PREFIX.test(value)) throw new UsageError(`"${input}" is not a task id.`);
  if (value.length < MIN_PREFIX) {
    throw new UsageError(`Task id prefix "${input}" is too short (need at least ${MIN_PREFIX}).`);
  }
  const { tasks } = await client.listTasks({ limit: 200 });
  const matches = matchTaskPrefix(tasks, value);
  const [only, second] = matches;
  if (!only) throw new Error(`No task matches "${input}".`);
  if (second) {
    const sample = matches
      .slice(0, 5)
      .map((t) => t.id.slice(0, 12))
      .join(", ");
    throw new Error(
      `"${input}" is ambiguous (${matches.length} tasks: ${sample}). Use more characters.`,
    );
  }
  return only.id;
}
