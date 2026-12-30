import { ApiError } from "@af/client/browser";
import type { ChatFile } from "@af/core/api-contract";
import { useQuery } from "@tanstack/react-query";
import {
  FileCodeIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FileUpIcon,
  ImageIcon,
  LoaderIcon,
  PlusIcon,
  TextCursorInputIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { IconButton } from "@/components/icon-button";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import type { ChatFiles } from "@/hooks/use-chat-files";
import type { MessageFiles } from "@/lib/timeline";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

export function FilePicker({ add, disabled }: { add: ChatFiles["add"]; disabled: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        hidden
        type="file"
        multiple
        disabled={disabled}
        aria-label="Choose files"
        onChange={({ currentTarget }) => {
          if (currentTarget.files?.length) add(currentTarget.files);
          currentTarget.value = "";
        }}
      />
      <IconButton
        size="icon"
        disabled={disabled}
        label="Attach files"
        title="Attach files, images or long text. Uploads start immediately."
        onClick={() => input.current?.click()}
      >
        <PlusIcon />
      </IconButton>
    </>
  );
}

function fileInfo(name: string) {
  const type = name.split(".").pop()?.toLowerCase();
  if (type === "csv" || type === "tsv")
    return { Icon: FileSpreadsheetIcon, color: "text-positive" };
  if (type === "pdf") return { Icon: FileTextIcon, color: "text-negative" };
  if (type && /^(ts|tsx|js|jsx|py|rs|go|html|css|xml|json|yaml|yml|sh)$/.test(type))
    return { Icon: FileCodeIcon, color: "text-warning" };
  return { Icon: FileTextIcon, color: "text-info" };
}

type Entry = ChatFiles["entries"][number];

// Keep sent files, draft files and loading placeholders the same size.
const fileCard =
  "group/file relative size-30.5 max-w-full shrink-0 overflow-hidden rounded-[10px] bg-popover text-popover-foreground outline-1 -outline-offset-1 outline-foreground/10 dark:outline-foreground/15";

function Preview(props: { entry: Entry } | { sent: ChatFile }) {
  const sent = "sent" in props;
  const content = sent ? props.sent : props.entry.content;
  const name = sent ? props.sent.name : props.entry.file.name;
  const error = !sent && props.entry.error;
  const firstPage = content?.kind === "text" ? content.firstPagePng : undefined;
  const png = content?.kind === "image" ? content.png : firstPage;
  const src = png && "data:image/png;base64," + png;
  const { Icon, color } =
    content?.kind === "image" ? { Icon: ImageIcon, color: "text-[#ff4fa3]" } : fileInfo(name);
  const text = content?.kind === "text" && (
    <pre className="bg-muted p-3 font-mono wrap-anywhere whitespace-pre-wrap">{content.text}</pre>
  );
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          type="button"
          title={name}
          aria-label={"Preview " + name}
          disabled={!content}
          className="grid size-full grid-cols-1 grid-rows-[minmax(0,1fr)_2rem] overflow-hidden rounded-[inherit] text-left transition-colors hover:enabled:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          {src ? (
            <img
              src={src}
              alt=""
              draggable={false}
              className={cn("size-full bg-muted object-cover", firstPage && "object-top")}
            />
          ) : content?.kind === "text" ? (
            <span className="overflow-hidden bg-muted/60 p-2 text-[0.625rem]/3.5 wrap-anywhere whitespace-pre-wrap text-muted-foreground">
              <span className="line-clamp-5">{content.text.trimStart().slice(0, 180)}</span>
            </span>
          ) : (
            <span className="grid place-items-center bg-muted text-[0.75rem] text-muted-foreground">
              {error ? (
                <span className="text-negative">Can't attach</span>
              ) : (
                <LoaderIcon aria-label="Reading file" className="size-4 animate-spin" />
              )}
            </span>
          )}
          <span className="flex min-w-0 items-center gap-1 px-2 text-[0.75rem] font-medium">
            <Icon className={cn("size-4 shrink-0", color)} />
            <span className="truncate">{name}</span>
          </span>
        </button>
      </DialogTrigger>
      {content && (
        <DialogContent className="sm:max-w-2xl">
          <div className="grid gap-1 pr-8">
            <DialogTitle className="truncate">{name}</DialogTitle>
            <DialogDescription>
              {content.kind === "image" ? "Image" : firstPage ? "Extracted text" : "Text"}{" "}
              {sent ? "attached to this message" : "shared with the model when you send"}
            </DialogDescription>
          </div>
          <DialogBody>
            {content.kind === "image" ? (
              <img
                src={src}
                alt={name}
                className="mx-auto max-h-[65dvh] max-w-full object-contain"
              />
            ) : firstPage ? (
              <Tabs defaultValue="page" className="min-w-0">
                <TabsList aria-label="PDF preview">
                  <TabsTrigger value="page">First page</TabsTrigger>
                  <TabsTrigger value="text">Extracted text</TabsTrigger>
                </TabsList>
                <TabsContent value="page" className="bg-muted p-2">
                  <img
                    src={src}
                    alt={"Page 1 of " + name}
                    className="mx-auto max-h-[65dvh] max-w-full shadow-sm"
                  />
                </TabsContent>
                <TabsContent value="text">{text}</TabsContent>
              </Tabs>
            ) : (
              text
            )}
          </DialogBody>
        </DialogContent>
      )}
    </Dialog>
  );
}

