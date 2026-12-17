import type { TaskDetailDto } from "@af/core/api-contract";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

/** A visible task includes reading and composing. No draft contents or
 * keystrokes leave the browser. Navigating away cancels the next check. */
export function useWorkspaceExtension(task: TaskDetailDto | undefined) {
  const { client } = useSession();
  const cache = useQueryClient();
  const id = task?.id;
  const deadline = task?.mine && task.canExtendWorkspace ? task.warmExpiresAt : undefined;
  useEffect(() => {
    if (!id || !deadline) return;
    const expires = Date.parse(deadline);
    let requested = false;
    const check = () => {
      const remaining = expires - Date.now();
      if (
        requested ||
        document.visibilityState !== "visible" ||
        remaining <= 0 ||
        remaining > 15000
      )
        return;
      requested = true;
      // Best effort. Expiry, a competing tab or eviction still leave the
      // ordinary follow-up path available.
      void client.extendWorkspace(id, deadline).then(
        (updated) => applyTaskChange(cache, { kind: "upsert", task: updated }),
        () => undefined,
      );
    };
    const timer = setTimeout(check, Math.max(0, expires - Date.now() - 14500));
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [cache, client, id, deadline]);
}
