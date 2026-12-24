import { ApiError } from "@af/client/browser";
import {
  chatFileLimits,
  chatFileProblem,
  type ChatFile,
  type ChatUpload,
} from "@af/core/api-contract";
import { useCallback, useEffect, useRef, useState } from "react";
import { prepareFile } from "@/lib/chat-files";
import { useSession } from "@/lib/session";

interface Entry {
  file: File;
  id: string;
  /** Came from a long paste, so its text can move into the message. */
  pasted?: boolean;
  content?: ChatFile;
  error?: string;
  uploading?: boolean;
  upload?: Promise<ChatUpload | undefined>;
}

/** Files belong to the mounted chat only. Never put their contents in saved drafts. */
export function useChatFiles(images: boolean, restriction?: string) {
  const { client } = useSession();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [overflow, setOverflow] = useState(false);
  const transfers = useRef(new Map<string, (discard: boolean) => void>());
  useEffect(() => {
    const current = transfers.current;
    return () => {
      for (const stop of current.values()) stop(true);
      current.clear();
    };
  }, []);

  // Start each transfer as soon as its local preview is ready. Network I/O can
  // overlap decoding the next file. A slow upload never changes the file order.
  const upload = useCallback(
    (id: string, content: ChatFile) => {
      const controller = new AbortController();
      const { signal } = controller;
      const update = (patch: Partial<Entry>) => {
        if (!signal.aborted)
          setEntries((list) => list.map((item) => (item.id === id ? { ...item, ...patch } : item)));
      };
      const discard = (key: string) => {
        // Expiry also covers a tab closing or an offline removal.
        void client.discardChatUpload(key).catch(() => {});
      };
      let saved: string | undefined;
      let timer: number | undefined;
      transfers.current.set(id, (remove) => {
        controller.abort();
        window.clearTimeout(timer);
        if (remove && saved) discard(saved);
      });
      const result = client.uploadChatFile(content, signal).then(
        (ticket) => {
          if (signal.aborted) {
            discard(ticket.id);
            return undefined;
          }
          saved = ticket.id;
          update({ uploading: false });
          timer = window.setTimeout(
            () => update({ error: "Upload expired." }),
            Math.max(0, Date.parse(ticket.expiresAt) - Date.now()),
          );
          return ticket;
        },
        (error: unknown) => {
          update({
            uploading: false,
            error:
              error instanceof ApiError && error.status === 422 ? error.message : "Upload failed.",
          });
          return undefined;
        },
      );
      update({ content, upload: result, uploading: true, error: undefined });
    },
    [client],
  );
  const add = useCallback(
    (files: ArrayLike<File>, pasted = false) => {
      if (entries.length + files.length > chatFileLimits.count) {
        setOverflow(true);
        return;
      }
      const next = Array.from(files, (file) => ({ id: crypto.randomUUID(), file, pasted }));
      setOverflow(false);
      setEntries((previous) => [...previous, ...next]);
    },
    [entries.length],
  );

  // Bound decoded photo memory without making every file wait for the slowest.
  // Each transfer owns its cancellation callback from preparation through upload.
  const pending = entries.filter((entry) => !entry.content && !entry.error);
  useEffect(() => {
    for (const entry of pending.slice(0, 2)) {
      if (transfers.current.has(entry.id)) continue;
      const controller = new AbortController();
      transfers.current.set(entry.id, () => controller.abort());
      void prepareFile(entry.file, controller.signal).then(
        (content) => {
          if (!controller.signal.aborted) upload(entry.id, content);
        },
        (error: Error) => {
          if (!controller.signal.aborted)
            setEntries((list) =>
              list.map((item) => (item === entry ? { ...item, error: error.message } : item)),
            );
        },
      );
    }
  }, [pending, upload]);

  const files = entries.flatMap(({ content }) => content ?? []);
  const hasImages = files.some((file) => file.kind === "image");
  const failed = entries.find((entry) => entry.error);
  const problem =
    (overflow && `Attach up to ${chatFileLimits.count} files. This selection wasn't added.`) ||
    (failed && `${failed.file.name} — ${failed.error}`) ||
    (entries.length > 0 && restriction) ||
    (hasImages && !images && "Choose a model that accepts images or remove the images.") ||
    chatFileProblem(files);
  return {
    entries,
    add,
    addText(text: string) {
      const names = new Set(entries.map(({ file }) => file.name));
      let name = "Pasted text.txt";
      for (let n = 2; names.has(name); n++) name = `Pasted text ${n}.txt`;
      add([new File([text], name, { type: "text/plain" })], true);
    },
    restricted: !!restriction,
    remove(id: string) {
      transfers.current.get(id)?.(true);
      transfers.current.delete(id);
      setEntries((list) => list.filter((entry) => entry.id !== id));
      setOverflow(false);
    },
    clear() {
      for (const stop of transfers.current.values()) stop(false);
      transfers.current.clear();
      setEntries([]);
      setOverflow(false);
    },
    dismiss: overflow ? () => setOverflow(false) : undefined,
    retry:
      !overflow && failed?.content
        ? () => {
            transfers.current.get(failed.id)?.(true);
            upload(failed.id, failed.content!);
          }
        : undefined,
    problem,
    blocked: pending.length > 0 || !!problem,
    async waitForUploads() {
      if (!entries.length) return;
      const ids = await Promise.all(
        entries.map(async (entry) => {
          const ticket = await entry.upload;
          if (!transfers.current.has(entry.id))
            throw new Error("Upload cancelled. Message not sent.");
          if (!ticket || Date.parse(ticket.expiresAt) <= Date.now())
            throw new Error("Retry the upload before sending.");
          return ticket.id;
        }),
      );
      return { kind: "uploads" as const, ids };
    },
  };
}

export type ChatFiles = ReturnType<typeof useChatFiles>;
