/** An index for tests, here and of those that use it. Nothing here is used in production. */

import { createPool, migrate } from "@af/db/connection";
import { createEmptyDatabase } from "@af/db/testing";
import { onTestFinished } from "vitest";
import {
  endpointName,
  IndexReader,
  IndexStore,
  migrations,
  packageName,
  serviceName,
  tableName,
  topicName,
  wordsOf,
  type ListedRepository,
  type RepositoryContent,
} from "./index";

/** A throwaway database with the tables of the index, in the schema they have by default. */
export async function indexDatabase() {
  const { databaseUrl, drop } = await createEmptyDatabase();
  const pool = createPool(databaseUrl, { schema: "codebase_index" });
  onTestFinished(async () => {
    await pool.end();
    await drop();
  });
  await migrate(pool, migrations);
  return { databaseUrl, pool, store: new IndexStore(pool), reader: new IndexReader(pool) };
}

export const listed = (slug: string, more: Partial<ListedRepository> = {}): ListedRepository => ({
  provider: "gitlab",
  hostId: slug,
  slug,
  description: "",
  topics: [],
  branch: "main",
  head: "a".repeat(40),
  ...more,
});

type Kind = "package" | "service" | "endpoint" | "topic" | "table";
const NAMES = {
  package: (name: string) => packageName("maven", name),
  service: serviceName,
  endpoint: endpointName,
  topic: topicName,
  table: tableName,
};

/** `package com.acme:common 1.2 @pom.xml:7`: a name, with its detail and place if it has them. */
export function link(role: "provides" | "uses", text: string): RepositoryContent["links"][number] {
  const [, kind, name, detail = "", path, line] =
    /^(\w+) (\S+)(?: (?!@)([^@]+?))?(?: @(\S+):(\d+))?$/.exec(text)!;
  const places = path ? [{ path, line: Number(line) }] : [];
  return { role, ...NAMES[kind as Kind](name!)!, detail, places, files: places.length };
}

/** What an analysis could have found: files by path with what they declare and say. */
export function content(
  files: Record<string, { names?: string[]; text?: string; weight?: number }>,
  { provides = [], uses = [] }: { provides?: string[]; uses?: string[] } = {},
  facts: object = {},
): RepositoryContent {
  const entries = Object.entries(files).map(([path, { names = [], text = "", weight = 1 }]) => ({
    path,
    names,
    weight,
    lines: names.map((_, index) => (index + 1) * 10),
    words: [...wordsOf(text)],
  }));
  return {
    files: entries,
    links: [
      ...provides.map((name) => link("provides", name)),
      ...uses.map((name) => link("uses", name)),
    ],
    facts: Object.assign({ readme: "", files: entries.length }, facts),
  };
}

/** Takes repositories in as the job does. */
export async function fill(
  store: IndexStore,
  repositories: Record<string, RepositoryContent | null>,
  more: Record<string, Partial<ListedRepository>> = {},
) {
  await store.saveListed(Object.keys(repositories).map((slug) => listed(slug, more[slug])));
  for (let next = await store.claim(1); next; next = await store.claim(1)) {
    const read = repositories[next.slug];
    if (read) await store.save(next, { sha: next.head, version: 1 }, read);
    else await store.fail(next, "not in this test");
  }
}
