/** Repositories, names, lines of code and requests. Each leads to where it is explained. */

import type { CodePlace, SharedKind } from "@af/core";
import { ExternalLinkIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { RepositoryRef, ReviewedRequest } from "@af/admin-api";
import { GithubIcon } from "@/components/github-icon";
import { GitlabIcon } from "@/components/gitlab-icon";
import { Parts, Written } from "@/components/written";
import { useApp } from "@/lib/app-info";
import { count } from "@/lib/format";
import { KINDS } from "@/lib/index-words";
import { codeUrl, HOSTS, repositoryUrl, to, webUrl } from "@/lib/links";
import { cn } from "@/lib/utils";

/** Inside a row that is a link itself, others lie above it. */
export const LINK =
  "relative z-10 outline-none underline-offset-4 hover:underline focus-visible:ring-1 focus-visible:ring-ring";

/** The link of a whole row, to go with `data-row`. */
export const ROW_LINK =
  "underline-offset-4 outline-none after:absolute after:inset-0 hover:underline";

/** Inside a sentence, where nothing else tells it apart. */
export const TEXT_LINK = "text-foreground underline underline-offset-4";

export function HostIcon({
  provider,
  className,
}: {
  provider: RepositoryRef["provider"];
  className?: string;
}) {
  const Icon = provider === "github" ? GithubIcon : GitlabIcon;
  return (
    <>
      <Icon className={cn("size-4 shrink-0 text-muted-foreground", className)} />
      <span className="sr-only">{HOSTS[provider]}</span>
    </>
  );
}

/** A path with its last part in front of the eye. */
export function Slug({ children }: { children: string }) {
  const end = children.lastIndexOf("/") + 1;
  return (
    <span className="[overflow-wrap:anywhere]">
      <span className="font-normal text-muted-foreground">
        <Parts>{children.slice(0, end)}</Parts>
      </span>
      <wbr />
      {children.slice(end)}
    </span>
  );
}

/** A repository by itself, where a page has nothing more to say of it. */
export const Project = ({ provider, project }: Pick<ReviewedRequest, "provider" | "project">) => (
  <span className="flex min-w-0 items-start gap-2">
    <HostIcon provider={provider} className="mt-0.5" />
    <Slug>{project}</Slug>
  </span>
);

export function RepositoryLink({
  repository,
  className,
  row = false,
}: {
  repository: Pick<RepositoryRef, "id" | "provider" | "slug">;
  className?: string;
  /** The row that it is in leads there as well. */
  row?: boolean;
}) {
  return (
    <span className={cn("flex min-w-0 items-start gap-2 font-medium", className)}>
      <HostIcon provider={repository.provider} className="mt-0.5" />
      <Link
        to={to.repository(repository.id)}
        data-row={row || undefined}
        className={row ? cn("min-w-0", ROW_LINK) : LINK}
      >
        <Slug>{repository.slug}</Slug>
      </Link>
    </span>
  );
}

/** Opens in a tab of its own, because it leaves this app. */
export function OutLink({
  href,
  children,
  className,
  title,
}: {
  href: string | undefined;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  if (!href) return <span className={className}>{children}</span>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      title={title}
      className={cn(LINK, "inline-flex items-center gap-1.5", className)}
    >
      {children}
      <ExternalLinkIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

/** The host's own page of a repository, as it was when the index read it. */
export function HostLink({ repository }: { repository: RepositoryRef }) {
  const { gitlabUrl } = useApp();
  return (
    <OutLink href={webUrl(repositoryUrl(repository, gitlabUrl))}>
      Open on {HOSTS[repository.provider]}
    </OutLink>
  );
}

const PATH = 40;
/** The end of a path says most: the file's name, and as many folders as have room. */
export function ending(path: string): string {
  const name = path.lastIndexOf("/");
  if (path.length <= PATH || name < 0) return path;
  const cut = path.indexOf("/", path.length - PATH);
  return "…" + path.slice(cut < 0 ? name : cut);
}

/** A line of code, on the host and as it was when the index read it. */
function PlaceLink({ repository, place }: { repository: RepositoryRef; place: CodePlace }) {
  const { gitlabUrl } = useApp();
  const { path, line } = place;
  return (
    <a
      href={webUrl(codeUrl(repository, gitlabUrl, place))}
      target="_blank"
      rel="noreferrer"
      title={`${path}, line ${line}. Opens on ${HOSTS[repository.provider]}.`}
      className={cn(LINK, "text-muted-foreground hover:text-foreground")}
    >
      <Written>{`${ending(path)}:${line}`}</Written>
    </a>
  );
}

/** Where the code has a name: the first places, and how many files there are. */
export function Evidence({
  repository,
  link: { places, files },
  most = 1,
}: {
  repository: RepositoryRef;
  link: { places: CodePlace[]; files: number };
  most?: number;
}) {
  if (!places.length)
    return (
      <span className="text-muted-foreground">
        {/* Nothing in its files says so. */}
        Follows from its name
      </span>
    );
  const more = files - Math.min(most, places.length);
  return (
    <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      {places.slice(0, most).map((place) => (
        <PlaceLink key={`${place.path}:${place.line}`} repository={repository} place={place} />
      ))}
      {more > 0 && (
        <span className="whitespace-nowrap text-muted-foreground">
          and {count(more, "more file")}
        </span>
      )}
    </span>
  );
}

export function KindIcon({ kind, className }: { kind: SharedKind; className?: string }) {
  const { icon: Icon, one } = KINDS[kind];
  return (
    <span title={one} className={cn("inline-flex shrink-0", className)}>
      <Icon aria-hidden="true" className="size-4 text-muted-foreground" />
      <span className="sr-only">{one}</span>
    </span>
  );
}

/** What the code says beside a name, such as a version. That one goes to the next line whole. */
const LinkDetail = ({ children }: { children: string | undefined }) =>
  children ? (
    <span className="inline-block max-w-full [overflow-wrap:anywhere] text-muted-foreground">
      {children}
    </span>
  ) : null;

export function NameLink({
  name,
  detail,
  className,
  row = false,
}: {
  name: { kind: SharedKind; key: string; name: string };
  /** Such as the version that is used. */
  detail?: string;
  className?: string;
  row?: boolean;
}) {
  return (
    <span className={cn("flex min-w-0 items-start gap-2", className)}>
      <KindIcon kind={name.kind} className="mt-0.5" />
      <span className="min-w-0">
        <Link
          to={to.name(name)}
          data-row={row || undefined}
          className={cn("mr-2", row ? ROW_LINK : LINK)}
        >
          <Written>{name.name}</Written>
        </Link>
        <LinkDetail>{detail}</LinkDetail>
      </span>
    </span>
  );
}

/** A pull or merge request, which leads to what auto review knows about it. */
export function RequestLink({ request }: { request: ReviewedRequest }) {
  const { provider, project, number } = request;
  return (
    <span className="flex min-w-0 items-start gap-2 font-medium">
      <HostIcon provider={provider} className="mt-0.5" />
      <Link to={to.review(request.id)} data-row className={cn("min-w-0", ROW_LINK)}>
        <Slug>{project}</Slug>{" "}
        <span className="whitespace-nowrap">
          {provider === "gitlab" ? "!" : "#"}
          {number}
        </span>
      </Link>
    </span>
  );
}
