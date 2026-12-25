import { DraftControls } from "./draft-controls";
import type { ChatRepository, FileDiff, TaskChanges } from "@af/core/api-contract";
import {
  ArrowRightIcon,
  ChevronRightIcon,
  FileDiffIcon,
  FolderIcon,
  GitBranchIcon,
  ListTreeIcon,
  Maximize2Icon,
  Minimize2Icon,
  XIcon,
} from "lucide-react";
import {
  createContext,
  memo,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { ChangeCounts } from "@/lib/activity";
import {
  countChanges,
  diffLines,
  fileTree,
  inTreeOrder,
  type DiffLine,
  type TreeNode,
} from "@/lib/changes";
import { cn } from "@/lib/utils";

/** Files with more changed lines than this start folded, as do those after the first hundred. */
const FOLD_LINES = 500;
const FOLD_AFTER = 100;

const STATUS: Record<FileDiff["status"], { letter: string; label: string; className: string }> = {
  added: { letter: "A", label: "Added", className: "text-positive" },
  modified: { letter: "M", label: "Modified", className: "text-warning" },
  deleted: { letter: "D", label: "Deleted", className: "text-negative" },
  renamed: { letter: "R", label: "Renamed", className: "text-info" },
};

function Status({ status }: { status: FileDiff["status"] }) {
  const { letter, label, className } = STATUS[status];
  return (
    <span title={label} className={cn("w-3 shrink-0 text-center font-mono font-medium", className)}>
      <span aria-hidden="true">{letter}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

export function LineCounts({ additions, deletions }: Omit<ChangeCounts, "files">) {
  return (
    <span className="inline-flex shrink-0 gap-1.5 font-mono text-[0.8125rem] tabular-nums">
      {additions > 0 && <span className="text-positive">+{additions}</span>}
      {deletions > 0 && <span className="text-negative">−{deletions}</span>}
    </span>
  );
}

/** Shows and hides the panel. It sits in the task's progress bar, which is always in view. */
export function ChangesButton({
  open,
  counts,
  onClick,
  ref,
}: {
  open: boolean;
  counts: ChangeCounts | undefined;
  onClick: () => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <Button
      ref={ref}
      type="button"
      variant="outline"
      size="sm"
      aria-expanded={open}
      title={open ? "Hide changes" : "Show changes"}
      onClick={onClick}
    >
      <FileDiffIcon data-icon="inline-start" />
      <span className="max-sm:sr-only">Changes</span>
      {counts && counts.files > 0 && <LineCounts {...counts} />}
    </Button>
  );
}

const LINE: Record<DiffLine["kind"], string> = {
  hunk: "bg-muted text-muted-foreground",
  context: "",
  added: "bg-positive/12",
  removed: "bg-negative/12",
  note: "text-muted-foreground italic",
};
const SIGN: Partial<Record<DiffLine["kind"], string>> = { added: "+", removed: "-" };
const NUMBER = "w-11 shrink-0 pr-2 text-right text-muted-foreground/80 select-none";

const DiffScroller = createContext<RefObject<HTMLDivElement | null> | null>(null);
const CHUNK_SIZE = 64;

function LineChunk({ lines }: { lines: DiffLine[] }) {
  const scroller = useContext(DiffScroller);
  const chunk = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!scroller || !chunk.current) return;
    const observer = new IntersectionObserver(
      (entries) => setVisible(entries.at(-1)!.isIntersecting),
      { root: scroller.current, rootMargin: "600px 0px" },
    );
    observer.observe(chunk.current);
    return () => observer.disconnect();
  }, [scroller]);

  // Rows never wrap. Reserve their exact height so jumps and sticky headings stay put.
  return (
    <div ref={chunk} style={{ height: `${lines.length}lh` }}>
      {(!scroller || visible) &&
        lines.map((line, index) => (
          <div key={index} data-line={line.kind} className={cn("flex", LINE[line.kind])}>
            {line.kind === "hunk" ? (
              <span className="px-3 whitespace-pre">⋯ {line.text}</span>
            ) : (
              <>
                <span className={NUMBER}>{line.old}</span>
                <span className={NUMBER}>{line.new}</span>
                <span className="w-4 shrink-0 text-center select-none">{SIGN[line.kind]}</span>
                <span className="pr-4 whitespace-pre">{line.text}</span>
              </>
            )}
          </div>
        ))}
    </div>
  );
}

