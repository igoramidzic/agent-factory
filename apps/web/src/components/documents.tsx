import { documentKind, type DocumentKind } from "@af/core/api-contract";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  ChevronDownIcon,
  CodeIcon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  FileCodeIcon,
  FileTextIcon,
  GlobeIcon,
  ShapesIcon,
  TableIcon,
  WorkflowIcon,
  type LucideIcon,
} from "lucide-react";
import {
  createContext,
  lazy,
  memo,
  Suspense,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { Components, Options } from "react-markdown";
import { notice } from "@/lib/notice";
import { Markdown } from "@/components/markdown";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { track } from "@/lib/analytics";
import { copyText } from "@/lib/clipboard";
import { CopiedMarkdown, copyFormatted } from "@/lib/copy-message";
import type { Source as CitedSource } from "@/lib/sources";
import type { WrittenDocument } from "@/lib/timeline";
import {
  csvRows,
  documentSources,
  drawingUrl,
  pageFrame,
  PENDING_CLASS,
  rehypeComments,
  saveFile,
  type KnownDocument,
} from "@/lib/documents";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

const ICONS: Record<DocumentKind, LucideIcon> = {
  markdown: FileTextIcon,
  html: GlobeIcon,
  svg: ShapesIcon,
  csv: TableIcon,
  diagram: WorkflowIcon,
  text: FileCodeIcon,
};
export const documentIcon = (name: string) => ICONS[documentKind(name)];

/** Shows a document beside the chat, at a version. Null where there is no panel to show it in. */
export const OpenDocument = createContext<((id: string, version?: number) => void) | null>(null);

/** What a turn wrote, in the conversation. Each opens at the version the turn left it at. */
export function DocumentCards({
  documents,
  live,
}: {
  documents: readonly WrittenDocument[];
  /** The turn that wrote them is still at work. */
  live: boolean;
}) {
  const open = useContext(OpenDocument);
  const style =
    "flex w-full min-w-0 items-center gap-3 border border-input px-3 py-2.5 text-left text-sm";
  return (
    <ul aria-label="Documents" className="grid max-w-md grid-cols-1 gap-2">
      {documents.map(({ id, name, title, version, pending }) => {
        const Icon = documentIcon(name);
        const card = (
          <>
            <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <span className="grid min-w-0 flex-1">
              <span className="truncate font-medium">{title}</span>
              <span className="truncate text-xs text-muted-foreground">
                {name}
                {version > 1 && ` · Version ${version}`}
                {pending && (
                  <>
                    {" · "}
                    <span role={live ? "status" : undefined} className={cn(live && "shimmer")}>
                      {live ? "Writing" : "Unfinished"}
                    </span>
                  </>
                )}
              </span>
            </span>
          </>
        );
        return (
          <li key={id}>
            {open ? (
              <button
                type="button"
                title="Open document"
                onClick={() => open(id, version)}
                className={cn(
                  style,
                  "cursor-pointer outline-none hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring",
                )}
              >
                {card}
              </button>
            ) : (
              <div className={style}>{card}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** A chat's documents among its details. */
export function DocumentsSection({
  documents,
  onOpen,
}: {
  documents: readonly WrittenDocument[];
  onOpen?: ((id: string) => void) | undefined;
}) {
  const style = "flex min-h-8 w-full min-w-0 items-center gap-2.5";
  return (
    <section aria-label="Documents" className="w-full pt-1 [&:not(:first-child)]:mt-2">
      <h2 className="mb-1 font-medium text-muted-foreground/70">Documents</h2>
      <ul>
        {documents.map(({ id, name, title }) => {
          const Icon = documentIcon(name);
          const line = (
            <>
              <Icon aria-hidden="true" className="size-4 shrink-0" />
              <span className="min-w-0 truncate">{title}</span>
            </>
          );
          return (
            <li key={id}>
              {onOpen ? (
                <button
                  type="button"
                  title={`${title} (${name})`}
                  onClick={() => onOpen(id)}
                  className={cn(
                    style,
                    "cursor-pointer text-left outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring",
                  )}
                >
                  {line}
                </button>
              ) : (
                <div className={style}>{line}</div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Set as a page to read rather than as a message: headings stand out and text has room. */
const PAGE: Components = {
  h1: ({ node: _node, ...props }) => (
    <h1 className="mt-6 text-2xl font-semibold first:mt-0" {...props} />
  ),
  h2: ({ node: _node, ...props }) => (
    <h2 className="mt-5 text-lg font-semibold first:mt-0" {...props} />
  ),
  h3: ({ node: _node, ...props }) => (
    <h3 className="mt-3 text-base font-semibold first:mt-0" {...props} />
  ),
  h4: ({ node: _node, ...props }) => <h4 className="mt-2 font-semibold first:mt-0" {...props} />,
  p: ({ node: _node, ...props }) => <p {...props} />,
  // A document has no address of its own, so only links to other sites lead anywhere.
  a: ({ node: _node, href, ...props }) =>
    href && /^(https?|mailto):/i.test(href) ? (
      <a
        {...props}
        href={href}
        target="_blank"
        rel="noreferrer"
        className="underline underline-offset-4"
      />
    ) : (
      <span>{props.children}</span>
    ),
};

const COMMENTS: Options["rehypePlugins"] = [[rehypeComments, { shown: true }]];
/**
 * What a section will hold, where it will be. It shimmers while the agent is at work, and
 * each part of the page fades in as it is written.
 */
const page = (writing: boolean): Components => ({
  ...PAGE,
  div: ({ node: _node, className, children, ...props }) =>
    className === PENDING_CLASS ? (
      <p className={cn("text-muted-foreground", !writing && "italic")}>
        {!writing && "Not written: "}
        {/* Inside the paragraph, whose own animation is the one it arrives with. */}
        <span data-slot="document-pending" className={cn(writing && "shimmer")}>
          {children}
        </span>
      </p>
    ) : (
      <div className={className} {...props}>
        {children}
      </div>
    ),
});
const WRITING = { components: page(true), rehypePlugins: COMMENTS };
const WRITTEN = { components: page(false), rehypePlugins: COMMENTS };

/** Markdown as a page to read. It ends in empty space, so its last lines can be scrolled up. */
export const MarkdownPage = memo(function MarkdownPage({
  text,
  writing = false,
}: {
  text: string;
  writing?: boolean;
}) {
  return (
    <div className="panel-scroll h-full overflow-y-auto px-6 pt-6 pb-[30vh]">
      <Markdown
        text={text}
        className={cn(
          // A wide table scrolls rather than break its words.
          "mx-auto max-w-2xl gap-3 text-[0.9375rem]/relaxed [&_table]:wrap-break-word",
          writing && "motion-safe:*:animate-reveal",
        )}
        links={writing ? WRITING : WRITTEN}
      />
    </div>
  );
});

/** More rows than this are slow to lay out, and nobody reads them here. */
const ROWS = 1000;

export function TablePreview({ content }: { content: string }) {
  const [head, ...rows] = useMemo(() => csvRows(content), [content]);
  if (!head) return <p className="p-4 text-muted-foreground">This table is empty.</p>;
  return (
    <div className="panel-scroll h-full overflow-auto pb-[30vh]">
      <table className="min-w-full border-collapse text-[0.8125rem]">
        <thead className="sticky top-0 bg-muted">
          <tr>
            {head.map((cell, index) => (
              <th key={index} className="px-3 py-2 text-left font-medium whitespace-nowrap">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, ROWS).map((row, index) => (
            <tr key={index} className="border-b">
              {row.map((cell, column) => (
                <td key={column} className="max-w-96 px-3 py-1.5 align-top whitespace-pre-wrap">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > ROWS && (
        <p className="p-3 text-muted-foreground">
          Showing the first {ROWS.toLocaleString("en")} of {rows.length.toLocaleString("en")} rows.
          Download the file to see them all.
        </p>
      )}
    </div>
  );
}

// Each file ends in empty space, so its last lines can be scrolled up to read.
const Preview = memo(function Preview({
  kind,
  name,
  title,
  content,
  writing,
  sources,
}: {
  kind: DocumentKind;
  name: string;
  title: string;
  content: string;
  writing: boolean;
  /** What the files a diagram names open. */
  sources: ReadonlyMap<string, CitedSource> | undefined;
}) {
  switch (kind) {
    case "markdown":
      return <MarkdownPage text={content} writing={writing} />;
    case "html":
      return (
        <iframe
          title={title}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={pageFrame(content)}
          className="block size-full bg-white scheme-light"
        />
      );
    case "svg":
      return (
        // Drawings are usually made for a light page, and dark lines would vanish on a dark one.
        <div className="panel-scroll grid h-full place-items-center overflow-auto bg-white p-6">
          <img src={drawingUrl(content)} alt={title} className="max-h-full max-w-full" />
        </div>
      );
    case "csv":
      return <TablePreview content={content} />;
    case "diagram":
      return (
        <Suspense
          fallback={
            <p role="status" className="p-4 text-xs text-muted-foreground">
              Loading diagram…
            </p>
          }
        >
          <Diagram
            title={title}
            content={content}
            sources={sources}
            fallback={<Source name="diagram.json" content={content} />}
          />
        </Suspense>
      );
    case "text":
      return <Source name={name} content={content} />;
  }
});

interface DiagramProps {
  title: string;
  content: string;
  /** What the files it names open. */
  sources?: ReadonlyMap<string, CitedSource> | undefined;
  fallback?: ReactNode;
}
/** What draws diagrams is only fetched for one that is shown. Without it, its text is. */
export const Diagram = lazy(() =>
  import("@/components/diagram").catch(() => ({
    default: ({ fallback }: DiagramProps) => fallback,
  })),
);

/** The grammars are only fetched for a file that is shown as text. Without them it stays plain. */
const Code = lazy(() =>
  import("@/components/code").catch(() => ({
    default: ({ content }: { name: string; content: string }) => content,
  })),
);
const Source = ({ name, content }: { name: string; content: string }) => (
  <pre className="panel-scroll h-full overflow-auto p-4 pb-[30vh] font-mono text-[0.8125rem] leading-relaxed whitespace-pre-wrap wrap-anywhere">
    <Suspense fallback={content}>
      <Code name={name} content={content} />
    </Suspense>
  </pre>
);

/** A document to show. Its chat also knows every save that led to it. */
type ShownDocument = Omit<KnownDocument, "saves" | "sources"> &
  Partial<Pick<KnownDocument, "saves">>;

/** The text of a document at a version, or else at its latest. */
export function useDocumentContent(
  taskId: string,
  { id, version: latest, saved }: ShownDocument,
  version = latest,
  enabled = true,
) {
  const { client } = useSession();
  return useQuery({
    // Every save of a version still being filled in is read again.
    queryKey: ["document", taskId, id, version, version === latest ? saved : 0],
    queryFn: () => client.document(taskId, id, version),
    enabled,
    // Once saved, what a save left never changes.
    staleTime: Infinity,
    // What was there before stays in view while the next arrives.
    placeholderData: keepPreviousData,
  });
}

/** One document in the panel, with its versions, its source and ways to take it elsewhere. */
export function DocumentPanel({
  taskId,
  document,
  version,
  live,
  onVersion,
}: {
  taskId: string;
  document: ShownDocument;
  /** The version chosen. Without one, the latest is shown, also as it changes. */
  version: number | undefined;
  /** The chat's agent is at work, so what is still to be written may yet be. */
  live: boolean;
  onVersion: (version: number | undefined) => void;
}) {
  const { name, saves } = document;
  const latest = document.version;
  const shown = Math.min(version ?? latest, latest);
  const read = useDocumentContent(taskId, document, shown);
  const [source, setSource] = useState(false);
  const kind = documentKind(name);
  const content = read.data?.content;
  const sources = useMemo(
    () => (kind === "diagram" && saves ? documentSources(saves, shown) : undefined),
    [kind, saves, shown],
  );
  const title = read.data?.title ?? document.title;
  const ready = content !== undefined && !read.isPlaceholderData;
  const stem = name.slice(0, name.lastIndexOf("."));
  const exported = async (as: "word" | "print") => {
    if (content === undefined) return;
    try {
      const { WORD_TYPE, wordFile, printDocument } = await import("@/lib/document-export");
      if (as === "word") saveFile(stem + ".docx", wordFile(title, content), WORD_TYPE);
      else printDocument(title, content);
      track("Document Exported", { chat_id: taskId, format: as === "print" ? "pdf" : as });
    } catch (error) {
      notice.failure(error);
    }
  };
  const save = () => {
    if (content === undefined) return;
    saveFile(name, content);
    track("Document Exported", { chat_id: taskId, format: kind });
  };
  const copy = () => {
    if (content === undefined) return;
    // What is on screen: the text as it reads, or the Markdown itself in the source view.
    if (kind !== "markdown" || source) return void copyText(content, "Document");
    void copyFormatted(
      <CopiedMarkdown text={content} rehypePlugins={[[rehypeComments, { shown: false }]]} />,
      "Document",
    );
  };
  return (
    <article aria-label={title} className="flex h-full flex-col text-sm">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-input pr-2 pl-3 text-xs text-muted-foreground">
        <span title={name} className="min-w-0 truncate">
          {name}
        </span>
        {latest > 1 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="sm" className="shrink-0">
                Version {shown}
                <ChevronDownIcon data-icon="inline-end" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-80">
              <DropdownMenuRadioGroup
                value={String(shown)}
                onValueChange={(value) =>
                  onVersion(Number(value) === latest ? undefined : Number(value))
                }
              >
                {Array.from({ length: latest }, (_, index) => latest - index).map((number) => (
                  <DropdownMenuRadioItem key={number} value={String(number)}>
                    Version {number}
                    {number === latest && " (latest)"}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {kind !== "text" && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={source ? "Show preview" : "Show source"}
              title={source ? "Show preview" : "Show source"}
              onClick={() => setSource(!source)}
            >
              {source ? <EyeIcon /> : <CodeIcon />}
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Copy document"
            title="Copy document"
            disabled={!ready}
            onClick={copy}
          >
            <CopyIcon />
          </Button>
          {kind === "markdown" ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Download document"
                  title="Download document"
                  disabled={!ready}
                >
                  <DownloadIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => void exported("word")}>
                  Word (.docx)
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void exported("print")}>PDF</DropdownMenuItem>
                <DropdownMenuItem onSelect={save}>Markdown (.md)</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Download document"
              title="Download document"
              disabled={!ready}
              onClick={save}
            >
              <DownloadIcon />
            </Button>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1">
        {content !== undefined ? (
          source ? (
            <Source name={name} content={content} />
          ) : (
            <Preview
              kind={kind}
              name={name}
              title={title}
              content={content}
              writing={live && shown === latest && !!document.pending}
              sources={sources}
            />
          )
        ) : read.error ? (
          <Alert variant="destructive" className="m-3 w-auto">
            <AlertDescription>{errorMessage(read.error)}</AlertDescription>
          </Alert>
        ) : (
          <p role="status" className="p-4 text-xs text-muted-foreground">
            Loading document…
          </p>
        )}
      </div>
    </article>
  );
}
