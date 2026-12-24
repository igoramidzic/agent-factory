import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router";
import type { Draft, SelectedRepo } from "@/lib/drafts";
import { useSession } from "@/lib/session";

export const environmentsKey = (user: string) => ["workspace-environments", user] as const;

/** The sidebar and composer share a single list per account. */
export function useEnvironmentList(enabled: boolean) {
  const { client, user } = useSession();
  return useQuery({
    queryKey: environmentsKey(user.id),
    queryFn: () => client.environments(),
    enabled,
    staleTime: 30000,
    refetchOnWindowFocus: "always",
    retry: false,
  });
}

export function useEnvironments(
  enabled: boolean,
  selection: Draft["environment"],
  repositories: SelectedRepo[],
) {
  const [params, setParams] = useSearchParams();
  const [picking, setPicking] = useState(false);
  const open = enabled && params.has("environments");
  const list = useEnvironmentList(enabled && (picking || open || !!selection));
  const selected = list.data?.find((item) => item.id === selection?.id);
  // The saved choice can't be used until the list arrives.
  const checking = !!selection && list.isPending;
  function checkSelection() {
    if (!selection) return null;
    if (!enabled) return "Saved environments are unavailable here.";
    if (checking) return null;
    if (list.error) return "Could not check your environment. Open the picker to retry.";
    if (!selected) return "This environment is no longer available. Choose another environment.";
    // Never register a repository from an incomplete draft when restoring an environment.
    if (
      selected.version !== selection.version ||
      repositories.length !== selected.repositories.length ||
      !selected.repositories.every((ref) =>
        repositories.some(({ ref: chosen }) => chosen?.tla === ref.tla && chosen.repo === ref.repo),
      )
    )
      return "This environment has changed. Select it again to use the new settings.";
    return null;
  }
  function setDialog(view: "manage" | "create" | null) {
    setPicking(false);
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (view) next.set("environments", view === "create" ? "new" : "1");
        else next.delete("environments");
        return next;
      },
      { replace: true },
    );
  }
  return {
    open,
    setDialog,
    create: params.get("environments") === "new",
    picking: picking && !open,
    setPicking,
    list,
    selected,
    checking,
    projectId: params.get("project"),
    problem: checkSelection(),
  };
}