// Reserve the space before loading so the thread stays anchored while it scrolls.
export function SentFiles({ taskId, seq, count }: MessageFiles) {
  const { client } = useSession();
  const row = useRef<HTMLUListElement>(null);
  const [nearby, setNearby] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (nearby || !row.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNearby(true);
      },
      { root: row.current.closest('[data-slot="task-history"]'), rootMargin: "400px 0px" },
    );
    observer.observe(row.current);
    return () => observer.disconnect();
  }, [nearby]);
  const files = useQuery({
    queryKey: ["messageFiles", taskId, seq],
    queryFn: () => client.messageFiles(taskId, seq),
    enabled: nearby,
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  });
  if (files.isError) {
    if (files.error instanceof ApiError && files.error.status === 404)
      return (
        <span className="justify-self-end text-xs text-muted-foreground">
          Attachment preview unavailable
        </span>
      );
    return (
      <Button
        className="justify-self-end"
        size="sm"
        variant="outline"
        onClick={() => void files.refetch()}
      >
        Retry attachment previews
      </Button>
    );
  }
  return (
    <ul
      ref={row}
      aria-label="Sent attachments"
      aria-busy={!files.data}
      className="flex flex-wrap justify-end gap-2"
    >
      {Array.from({ length: count }, (_, index) => {
        const file = files.data?.[index];
        return (
          <li key={index} className={fileCard}>
            {file ? (
              <Preview sent={file} />
            ) : (
              <span className="block size-full animate-pulse bg-muted" />
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function FileTray({
  files,
  moveToMessage,
  disabled = false,
}: {
  /** Returns the move for a pasted entry, or nothing when its text won't fit. */
  moveToMessage?: (id: string, text: string) => (() => void) | undefined;
  files: Pick<ChatFiles, "entries" | "problem" | "dismiss" | "remove"> & { retry?: () => void };
  disabled?: boolean;
}) {
  if (!files.entries.length && !files.problem) return null;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-1.5 px-2 pt-2">
      {!!files.entries.length && (
        <ul
          aria-label="Attachments"
          aria-live="polite"
          className="flex min-w-0 gap-2 overflow-x-auto p-px"
        >
          {files.entries.map((entry) => {
            const pasted = entry.pasted && entry.content?.kind === "text" && entry.content.text;
            const move = pasted ? moveToMessage?.(entry.id, pasted) : undefined;
            const action =
              (entry.error || (entry.content && !entry.uploading) ? "Remove " : "Cancel ") +
              entry.file.name;
            return (
              <li
                key={entry.id}
                className={cn(
                  fileCard,
                  entry.error && "outline-negative/60 dark:outline-negative/60",
                )}
              >
                <Preview entry={entry} />
                {pasted && moveToMessage && (
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="outline"
                    className="absolute top-1 right-8 rounded-full bg-card shadow-sm group-focus-within/file:opacity-100 group-hover/file:opacity-100 dark:bg-card pointer-fine:opacity-0"
                    aria-label={"Move " + entry.file.name + " into the message"}
                    title={move ? "Edit in message" : "Too long to fit in the message"}
                    disabled={disabled || !move}
                    onClick={move}
                  >
                    <TextCursorInputIcon className="size-3.5" />
                  </Button>
                )}
                {entry.uploading && (
                  <span
                    role="status"
                    className="pointer-events-none absolute bottom-8 left-0 flex w-full items-center gap-1 bg-background/90 px-2 py-1 text-xs"
                  >
                    <LoaderIcon className="size-3 animate-spin" /> Uploading…
                  </span>
                )}
                <Button
                  type="button"
                  size="icon-xs"
                  variant="outline"
                  className={cn(
                    "absolute top-1 right-1 rounded-full bg-card shadow-sm dark:bg-card",
                    entry.content &&
                      !entry.uploading &&
                      !entry.error &&
                      "pointer-fine:opacity-0 group-hover/file:opacity-100 group-focus-within/file:opacity-100",
                  )}
                  aria-label={action}
                  title={action}
                  disabled={disabled && !entry.uploading}
                  onClick={() => files.remove(entry.id)}
                >
                  <XIcon className="size-3.5" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {files.problem && (
        <div
          role="alert"
          className="flex items-center justify-between gap-1 px-1 text-xs text-negative wrap-anywhere"
        >
          {files.problem}
          {files.retry && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={files.retry}
            >
              Retry upload
            </Button>
          )}
          {files.dismiss && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Dismiss file warning"
              onClick={files.dismiss}
            >
              <XIcon />
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** The dock portals its form between pages. Listen on the current chat column
 * in the DOM so drops on the editor, history and margins all take the same path. */
export function FileDrop({
  slot,
  add,
}: {
  slot: RefObject<HTMLDivElement | null>;
  add?: ChatFiles["add"];
}) {
  const [target, setTarget] = useState<HTMLElement>();
  useLayoutEffect(() => {
    const area =
      slot.current?.closest<HTMLElement>('[data-slot="task-page"], main') ?? slot.current;
    if (!area) return;
    let depth = 0;
    function drag(event: DragEvent) {
      // Some browsers clear the transfer before the final dragleave.
      if (event.type === "dragleave") {
        depth = Math.max(0, depth - 1);
        if (!depth) setTarget(undefined);
        return;
      }
      const transfer = event.dataTransfer;
      if (!transfer || (!transfer.files?.length && !transfer.types?.includes("Files"))) return;
      event.preventDefault();
      if (event.type === "drop") {
        depth = 0;
        setTarget(undefined);
        if (transfer.files?.length) add?.(transfer.files);
      } else {
        if (event.type === "dragenter") depth++;
        transfer.dropEffect = add ? "copy" : "none";
        if (add && area) setTarget(area);
      }
    }
    const events = ["dragenter", "dragover", "dragleave", "drop"] as const;
    for (const type of events) area.addEventListener(type, drag);
    return () => {
      for (const type of events) area.removeEventListener(type, drag);
    };
  }, [add, slot]);
  // The frame is laid over the area only while files are held over it. The area is not
  // positioned the rest of the time: a chat's details and corner controls are held to the
  // room it shares with its panel, which covers them when it opens.
  useLayoutEffect(() => {
    const position = target && getComputedStyle(target).position;
    if (!target || (position && position !== "static")) return;
    const before = target.style.position;
    target.style.position = "relative";
    return () => {
      target.style.position = before;
    };
  }, [target]);

  return (
    target &&
    add &&
    createPortal(
      <div className="pointer-events-none absolute inset-2 z-30 grid place-items-center border-2 border-dashed border-ring bg-background/90 text-center backdrop-blur-xs">
        <div role="status" className="grid justify-items-center gap-2 p-4">
          <FileUpIcon className="size-7" />
          <span className="text-base font-medium">Drop files to attach</span>
          <span className="text-xs text-muted-foreground">
            Uploads start when you drop the files.
          </span>
        </div>
      </div>,
      target,
    )
  );
}
