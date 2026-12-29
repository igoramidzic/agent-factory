import type { ChatSource, TaskOptions } from "../domain";
import type { PipelineState } from "./state";

/**
 * A chat is recorded in one of its repositories, though it works in all of them alike. This makes
 * another of them that one, for whatever is about a single repository, such as a publication. The
 * one it was takes its place in the list, at its commit, so that its draft still fits.
 */
export function workIn(
  { state, options }: { state: PipelineState; options: TaskOptions },
  working: Omit<ChatSource, "revision"> & { provider: ChatSource["revision"]["provider"] },
  id: string,
): { state: PipelineState; options: TaskOptions; target: ChatSource } | undefined {
  const target = options.contextRepos?.find((source) => source.id === id);
  const { baseBranch: ref, baseSha: sha } = state;
  if (!target || !ref || !sha) return;
  const { provider, ...left } = working;
  const next: TaskOptions = {
    ...options,
    contextRepos: options.contextRepos!.map((source) =>
      source === target ? { ...left, revision: { provider, ref, sha } } : source,
    ),
  };
  // Named for the repository the chat started in.
  delete next.baseBranch;
  return {
    state: {
      ...state,
      baseBranch: target.revision.ref,
      baseSha: target.revision.sha,
      pinnedConversation: true,
      pinnedSlug: target.slug,
      pinnedProvider: target.revision.provider,
    },
    options: next,
    target,
  };
}