function Lines({ diff }: { diff: string }) {
  const chunks = useMemo(() => {
    const lines = diffLines(diff);
    // An empty first hunk header has nothing to separate.
    const start = lines[0]?.kind === "hunk" && !lines[0].text ? 1 : 0;
    const chunks = [];
    for (let i = start; i < lines.length; i += CHUNK_SIZE) {
      chunks.push(lines.slice(i, i + CHUNK_SIZE));
    }
    return chunks;
  }, [diff]);
  return (
    <div className="overflow-x-auto overscroll-x-contain">
      <div className="w-max min-w-full py-1 font-mono text-[0.8125rem] leading-5">
        {chunks.map((lines, index) => (
          <LineChunk key={index} lines={lines} />
        ))}
      </div>
    </div>
  );
}

function FileBody({ file }: { file: FileDiff }) {
  if (file.diff) return <Lines diff={file.diff} />;
  const reason = file.binary
    ? "Binary file. There is no text to compare."
    : file.diff === null
      ? "This diff is too long to show here."
      : file.status === "renamed"
        ? "Renamed without other changes."
        : file.status === "modified"
          ? "Only the file’s permissions changed."
          : "Empty file.";
  return <p className="px-3 py-3 text-muted-foreground">{reason}</p>;
}

const FileSection = memo(function FileSection({
  file,
  open,
  onToggle,
  register,
}: {
  file: FileDiff;
  open: boolean;
  onToggle: (path: string, open: boolean) => void;
  register: (path: string, element: HTMLElement | null) => void;
}) {
  return (
    <section
      ref={(element) => {
        register(file.path, element);
        return () => register(file.path, null);
      }}
      aria-label={file.path}
      className="border-b border-input"
    >
      <h3 className="sticky top-0 z-1">
        <button
          type="button"
          aria-expanded={open}
          title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
          className="flex w-full min-w-0 cursor-pointer items-center gap-2 border-b bg-card px-3 py-2 text-left outline-none hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
          onClick={() => onToggle(file.path, !open)}
        >
          <ChevronRightIcon
            aria-hidden="true"
            className={cn(
              "size-4 shrink-0 text-muted-foreground motion-safe:transition-transform",
              open && "rotate-90",
            )}
          />
          <Status status={file.status} />
          {/* Cut at the start: the end of a path is what tells files apart. */}
          <span className="min-w-0 flex-1 truncate text-left font-mono text-[0.8125rem] [direction:rtl]">
            <bdi>{file.path}</bdi>
          </span>
          {file.additions + file.deletions > 0 && <LineCounts {...file} />}
        </button>
      </h3>
      {open && <FileBody file={file} />}
    </section>
  );
});

