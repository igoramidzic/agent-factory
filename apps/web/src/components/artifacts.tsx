import { documentKind, type Artifact, type DocumentKind } from "@af/core/api-contract";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import {
  documentIcon,
  MarkdownPage,
  TablePreview,
  useDocumentContent,
} from "@/components/documents";
import { Row } from "@/components/layout/rows";
import { drawingUrl, pageFrame } from "@/lib/documents";
import { formatAge } from "@/lib/format";
import { cn } from "@/lib/utils";

export const KIND_LABELS: Record<DocumentKind, { one: string; many: string }> = {
  markdown: { one: "Document", many: "Documents" },
  html: { one: "Page", many: "Pages" },
  diagram: { one: "Diagram", many: "Diagrams" },
  svg: { one: "Drawing", many: "Drawings" },
  csv: { one: "Table", many: "Tables" },
  text: { one: "Text", many: "Text and code" },
};

/**
 * An artifact as the document its chat knows. `saved` tells apart the saves that fill in one
 * version, which is here when it was last written.
 */
export const artifactDocument = ({ id, name, title, version, updatedAt }: Artifact) => ({
  id,
  name,
  title,
  version,
  saved: Date.parse(updatedAt),
});

/** Whether an element has come near the screen. It then stays that way. */
function useCameNear() {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: "300px" },
    );
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, [near]);
  return { ref, near };
}

/** What draws diagrams is only fetched for one that is shown. */
const DiagramPicture = lazy(() =>
  import("@/components/diagram-picture").catch(() => ({ default: () => null })),
);

/** As much of a text as a card has room for, and some more. */
const EXCERPT = 3000;

/** The top of a page, made small. */
const Small = ({ children, className }: { children: ReactNode; className?: string }) => (
  <div className={cn("size-[200%] origin-top-left scale-50 *:overflow-hidden", className)}>
    {children}
  </div>
);

function Picture({ name, content }: { name: string; content: string }) {
  const excerpt = content.slice(0, EXCERPT);
  switch (documentKind(name)) {
    case "markdown":
      return (
        <Small>
          <MarkdownPage text={excerpt} />
        </Small>
      );
    case "csv":
      return (
        <Small>
          <TablePreview content={excerpt} />
        </Small>
      );
    case "html":
      return (
        <Small className="size-[300%] scale-[0.3333] bg-white">
          {/* Without any permission it runs no scripts, so a page of cards stays quiet. */}
          <iframe
            title=""
            tabIndex={-1}
            sandbox=""
            referrerPolicy="no-referrer"
            srcDoc={pageFrame(content)}
            className="block size-full scheme-light"
          />
        </Small>
      );
    case "svg":
      return (
        <div className="grid h-full place-items-center bg-white p-4">
          <img src={drawingUrl(content)} alt="" className="max-h-full min-h-0 max-w-full" />
        </div>
      );
    case "diagram":
      return (
        <Suspense>
          <DiagramPicture content={content} />
        </Suspense>
      );
    case "text":
      return (
        <Small>
          <pre className="h-full p-6 font-mono text-[0.8125rem] leading-relaxed whitespace-pre-wrap wrap-anywhere">
            {excerpt}
          </pre>
        </Small>
      );
  }
}

/** What an artifact looks like. It is read once it comes near the screen, and only a picture. */
function Thumbnail({ artifact }: { artifact: Artifact }) {
  const { ref, near } = useCameNear();
  const read = useDocumentContent(artifact.chat.id, artifactDocument(artifact), undefined, near);
  const Icon = documentIcon(artifact.name);
  return (
    <div ref={ref} aria-hidden="true" inert className="h-44 overflow-hidden border-b select-none">
      {read.data ? (
        <div className="size-full animate-reveal motion-reduce:animate-none">
          <Picture name={artifact.name} content={read.data.content} />
        </div>
      ) : (
        <div className="grid size-full place-items-center bg-muted/50 text-muted-foreground">
          <Icon className="size-6" />
        </div>
      )}
    </div>
  );
}

interface EntryProps {
  artifact: Artifact;
  now: number;
  /** What the list is narrowed to, to come back to. */
  from: string;
}

function Title({ artifact: { id, title }, from }: Pick<EntryProps, "artifact" | "from">) {
  return (
    // The link covers its whole card or row.
    <Link
      to={"/artifacts/" + id}
      state={{ from }}
      title={title}
      className="min-w-0 truncate font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-1 focus-visible:after:ring-ring"
    >
      {title}
    </Link>
  );
}

export function ArtifactCard({ artifact, now, from }: EntryProps) {
  const { name, updatedAt, chat } = artifact;
  const Icon = documentIcon(name);
  return (
    <li className="relative flex min-w-0 flex-col border bg-card has-[a:hover]:border-foreground/40">
      <Thumbnail artifact={artifact} />
      <div className="grid min-w-0 gap-1 p-3">
        <Title artifact={artifact} from={from} />
        <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <Icon aria-hidden="true" className="size-3.5 shrink-0" />
          <span title={chat.title} className="min-w-0 truncate">
            {KIND_LABELS[documentKind(name)].one} · {formatAge(updatedAt, now)} · {chat.title}
          </span>
        </p>
      </div>
    </li>
  );
}

export function ArtifactRow({ artifact, now, from }: EntryProps) {
  const { name, updatedAt, chat } = artifact;
  const Icon = documentIcon(name);
  return (
    <Row>
      <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-1">
        <Title artifact={artifact} from={from} />
        <span className="sr-only">, {KIND_LABELS[documentKind(name)].one}</span>
      </span>
      <span
        title={chat.title}
        className="max-w-[40%] min-w-0 truncate text-xs text-muted-foreground max-sm:hidden"
      >
        {chat.title}
      </span>
      <span className="w-16 shrink-0 text-right text-xs text-muted-foreground">
        {formatAge(updatedAt, now)}
      </span>
    </Row>
  );
}
