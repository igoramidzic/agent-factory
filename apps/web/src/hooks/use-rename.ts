import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { notice } from "@/lib/notice";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

/** A chat's title to show, and how to change it. */
export interface Rename {
  title: string;
  save: (title: string) => void;
}

/** Renames a chat, showing the new title at once and the old one again if that fails. */
export function useRename(id: string, current: string): Rename {
  const { client } = useSession();
  const queryClient = useQueryClient();
  // Shown until the chat has the new title, so the old one never flashes back.
  const [renamed, setRenamed] = useState<string>();
  useEffect(() => setRenamed(undefined), [current]);
  const rename = useMutation({
    mutationFn: (title: string) => client.renameTask(id, title),
    onSuccess: (task) => applyTaskChange(queryClient, { kind: "upsert", task }),
    onError: (error) => {
      setRenamed(undefined);
      notice.failure(error);
    },
  });
  return {
    title: renamed ?? current,
    save: (title) => {
      setRenamed(title);
      rename.mutate(title);
    },
  };
}
