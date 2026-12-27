import { ArrowRightIcon } from "lucide-react";
import type { Side } from "../../server/codebase-index/browser";
import type { RepositoryDetail } from "../../server/codebase-index/repositories";
import { RepositoryLink } from "@/components/code";
import { Link } from "react-router";
import type { Json } from "@/lib/api";
import { count } from "@/lib/format";
import { to } from "@/lib/links";
import { cn } from "@/lib/utils";

type Detail = Json<RepositoryDetail>;

/** The lines that lead from a column of others to the repository in the middle, or away from it. */
const LINES = {
  usedBy:
    "after:absolute after:top-1/2 after:left-full after:w-4 after:border-t after:border-ring before:absolute before:top-0 before:-bottom-2 before:left-[calc(100%+1rem)] before:border-l before:border-ring first:before:top-1/2 last:before:bottom-1/2 only:before:hidden",
  uses: "after:absolute after:top-1/2 after:right-full after:w-4 after:border-t after:border-ring before:absolute before:top-0 before:-bottom-2 before:right-[calc(100%+1rem)] before:border-l before:border-ring first:before:top-1/2 last:before:bottom-1/2 only:before:hidden",
};

function Neighbours({ repository, side }: { repository: Detail; side: Side }) {
  const near = repository.nearest[side];
  const rest = repository[side] - near.length;
  if (!near.length)
    return (
      <p className="self-center text-center text-muted-foreground">
        {side === "usedBy" ? "Nobody uses it" : "It uses none of the others"}
      </p>
    );
  return (
    <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 self-center">
      {near.map(({ repository: other, names, first }) => (
        <li
          key={other.id}
          className={cn(
            "relative bg-background px-2 py-1.5 ring-1 ring-foreground/10 xl:px-3",
            LINES[side],
          )}
        >
          <RepositoryLink
            repository={other}
            beside={repository.slug}
            className="[&_a]:line-clamp-2"
          />
          <p className="truncate pl-6 text-muted-foreground" title={first.name}>
            {names === 1 ? (
              first.name
            ) : (
              <>
                {count(names, "name")}
                <span className="max-xl:hidden">, such as {first.name}</span>
              </>
            )}
          </p>
        </li>
      ))}
      {rest > 0 && (
        <li className={cn("relative px-2 py-1.5 text-muted-foreground xl:px-3", LINES[side])}>
          <Link
            to={to.repository(repository.id, side)}
            className="outline-none underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring"
          >
            and {count(rest, "other")}
          </Link>
        </li>
      )}
    </ul>
  );
}

/**
 * Who uses a repository and what it uses, those closest to it. The arrows go from the one that
 * uses to the one that is used. The lists below say the same and more.
 */
export function Surroundings({ repository }: { repository: Detail }) {
  if (!repository.nearest.uses.length && !repository.nearest.usedBy.length) return null;
  return (
    <figure className="max-lg:hidden">
      <figcaption className="sr-only">
        The repositories closest to {repository.slug}, by the names that they share.
      </figcaption>
      <div className="grid grid-cols-[minmax(0,1fr)_4.25rem_minmax(0,9rem)_4.25rem_minmax(0,1fr)] bg-card p-4 ring-1 ring-foreground/10 xl:grid-cols-[minmax(0,1fr)_4.5rem_minmax(0,14rem)_4.5rem_minmax(0,1fr)]">
        <Neighbours repository={repository} side="usedBy" />
        <Arrow shown={!!repository.nearest.usedBy.length} className="pl-4" />
        {/* The page has its whole path above. */}
        <p className="self-center bg-primary p-3 text-center font-medium [overflow-wrap:anywhere] text-primary-foreground">
          {repository.slug.slice(repository.slug.lastIndexOf("/") + 1)}
        </p>
        <Arrow shown={!!repository.nearest.uses.length} className="pr-4" />
        <Neighbours repository={repository} side="uses" />
      </div>
    </figure>
  );
}

const Arrow = ({ shown, className }: { shown: boolean; className: string }) => (
  <div aria-hidden="true" className={cn("flex items-center", className)}>
    {shown && (
      <>
        <span className="h-px flex-1 bg-ring" />
        <span className="px-0.5 text-[0.75rem] text-muted-foreground">uses</span>
        <ArrowRightIcon className="-ml-0.5 size-4 shrink-0 text-ring" />
      </>
    )}
  </div>
);
