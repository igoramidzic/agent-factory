import { useState } from "react";
import { draftKey, EMPTY_DRAFT, readDraft, saveDraft, type Draft } from "@/lib/drafts";
import { API_BASE_URL, useSession } from "@/lib/session";

export function useDraft(taskId?: string) {
  const { user } = useSession();
  const key = draftKey(API_BASE_URL, user.id, taskId);
  const [draft, setDraft] = useState(() => readDraft(key));

  // Write through immediately, including when a send finishes after navigation.
  function update(next: Draft) {
    saveDraft(key, next);
    setDraft(next);
  }

  return {
    ...draft,
    setModel: (choice: Pick<Draft, "model" | "effort" | "pinned">) =>
      update({ ...draft, ...choice }),
    setText: (text: string, conversation = false) =>
      update({ ...draft, text, ...(conversation && { conversation: !!text }) }),
    setRepositories: (
      [repo, ...contextRepos]: NonNullable<Draft["contextRepos"]>,
      environment?: Draft["environment"],
    ) =>
      update({
        ...draft,
        repo: repo ?? null,
        contextRepos,
        environment,
        ...(environment && { conversation: true }),
      }),
    clear: (createdChatId?: string) => {
      // Keep only the picker mode. The server owns the model and effort after sending.
      const next = draft.pinned ? { ...EMPTY_DRAFT, pinned: true } : EMPTY_DRAFT;
      if (createdChatId && draft.pinned)
        saveDraft(draftKey(API_BASE_URL, user.id, createdChatId), next);
      update(taskId ? next : EMPTY_DRAFT);
    },
  };
}
