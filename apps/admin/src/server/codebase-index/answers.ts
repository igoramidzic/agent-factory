/** What the agent of a chat gets for a question, word for word. */

import type { IndexReader } from "@af/codebase-index";
import { SHARED_KINDS, type CodebaseIndex } from "@af/core";
import { codebaseIndexTools } from "@af/core/agent-kit";
import { z } from "zod";
import type { Catalog } from "./catalog";

const asked = z.string().trim().min(1).max(200);
const optional = (schema: z.ZodType) =>
  z.preprocess((value) => value || null, schema.nullable()).default(null);
/** The four things that an agent can ask, each with what it needs. */
export const QUESTIONS = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("search_codebase_index"), query: asked }),
  z.object({
    tool: z.literal("describe_repository"),
    repository: asked,
    names: optional(z.enum(SHARED_KINDS)),
  }),
  z.object({ tool: z.literal("find_dependents"), repository: asked }),
  z.object({ tool: z.literal("find_references"), name: asked, filter: optional(asked) }),
]);
export type Question = z.infer<typeof QUESTIONS>;

export interface Answer {
  text: string;
  milliseconds: number;
}

type Track = Parameters<typeof codebaseIndexTools>[1];
/** The chats show each step of an agent and turn its errors into words. Here they stay errors. */
const plain: Track = async (_tool, _summary, work) => {
  const result = await work([]);
  return { content: typeof result === "string" ? result : result.content };
};

/** Asks as a person who may read every repository. A chat leaves out what its user may not. */
export async function answer(
  reader: IndexReader,
  { ids, repositories }: Catalog,
  { tool, ...input }: Question,
): Promise<Answer> {
  const readable = new Map(
    [...repositories].map(([id, { provider, slug }]) => [id, { provider, slug }]),
  );
  const index: CodebaseIndex = {
    repositories: () => Promise.resolve(readable),
    search: (query) => reader.search(query, ids),
    describe: (repository) => reader.describe(repository, ids),
    names: (repository, kind) => reader.names(repository, kind, ids),
    dependents: (repository) => reader.dependents(repository, ids),
    references: (name, filter) => reader.references(name, filter, ids),
  };
  const tools = codebaseIndexTools(index, plain, ({ provider, slug }) => `${provider}/${slug}`);
  const used = tools.find(({ name }) => name === tool)!;
  const started = performance.now();
  const { content } = await used.run(used.schema.parse(input), "admin");
  return { text: content, milliseconds: Math.round(performance.now() - started) };
}
