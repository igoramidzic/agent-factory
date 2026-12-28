import { useQuery } from "@tanstack/react-query";
import { useSession } from "@/lib/session";
import type { SelectedRepo } from "@/lib/drafts";
import type { CatalogResponse } from "@af/core/api-contract";
import { useState, useEffect, useMemo, type ComponentProps } from "react";
import { groupRepos, RepoPicker } from "@/components/repo-picker";
import { useRecentTasks } from "@/hooks/use-tasks";
import { gitlabUnavailable, useGitLab } from "@/hooks/use-gitlab";
import { errorMessage } from "@/lib/format";

type Props = Pick<
  ComponentProps<typeof RepoPicker>,
  "disabled" | "value" | "onChange" | "loading" | "inline"
> & {
  catalog: CatalogResponse | undefined;
  catalogError: unknown;
  chat?: boolean;
};

export function useRepositoryOptions({
  catalog,
  catalogError,
  loading,
  selected,
  chat = false,
  discoverGitHub,
}: Pick<Props, "catalog" | "catalogError" | "loading" | "chat"> & {
  /** What a checklist has chosen so far. */
  selected?: SelectedRepo[];
  discoverGitHub: boolean;
}) {
  const { client } = useSession();
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);

  const recent = useRecentTasks();
  const discover = !chat || (!!catalog && catalog.chatGitLabDiscovery !== false);
  const gitlab = useGitLab(search, discover);
  const github = useQuery({
    queryKey: ["github"],
    queryFn: () => client.githubStatus(),
    enabled: chat && discoverGitHub && catalog?.githubAvailable === true,
    staleTime: 60000,
    retry: false,
  });
  const searching = discover && (search !== typed.trim() || gitlab.isPlaceholderData);
  const problem =
    catalogError ?? (!discover || gitlabUnavailable(gitlab.error) ? null : gitlab.error);

  const groups = useMemo(
    () =>
      groupRepos({
        chat,
        tasks: recent ?? [],
        selected,
        github: chat ? github.data : undefined,
        catalog,
        gitlab: !discover || searching ? undefined : gitlab.data,
        search: typed,
      }),
    [recent, selected, catalog, gitlab.data, searching, typed, chat, github.data, discover],
  );

  return {
    groups,
    search: typed,
    onSearch: setTyped,
    loading: searching || (discover && gitlab.isFetching) || loading || (chat && github.isFetching),
    problem: problem
      ? errorMessage(problem)
      : chat && github.error
        ? errorMessage(github.error)
        : discover
          ? (gitlab.data?.problem ?? null)
          : null,
    connectGitLab: discover && !!gitlab.data?.connectable,
  };
}

export function RepositorySearch({ catalog, catalogError, loading, chat, ...props }: Props) {
  const [open, setOpen] = useState(false);
  const options = useRepositoryOptions({
    catalog,
    catalogError,
    loading,
    chat,
    discoverGitHub: open || !!props.inline,
  });
  return <RepoPicker {...props} {...options} open={open} onOpenChange={setOpen} />;
}
