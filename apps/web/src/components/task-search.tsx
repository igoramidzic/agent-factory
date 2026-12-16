import { SearchIcon } from "lucide-react";
import { startTransition, useOptimistic } from "react";
import { useMatch, useSearchParams } from "react-router";
import { Input } from "@/components/ui/input";

export function TaskSearch() {
  const onTaskList = useMatch("/tasks");
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useOptimistic(params.get("q") ?? "");
  if (!onTaskList) return null;

  return (
    <div className="relative @container w-64 min-w-0">
      <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground @max-[10rem]:hidden" />
      <Input
        type="search"
        aria-label="Search tasks"
        placeholder="Search tasks"
        className="h-7 bg-card pl-8 @max-[10rem]:px-2 [&:placeholder-shown::-webkit-search-cancel-button]:hidden"
        value={search}
        onChange={(event) => {
          const value = event.target.value;
          startTransition(() => {
            setSearch(value);
            const next = new URLSearchParams(params);
            if (value) next.set("q", value);
            else next.delete("q");
            setParams(next, { replace: true });
          });
        }}
      />
    </div>
  );
}