function Tree({
  nodes,
  depth = 0,
  closed,
  onFolder,
  current,
  onFile,
}: {
  nodes: readonly TreeNode[];
  depth?: number;
  closed: ReadonlySet<string>;
  onFolder: (path: string) => void;
  current: string | undefined;
  onFile: (path: string) => void;
}) {
  const row =
    "flex w-full min-w-0 cursor-pointer items-center gap-1.5 py-1 pr-3 text-left text-[0.8125rem] outline-none hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset";
  return (
    <ul>
      {nodes.map((node) => {
        const indent = { paddingLeft: `${0.5 + depth * 0.75}rem` };
        if (node.kind === "file") {
          const { path, status } = node.file;
          return (
            <li key={path}>
              <button
                type="button"
                title={path}
                aria-current={path === current || undefined}
                style={indent}
                className={cn(row, "aria-[current]:bg-muted aria-[current]:font-medium")}
                onClick={() => onFile(path)}
              >
                <span className="min-w-0 flex-1 truncate pl-5">{node.name}</span>
                <Status status={status} />
              </button>
            </li>
          );
        }
        const open = !closed.has(node.path);
        return (
          <li key={node.path}>
            <button
              type="button"
              aria-expanded={open}
              title={node.path}
              style={indent}
              className={cn(row, "text-muted-foreground")}
              onClick={() => onFolder(node.path)}
            >
              <ChevronRightIcon
                aria-hidden="true"
                className={cn(
                  "size-3.5 shrink-0 motion-safe:transition-transform",
                  open && "rotate-90",
                )}
              />
              <FolderIcon aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="min-w-0 truncate">{node.name}</span>
            </button>
            {open && (
              <Tree
                nodes={node.children}
                depth={depth + 1}
                closed={closed}
                onFolder={onFolder}
                current={current}
                onFile={onFile}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** What the changes are measured against, then where they are: `main → codi-boxes/fix`. */
function Against({ changes }: { changes: TaskChanges }) {
  const { branch, baseBranch, baseSha, draft } = changes;
  if (draft?.published) {
    const { target, branch } = draft.published;
    return (
      <p className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
        <GitBranchIcon aria-hidden="true" className="size-3.5 shrink-0" />
        {target !== branch && (
          <>
            <code className="truncate" title={target}>
              {target}
            </code>
            <ArrowRightIcon aria-hidden="true" className="size-3.5 shrink-0" />
          </>
        )}
        <code className="truncate text-foreground" title={branch}>
          {branch}
        </code>
      </p>
    );
  }
  if (!baseBranch) return null;
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-[0.8125rem]">
      <GitBranchIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
      <code className="min-w-0 shrink truncate text-muted-foreground" title={baseBranch}>
        {baseBranch}
      </code>
      {baseSha && (
        <code className="shrink-0 text-muted-foreground max-sm:hidden" title={baseSha}>
          @ {baseSha.slice(0, 7)}
        </code>
      )}
      <ArrowRightIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="sr-only">to</span>
      <span className="min-w-0 truncate text-foreground" title={branch ?? undefined}>
        {branch ? <code>{branch}</code> : "Not pushed yet"}
      </span>
    </p>
  );
}

const toggled = (set: ReadonlySet<string>, value: string) => {
  const next = new Set(set);
  if (!next.delete(value)) next.add(value);
  return next;
};

/** A file to bring into view. A new object each time, so that the same one can be asked for again. */
export interface ChangesTarget {
  path: string;
}

function Files({
  files,
  showTree,
  target,
}: {
  files: readonly FileDiff[];
  showTree: boolean;
  target: ChangesTarget | undefined;
}) {
  const [closedFolders, setClosedFolders] = useState<ReadonlySet<string>>(new Set());
  /** What someone folded or unfolded themselves. */
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [jump, setJump] = useState<ChangesTarget>();
  const [asked, setAsked] = useState<ChangesTarget>();
  const goTo = (to: ChangesTarget) => {
    setJump(to);
    setFolds((folds) => new Map(folds).set(to.path, true));
  };
  if (target && target !== asked) {
    setAsked(target);
    goTo(target);
  }
  const scroller = useRef<HTMLDivElement>(null);
  // Only the diffs scroll. scrollIntoView would move the page behind them as well.
  useLayoutEffect(() => {
    const section = jump && sections.current.get(jump.path);
    if (!section || !scroller.current) return;
    scroller.current.scrollTop +=
      section.getBoundingClientRect().top - scroller.current.getBoundingClientRect().top;
  }, [jump]);
  const sections = useRef(new Map<string, HTMLElement>());
  const [register] = useState(() => (path: string, element: HTMLElement | null) => {
    if (element) sections.current.set(path, element);
    else sections.current.delete(path);
  });
  const [fold] = useState(
    () => (path: string, open: boolean) => setFolds((folds) => new Map(folds).set(path, open)),
  );

  const { tree, ordered, virtualize } = useMemo(() => {
    const tree = fileTree(files);
    const ordered = inTreeOrder(tree);
    const { additions, deletions } = countChanges(ordered);
    // Paint small reviews immediately, without waiting for the first observer callback.
    const virtualize = typeof IntersectionObserver !== "undefined" && additions + deletions > 100;
    return { tree, ordered, virtualize };
  }, [files]);

  return (
    <div className="flex min-h-0 flex-1 flex-row-reverse">
      {showTree && (
        <nav
          aria-label="Changed files"
          className="flex w-36 shrink-0 flex-col border-l border-input bg-card @lg:w-48 @2xl:w-64"
        >
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1">
            <Tree
              nodes={tree}
              closed={closedFolders}
              onFolder={(path) => setClosedFolders((closed) => toggled(closed, path))}
              current={jump?.path}
              onFile={(path) => goTo({ path })}
            />
          </div>
        </nav>
      )}
      <div
        ref={scroller}
        className="panel-scroll min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <DiffScroller value={virtualize ? scroller : null}>
          {ordered.map((file, index) => (
            <FileSection
              key={file.path}
              file={file}
              open={
                folds.get(file.path) ??
                (index < FOLD_AFTER && file.additions + file.deletions <= FOLD_LINES)
              }
              onToggle={fold}
              register={register}
            />
          ))}
        </DiffScroller>
      </div>
    </div>
  );
}

export const sameRepository = (a: ChatRepository, b: ChatRepository) =>
  a.tla === b.tla && a.repo === b.repo;

/** The files a task has changed, and how. Updates in place while the author works. */
export function ChangesPanel({
  changes: source,
  repositories,
  repository,
  onRepository,
  busy,
  error,
  target,
  full,
  onFull,
  onClose,
}: {
  changes: TaskChanges | undefined;
  /** Every repository to choose from, for a chat that changed more than one. */
  repositories?: TaskChanges["repositories"];
  /** The one shown, unless it is the one the chat works in. */
  repository?: ChatRepository | undefined;
  onRepository?: ((repository: ChatRepository) => void) | undefined;
  busy?: boolean;
  error?: string | undefined;
  target?: ChangesTarget | undefined;
  full?: boolean;
  /** Absent where it cannot fill the window. */
  onFull?: ((full: boolean) => void) | undefined;
  /** Absent inside the side panel, which has its own controls for this and for Escape. */
  onClose?: (() => void) | undefined;
}) {
  const draft = source?.draft;
  const place = repository && repository.tla + "/" + repository.repo;
  // Everything edited so far, including what has been published or is still being written.
  const changes = source && { ...source, files: draft?.allChanges ?? source.files };
  const panel = useRef<HTMLElement>(null);
  // A phone has no room for the files beside their diffs until someone asks for them.
  const [showTree, setShowTree] = useState(() => window.matchMedia("(min-width: 40rem)").matches);
  const counts = changes && countChanges(changes.files);
  // Escape steps back, unless a menu or dialog took it, or someone is writing a message.
  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    const typing =
      event.target instanceof HTMLElement &&
      !!event.target.closest("textarea,[role=textbox]") &&
      !panel.current?.contains(event.target);
    if (event.key !== "Escape" || event.defaultPrevented || typing || !onFull || !onClose) return;
    event.preventDefault();
    if (full) onFull(false);
    else onClose();
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onEscape(event);
    document.addEventListener("keydown", listen);
    return () => document.removeEventListener("keydown", listen);
  }, []);
  return (
    <aside
      ref={panel}
      aria-label="Changes"
      className="@container flex h-full flex-col overflow-hidden bg-background text-xs"
    >
      <header
        className={cn(
          "flex min-h-10 shrink-0 items-center gap-2 border-b border-input py-1.5 pr-2 pl-4",
          onClose && "bg-card",
        )}
      >
        {/* Inside the side panel its tab already says what this is. */}
        <h2
          className={cn(
            "flex shrink-0 items-center gap-2 text-sm font-semibold",
            !onClose && "sr-only",
          )}
        >
          <FileDiffIcon aria-hidden="true" className="size-4 text-muted-foreground" />
          Changes
        </h2>
        <div className="min-w-0 flex-1">{changes && <Against changes={changes} />}</div>
        {counts && counts.files > 0 && (
          <span className="shrink-0 max-sm:hidden">
            <LineCounts {...counts} />
          </span>
        )}
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-pressed={showTree}
            aria-label="File explorer"
            title={showTree ? "Hide file explorer" : "Show file explorer"}
            className="aria-pressed:bg-muted"
            onClick={() => setShowTree(!showTree)}
          >
            <ListTreeIcon />
          </Button>
          {onFull && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="max-lg:hidden"
              aria-label={full ? "Restore changes" : "Maximize changes"}
              title={full ? "Restore (Esc)" : "Maximize"}
              onClick={() => onFull(!full)}
            >
              {full ? <Minimize2Icon /> : <Maximize2Icon />}
            </Button>
          )}
          {onClose && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Close changes"
              title="Close (Esc)"
              onClick={onClose}
            >
              <XIcon />
            </Button>
          )}
        </div>
      </header>
      {repositories && repositories.length > 1 && (
        <div
          role="group"
          aria-label="Repository"
          className="flex shrink-0 gap-1 overflow-x-auto border-b border-input px-2 py-1"
        >
          {repositories.map((r) => (
            <Button
              key={r.tla + "/" + r.repo}
              type="button"
              variant="ghost"
              size="sm"
              title={r.slug + (r.working ? " · Working here now" : "")}
              aria-pressed={repository ? sameRepository(repository, r) : r.working}
              className="h-7 shrink-0 text-xs font-normal text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
              onClick={() => onRepository?.({ tla: r.tla, repo: r.repo })}
            >
              <span className="max-w-48 truncate">{r.repo}</span>
              {r.files > 0 && <LineCounts additions={r.additions} deletions={r.deletions} />}
            </Button>
          ))}
        </div>
      )}
      {draft && <DraftControls key={place} draft={draft} busy={!!busy} repository={repository} />}
      {changes && !changes.files.length && <p className="p-4 text-muted-foreground">No changes.</p>}
      {error && (
        <Alert variant="destructive" className="m-4 w-auto">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {changes && changes.files.length > 0 && (
        <Files key={place} files={changes.files} showTree={showTree} target={target} />
      )}
      {!changes && !error && (
        <p role="status" className="px-4 py-10 text-center text-muted-foreground">
          Loading changes…
        </p>
      )}
    </aside>
  );
}
