import { ArrowUpRightIcon, FolderGit2Icon } from "lucide-react";
import { GithubIcon } from "@/components/github-icon";
import { GitlabIcon } from "@/components/gitlab-icon";
import { useRepoLabel } from "@/lib/repo-label";

/** A repository's host mark, from its catalog entry or else its address, or a plain repository. */
export function repositoryIcon(provider: string | undefined, url: string | null) {
  const host = /^https?:\/\/([^/:?#]+)/i.exec(url ?? "")?.[1]?.toLowerCase() ?? "";
  if (provider === "github" || host === "github.com") return GithubIcon;
  if (provider === "gitlab" || /(^|\.)gitlab\./.test(host)) return GitlabIcon;
  return FolderGit2Icon;
}

export function RepositoryLink({
  label,
  url,
  fullPath = false,
}: {
  label: string;
  url: string | null | undefined;
  fullPath?: boolean;
}) {
  const shorten = useRepoLabel();
  const short = fullPath ? label : shorten(label);
  const text = (
    <span className="min-w-0 wrap-anywhere" title={short === label ? undefined : label}>
      {short}
    </span>
  );
  if (!url || !/^https?:\/\//i.test(url)) return text;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="relative inline-flex min-w-0 items-center gap-0.5 underline decoration-muted-foreground/50 underline-offset-4 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
    >
      {text}
      <ArrowUpRightIcon className="size-3.5 shrink-0" />
    </a>
  );
}
