import type { ChatSource, TaskOptions } from "../domain";
import type { PipelineState } from "./state";

/** Moves in one turn. Enough to visit every repository of a chat and come back to each. */
export const MAX_MOVES = 10;

/**
 * A chat works in one repository at a time and reads the others. This makes another of them
 * the working one. The one it leaves takes its place in the list, at the commit it was on,
 * so coming back finds the same base and the draft saved for it.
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
  const moved: PipelineState = {
    ...state,
    baseBranch: target.revision.ref,
    baseSha: target.revision.sha,
    pinnedConversation: true,
    pinnedSlug: target.slug,
    pinnedProvider: target.revision.provider,
  };
  // A plan is approved for the commit and draft of one repository.
  delete moved.implementationPlan;
  delete moved.approvedPlanId;
  return { state: moved, options: next, target };
}
