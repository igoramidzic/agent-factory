import { IndexReader, prepareSchema } from "@af/codebase-index";
import type { CodebaseIndex, DiscoveryRepository, Env, RepositoryDiscovery } from "@af/core";
import { createPool, poolOptions } from "@af/db";

/** How long it holds whether there is an index. The job can make one at any time. */
const CHECKED_MS = 60_000;
/** Connections of its own: a slow question must not keep chats from being saved. */
const CONNECTIONS = 4;

/** The index as the person sees it whose repositories these are. Undefined: there is none. */
export type ConversationCodebaseIndex = (
  discovery: RepositoryDiscovery,
) => Promise<CodebaseIndex | undefined>;

/** Makes the schema for the job when its database user may not. Without it chats go on as well. */
export async function prepareCodebaseIndex(
  env: Pick<Env, "AF_CODEBASE_INDEX" | "AF_CODEBASE_INDEX_DB_SCHEMA" | "AF_CODEBASE_INDEX_WRITER">,
  pool: Parameters<typeof prepareSchema>[0],
  warn: (message: string) => void,
): Promise<void> {
  if (!env.AF_CODEBASE_INDEX || !env.AF_CODEBASE_INDEX_WRITER) return;
  try {
    await prepareSchema(pool, env.AF_CODEBASE_INDEX_DB_SCHEMA, env.AF_CODEBASE_INDEX_WRITER);
  } catch (error) {
    warn(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Reads what the job of `apps/codebase-index` keeps in a schema of its own. Chats go on as if there
 * was no index while it has not run, or when its schema may not be read.
 */
export function conversationCodebaseIndex(
  env: Pick<
    Env,
    | "AF_CODEBASE_INDEX"
    | "AF_CODEBASE_INDEX_DB_SCHEMA"
    | "DATABASE_URL"
    | "AF_DB_AUTH"
    | "AF_DB_HOST"
    | "AF_DB_USER"
    | "AF_DB_NAME"
  >,
  warn: (message: string) => void,
): { open: ConversationCodebaseIndex; close: () => Promise<void> } | undefined {
  if (!env.AF_CODEBASE_INDEX) return;
  const pool = createPool(env.DATABASE_URL, {
    ...poolOptions(env),
    schema: env.AF_CODEBASE_INDEX_DB_SCHEMA,
    max: CONNECTIONS,
  });
  const reader = new IndexReader(pool);
  let checked: { at: number; ready: Promise<boolean> } | undefined;
  let warned = false;
  function ready() {
    if (!checked || Date.now() - checked.at > CHECKED_MS)
      checked = {
        at: Date.now(),
        ready: reader.ready().catch((error: unknown) => {
          if (!warned) warn(error instanceof Error ? error.message : String(error));
          warned = true;
          return false;
        }),
      };
    return checked.ready;
  }

  async function open(discovery: RepositoryDiscovery) {
    if (!discovery.readable || !(await ready())) return;
    let access: Promise<Map<string, DiscoveryRepository>> | undefined;
    async function check() {
      const listed = await reader.repositories();
      const entries = await discovery.readable!(listed);
      return new Map(
        listed.flatMap(({ id }, index) => {
          const entry = entries[index];
          return entry ? [[id, entry] as const] : [];
        }),
      );
    }
    /** Asked once a turn, when the agent first needs it. After a failure the next call asks. */
    function repositories() {
      access ??= check().catch((error: unknown) => {
        access = undefined;
        throw error;
      });
      return access;
    }
    const ids = async () => [...(await repositories()).keys()];
    const index: CodebaseIndex = {
      repositories,
      search: async (query) => reader.search(query, await ids()),
      describe: async (repository) => reader.describe(repository, await ids()),
      names: async (repository, kind) => reader.names(repository, kind, await ids()),
      dependents: async (repository) => reader.dependents(repository, await ids()),
      references: async (name, filter) => reader.references(name, filter, await ids()),
    };
    return index;
  }
  return { open, close: () => pool.end() };
}
