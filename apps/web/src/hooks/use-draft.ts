import { useRef, useState } from "react";
import { draftKey, EMPTY_DRAFT, readDraft, saveDraft, type Draft } from "@/lib/drafts";
import { API_BASE_URL, useSession } from "@/lib/session";

export function useDraft(taskId?: string) {
  const { user } = useSession();
  const key = draftKey(API_BASE_URL, user.id, taskId);
  const [draft, setDraft] = useState(() => readDraft(key));
  // A slash command empties the box and changes a setting before the next render.
  const latest = useRef(draft);

  // Write through immediately, including when a send finishes after navigation.
  function replace(next: Draft) {
    latest.current = next;
    saveDraft(key, next);
    setDraft(next);
  }
  const update = (change: Partial<Draft>) => replace({ ...latest.current, ...change });

  return {
    ...draft,
    setModel: (choice: Pick<Draft, "model" | "effort" | "pinned">) => update(choice),
    setText: (text: string) => update({ text }),
    /** Without a choice, plan mode stays as it is in the chat. */
    setPlanning: (planning: boolean | undefined) => update({ planning }),
    setRepositories: (
      [repo, ...contextRepos]: NonNullable<Draft["contextRepos"]>,
      project?: string,
    ) =>
      update({
        repo: repo ?? null,
        contextRepos,
        project,
      }),
    clear: (createdChatId?: string) => {
      // Keep only the picker mode. The server owns the model and effort after sending.
      const next = draft.pinned ? { ...EMPTY_DRAFT, pinned: true } : EMPTY_DRAFT;
      if (createdChatId && draft.pinned)
        saveDraft(draftKey(API_BASE_URL, user.id, createdChatId), next);
      replace(taskId ? next : EMPTY_DRAFT);
    },
  };
}
