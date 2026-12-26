import { TASK_TITLE_LIMIT } from "@af/core/api-contract";
import { useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/** Takes the place of a chat's title. Enter or leaving it saves, Escape does not. */
export function RenameInput({
  title,
  className,
  onDone,
}: {
  title: string;
  className: string;
  /** Given the new title, if there is one to save. */
  onDone: (title?: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  // Closing the box after Enter or Escape can blur it too, which must not count again.
  const done = useRef(false);
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const next = input.current?.value.replace(/\s+/g, " ").trim();
    onDone(save && next && next !== title ? next : undefined);
  };
  return (
    <input
      ref={input}
      aria-label={`Rename ${title}`}
      autoComplete="off"
      data-1p-ignore
      data-lpignore="true"
      defaultValue={title}
      maxLength={TASK_TITLE_LIMIT}
      className={cn("min-w-0 bg-transparent p-0 outline-none", className)}
      onBlur={() => finish(true)}
      onKeyDown={(event) => {
        // Enter and Escape belong to the input method while it is composing.
        if (event.nativeEvent.isComposing) return;
        if (event.key !== "Enter" && event.key !== "Escape") return;
        event.preventDefault();
        finish(event.key === "Enter");
      }}
    />
  );
}
