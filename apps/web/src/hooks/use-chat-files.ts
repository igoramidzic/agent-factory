import { chatFileLimits, chatFileProblem, type ChatFile } from "@af/core/api-contract";
import { useCallback, useEffect, useState } from "react";
import { prepareFile } from "@/lib/chat-files";

interface Entry {
  file: File;
  id: string;
  /** Came from a long paste, so its text can move into the message. */
  pasted?: boolean;
  content?: ChatFile;
  error?: string;
}

/** Files belong to the mounted chat only. Never put their contents in saved drafts. */
export function useChatFiles(images: boolean, restriction?: string) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [overflow, setOverflow] = useState(false);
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

  // Decode one at a time so dropping several large images doesn't multiply peak memory.
  const pending = entries.find((entry) => !entry.content && !entry.error);
  useEffect(() => {
    if (!pending) return;
    const controller = new AbortController();
    function finish(result: Pick<Entry, "content" | "error">) {
      if (!controller.signal.aborted)
        setEntries((list) =>
          list.map((item) => (item === pending ? { ...item, ...result } : item)),
        );
    }
    void prepareFile(pending.file, controller.signal).then(
      (content) => finish({ content }),
      (error: Error) => finish({ error: error.message }),
    );
    return () => controller.abort();
  }, [pending]);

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
      setEntries((list) => list.filter((entry) => entry.id !== id));
      setOverflow(false);
    },
    clear() {
      setEntries([]);
      setOverflow(false);
    },
    dismiss: overflow ? () => setOverflow(false) : undefined,
    problem,
    blocked: !!pending || !!problem,
    attachment: files.length ? { kind: "files" as const, files } : undefined,
  };
}

export type ChatFiles = ReturnType<typeof useChatFiles>;
