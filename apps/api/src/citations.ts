/** The lines behind a citation of an answer or a document, read again with the person's own access. */

import {
  citedFileQuerySchema,
  conversationEventSchema,
  parseState,
  readCitedFile,
  type ChatSource,
  type CitedFile,
  type Task,
} from "@af/core";
import type { FastifyInstance } from "fastify";
import { READ_MS } from "./catalog";
import { toEventDto } from "./dto";
import { HttpError } from "./errors";
import { parse } from "./http";
import type { Service } from "./service";

const missing = () => new HttpError(404, "not_found", "This source is unavailable.");

export function registerCitations(api: FastifyInstance, service: Service) {
  const { store, ownTask, privateRepositories, discovery, citedDraft } = service;

  /** Only what an answer or a document cites. The caller cannot supply a file path or revision. */
  async function savedCitation(task: Task, seq: number, index: number) {
    const [event] = await store.listEvents(task.id, seq - 1, 1);
    if (!event || event.seq !== seq) throw missing();
    const read = conversationEventSchema.safeParse(toEventDto(event)).data;
    const citation =
      read?.type === "task.completed"
        ? read.payload.citations?.[index]
        : read?.type === "agent.tool"
          ? read.payload.sources?.[index]?.citation
          : undefined;
    if (!citation) throw missing();
    return citation;
  }

  /** The chat may work elsewhere since. A commit exists in one of its repositories. */
  async function places(task: Task, repository: string | undefined) {
    const working = task.repoId ? await store.getRepo(task.repoId) : null;
    const all: { name: string | null; context?: ChatSource }[] = [
      { name: working && working.tlaKey + "/" + working.name },
      ...(task.options.contextRepos ?? []).map((context) => ({
        name: context.tla + "/" + context.repo,
        context,
      })),
    ];
    return repository ? all.filter(({ name }) => name === repository) : all;
  }

  api.get("/tasks/:id/source", async (request): Promise<CitedFile> => {
    const task = await ownTask(request);
    const { seq, index } = parse(citedFileQuerySchema, request.query);
    if (task.options.workflow !== "conversation" || !privateRepositories) throw missing();
    const citation = await savedCitation(task, seq, index);
    const signal = AbortSignal.timeout(READ_MS);
    // A discovery citation belongs to where it was made, even after the owner
    // has chosen a different project to work in.
    if (citation.discovery) {
      if (!discovery || citation.draftRevision) throw missing();
      try {
        const access = discovery(task.requesterId, signal).access(citation.discovery, citation.sha);
        return await readCitedFile(access, citation, signal);
      } catch {
        throw missing();
      }
    }
    if (!task.repoId) throw missing();
    for (const { context } of await places(task, citation.repository)) {
      try {
        const access = privateRepositories(
          {
            requesterId: task.requesterId,
            repoId: context?.id ?? task.repoId,
            tlaId: context?.tlaId ?? task.tlaId,
            options: { workflow: "conversation" },
            state: {
              ...parseState(task.state),
              baseSha: citation.sha,
              ...(context && {
                baseBranch: context.revision.ref,
                pinnedSlug: context.slug,
                pinnedProvider: context.revision.provider,
              }),
            },
          },
          signal,
        );
        const draft = citation.draftRevision
          ? await citedDraft?.(task.id, citation.draftRevision)
          : undefined;
        return await readCitedFile(access, citation, signal, draft);
      } catch {
        // Try the next one.
      }
    }
    throw missing();
  });
}
