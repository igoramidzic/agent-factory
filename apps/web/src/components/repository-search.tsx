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
  "disabled" | "invalid" | "value" | "onChange" | "loading" | "inline" | "onRemove" | "full"
> & {
  catalog: CatalogResponse | undefined;
  catalogError: unknown;
  selected?: SelectedRepo[];
  chat?: boolean;
};

export function RepositorySearch({
  catalog,
  catalogError,
  loading,
  selected,
  chat = false,
  ...props
}: Props) {
  const { client } = useSession();
  const [open, setOpen] = useState(false);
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
    enabled: chat && (open || !!props.inline) && catalog?.githubAvailable === true,
    staleTime: 60000,
    retry: false,
  });
  const searching = discover && (search !== typed.trim() || gitlab.isPlaceholderData);
  const problem =
    catalogError ?? (!discover || gitlabUnavailable(gitlab.error) ? null : gitlab.error);

  const groups = useMemo(
    () =>
      groupRepos({
        tasks: recent ?? [],
        selected,
        github: chat ? github.data : undefined,
        catalog,
        gitlab: !discover || searching ? undefined : gitlab.data,
        search: typed,
      }),
    [recent, selected, catalog, gitlab.data, searching, typed, chat, github.data, discover],
  );

  return (
    <RepoPicker
      {...props}
      picked={props.inline ? selected : undefined}
      open={open}
      onOpenChange={setOpen}
      groups={groups}
      search={typed}
      onSearch={setTyped}
      loading={
        searching || (discover && gitlab.isFetching) || loading || (chat && github.isFetching)
      }
      githubAccount={chat ? github.data?.login : undefined}
      problem={
        problem
          ? errorMessage(problem)
          : chat && github.error
            ? errorMessage(github.error)
            : discover
              ? (gitlab.data?.problem ?? null)
              : null
      }
    />
  );
}
