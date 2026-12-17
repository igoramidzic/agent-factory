import { createContext, useContext } from "react";

type RepoLabel = (path: string) => string;

/** Shortens a repository path for display. Without a provider, paths are shown whole. */
export const RepoLabelContext = createContext<RepoLabel>((path) => path);

export function useRepoLabel(): RepoLabel {
  return useContext(RepoLabelContext);
}
