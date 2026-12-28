import { ApiError } from "@af/client/browser";
import { DOCUMENT_KINDS } from "@af/core/api-contract";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  LayoutGridIcon,
  LibraryIcon,
  ListIcon,
  SearchIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router";
import { artifactDocument, ArtifactCard, ArtifactRow, KIND_LABELS } from "@/components/artifacts";
import { DocumentPanel } from "@/components/documents";
import { Page, PageHeader } from "@/components/layout/page";
import { Rows } from "@/components/layout/rows";
import { LoadError } from "@/components/load-error";
import { LoadMore } from "@/components/load-more";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { useArtifact, useArtifacts } from "@/hooks/use-artifacts";
import { useNow } from "@/hooks/use-now";
import { chatPath } from "@/lib/agents";
import { cn } from "@/lib/utils";

const VIEWS = [
  { id: "grid", label: "Show as cards", icon: LayoutGridIcon },
  { id: "list", label: "Show as a list", icon: ListIcon },
] as const;
type View = (typeof VIEWS)[number]["id"];
const VIEW_KEY = "agent-factory.artifacts-view";

/** Cards or a list, remembered in this browser. */
function useView() {
  const [view, setView] = useState<View>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "grid";
    } catch {
      return "grid";
    }
  });
  const change = (next: View) => {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // It is still remembered until the page is left.
    }
  };
  return [view, change] as const;
}

/** Everything the agents of your chats wrote, to look through, search and open. */
export function ArtifactsPage() {
  const [params, setParams] = useSearchParams();
  // The kind is in the address. What is searched for is not: addresses hold no content.
  const kind = DOCUMENT_KINDS.find((kind) => kind === params.get("type"));
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 200);
    return () => clearTimeout(timer);
  }, [typed]);
  const [view, setView] = useView();
  const now = useNow(60_000);
  const list = useArtifacts({ kind, search });
  const { artifacts } = list;
  if (list.isPending) return null;

  const narrowed = !!kind || !!search || !!typed;
  const none = !artifacts?.length && !narrowed && !list.isPlaceholderData;
  const Entry = view === "grid" ? ArtifactCard : ArtifactRow;
  const from = kind ? "?type=" + kind : "";
  const entries = artifacts?.map((artifact) => (
    <Entry key={artifact.id} artifact={artifact} now={now} from={from} />
  ));
  return (
    <Page className="grid-cols-1 gap-8 text-sm md:py-14">
      <PageHeader
        title="Artifacts"
        actions={
          !(none || (list.error && !artifacts && !narrowed)) && (
            <>
              <div className="relative min-w-0 max-sm:flex-1">
                <SearchIcon
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  type="search"
                  aria-label="Search artifacts"
                  placeholder="Search"
                  maxLength={200}
                  className="pl-8"
                  value={typed}
                  onChange={(event) => setTyped(event.target.value)}
                />
              </div>
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="ghost">
                    {kind ? KIND_LABELS[kind].many : "All types"}
                    <ChevronDownIcon data-icon="inline-end" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-44">
                  <DropdownMenuRadioGroup
                    value={kind ?? "all"}
                    onValueChange={(value) =>
                      setParams(value === "all" ? {} : { type: value }, { replace: true })
                    }
                  >
                    <DropdownMenuRadioItem value="all">All types</DropdownMenuRadioItem>
                    {DOCUMENT_KINDS.map((kind) => (
                      <DropdownMenuRadioItem key={kind} value={kind}>
                        {KIND_LABELS[kind].many}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <div role="group" aria-label="View" className="flex">
                {VIEWS.map(({ id, label, icon: Icon }) => (
                  <Button
                    key={id}
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={label}
                    title={label}
                    aria-pressed={view === id}
                    className="text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
                    onClick={() => setView(id)}
                  >
                    <Icon />
                  </Button>
                ))}
              </div>
            </>
          )
        }
      />
      {artifacts?.length ? (
        <div>
          {view === "grid" ? (
            <ul
              aria-label="Artifacts"
              className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
            >
              {entries}
            </ul>
          ) : (
            <Rows label="Artifacts">{entries}</Rows>
          )}
          {list.isFetchNextPageError ? (
            <div className="pt-6">
              <LoadError error={list.error} retry={() => list.fetchNextPage()} />
            </div>
          ) : (
            <LoadMore
              more={list.hasNextPage}
              loading={list.isFetching}
              onLoad={() => void list.fetchNextPage()}
            />
          )}
        </div>
      ) : list.error ? (
        <LoadError error={list.error} retry={() => list.refetch()} />
      ) : none ? (
        <Empty className="py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LibraryIcon />
            </EmptyMedia>
            <EmptyTitle>No artifacts yet</EmptyTitle>
            <EmptyDescription>
              Ask for a report, page, table or diagram in a chat. Everything written for you is kept
              here.
            </EmptyDescription>
          </EmptyHeader>
          <Button asChild>
            <Link to="/">New chat</Link>
          </Button>
        </Empty>
      ) : (
        <p role="status" className="text-muted-foreground">
          No matching artifacts.
        </p>
      )}
    </Page>
  );
}

/** One artifact, over the whole page. Its chat need not be open, or even out of the archive. */
export function ArtifactPage() {
  const { id = "" } = useParams();
  return <OneArtifact key={id} id={id} />;
}

function OneArtifact({ id }: { id: string }) {
  const { state } = useLocation() as { state: { from?: string } | null };
  const { data: artifact, error, refetch } = useArtifact(id);
  const [version, setVersion] = useState<number>();
  const back = { pathname: "/artifacts", search: state?.from ?? "" };
  if (!artifact) {
    if (!error) return null;
    return (
      <Page className="justify-items-start text-sm">
        {error instanceof ApiError && error.status === 404 ? (
          <p role="alert">This artifact doesn’t exist. Its chat may have been deleted.</p>
        ) : (
          <LoadError error={error} retry={refetch} />
        )}
        <Button asChild variant="outline" size="sm">
          <Link to={back}>
            <ArrowLeftIcon data-icon="inline-start" /> Artifacts
          </Link>
        </Button>
      </Page>
    );
  }
  const { title, chat } = artifact;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header
        className={cn(
          "flex min-h-12 shrink-0 items-center gap-2 border-b border-input px-2 py-1.5",
          // Clear of the button that brings a closed sidebar back.
          "lg:group-data-[sidebar=collapsed]/workspace:pl-12",
        )}
      >
        <Button asChild variant="ghost" size="icon-sm" className="text-muted-foreground">
          <Link to={back} aria-label="Back to artifacts" title="Back to artifacts">
            <ArrowLeftIcon />
          </Link>
        </Button>
        <div className="min-w-0 flex-1">
          <h1 title={title} className="truncate text-sm font-medium tracking-tight">
            {title}
          </h1>
          <p title={chat.title} className="truncate text-xs text-muted-foreground">
            {chat.archived ? "From an archived chat" : "From"} “{chat.title}”
          </p>
        </div>
        {!chat.archived && (
          <Button asChild variant="outline" size="sm">
            <Link to={chatPath(chat)}>Open chat</Link>
          </Button>
        )}
      </header>
      <div className="min-h-0 flex-1">
        <DocumentPanel
          taskId={chat.id}
          document={artifactDocument(artifact)}
          version={version}
          live={false}
          onVersion={setVersion}
        />
      </div>
    </div>
  );
}
