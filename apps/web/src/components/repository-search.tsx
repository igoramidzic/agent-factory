import type { CatalogResponse } from "@af/core/api-contract";
import { useState, useEffect, useMemo, type ComponentProps } from "react";
import { groupRepos, RepoPicker } from "@/components/repo-picker";
import { useRecentTasks } from "@/hooks/use-tasks";
import { gitlabUnavailable, useGitLab } from "@/hooks/use-gitlab";
import { errorMessage } from "@/lib/format";

type Props = Pick<
  ComponentProps<typeof RepoPicker>,
  "disabled" | "invalid" | "value" | "onChange" | "loading"
> & {
  catalog: CatalogResponse | undefined;
  catalogError: unknown;
};

export function RepositorySearch({ catalog, catalogError, loading, ...props }: Props) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);

  const recent = useRecentTasks();
  const gitlab = useGitLab(search);
  const searching = search !== typed.trim() || gitlab.isPlaceholderData;
  const problem = catalogError ?? (gitlabUnavailable(gitlab.error) ? null : gitlab.error);

  const groups = useMemo(
    () =>
      groupRepos({
        tasks: recent ?? [],
        catalog,
        gitlab: searching ? undefined : gitlab.data,
        search: typed,
      }),
    [recent, catalog, gitlab.data, searching, typed],
  );

  return (
    <RepoPicker
      {...props}
      open={open}
      onOpenChange={setOpen}
      groups={groups}
      search={typed}
      onSearch={setTyped}
      loading={searching || gitlab.isFetching || loading}
      problem={problem ? errorMessage(problem) : (gitlab.data?.problem ?? null)}
    />
  );
}
