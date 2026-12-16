import { useSearchParams } from "react-router";

export function useTaskListParams() {
  const [params, setParams] = useSearchParams();

  function updateParam(key: "filter" | "scope" | "q", value: string) {
    const next = new URLSearchParams(window.location.search);
    if ((next.get(key) ?? "") === value) return;
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: key === "q" });
  }

  return { params, updateParam };
}
