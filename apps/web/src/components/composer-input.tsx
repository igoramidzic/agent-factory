import { SquareTerminalIcon } from "lucide-react";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  type AriaAttributes,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

export type ComposerField = HTMLTextAreaElement | HTMLDivElement;
export const promptLimit = 20000;

// Explicitly quoted paths round-trip through saved drafts and the message queue.
// An unfinished @query, an email or a plain @name stays editable.
const fileToken = /(?<![^\s(])@"((?:[^"\\\r\n]|\\["\\])+)"/g;

function textOf(node: Node): string {
  if (node instanceof Text) return node.data.replaceAll("\u00a0", " ");
  if (node instanceof HTMLElement && node.dataset.file) return node.dataset.file;
  if (node instanceof HTMLBRElement) return "\n";
  return Array.from(node.childNodes, textOf).join("");
}

// Translate browser positions to offsets in the actual prompt, including the full paths.
function selection(input: ComposerField) {
  if (input instanceof HTMLTextAreaElement)
    return [input.selectionStart, input.selectionEnd] as const;
  const current = window.getSelection();
  if (
    !current?.rangeCount ||
    !input.contains(current.anchorNode) ||
    !input.contains(current.focusNode)
  )
    return;
  const range = current.getRangeAt(0);
  const before = range.cloneRange();
  before.selectNodeContents(input);
  before.setEnd(range.startContainer, range.startOffset);
  const start = textOf(before.cloneContents()).length;
  return [start, range.collapsed ? start : start + textOf(range.cloneContents()).length] as const;
}

export function focusAt(input: ComposerField, offset = promptLimit) {
  input.focus({ preventScroll: true });
  if (input instanceof HTMLTextAreaElement) {
    input.setSelectionRange(offset, offset);
    return;
  }
  const current = window.getSelection();
  for (const [index, child] of input.childNodes.entries()) {
    if (offset === 0) return current?.collapse(input, index);
    const length = textOf(child).length;
    if (offset <= length) {
      if (child instanceof Text) current?.collapse(child, offset);
      else current?.collapse(input, index + 1);
      return;
    }
    offset -= length;
  }
  current?.collapse(input, input.childNodes.length);
}

interface Props extends AriaAttributes {
  input: RefObject<ComposerField | null>;
  value: string;
  files: boolean;
  className: string;
  disabled: boolean;
  readOnly: boolean;
  placeholder: string;
  onKeyDown: (event: KeyboardEvent<ComposerField>) => void;
  onCaret: (position: number | null) => void;
  onFocus: () => void;
  onEdit: (value: string, position: number | null) => void;
}

export function ComposerInput({
  input,
  value,
  files,
  className,
  disabled,
  readOnly,
  placeholder,
  onKeyDown,
  onCaret,
  onEdit,
  ...props
}: Props) {
  const template = useRef<HTMLSpanElement>(null);
  const restore = useRef<number | null>(null);
  const tokens = files ? Array.from(value.matchAll(fileToken)) : [];
  const rich = tokens.length > 0;

  // Leave ordinary typing and composition to the browser. Only rebuild on an
  // external edit, e.g. inserting a second file, restoring a draft or pasting.
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    if (
      field instanceof HTMLDivElement &&
      template.current &&
      (textOf(field) !== value || field.querySelectorAll("[data-file]").length !== tokens.length)
    ) {
      const nodes: (string | Node)[] = [];
      let offset = 0;
      for (const token of tokens) {
        if (token.index > offset) nodes.push(value.slice(offset, token.index));
        const chip = template.current.cloneNode(true) as HTMLSpanElement;
        chip.dataset.file = token[0];
        chip.title = token[1]!.replace(/\\(["\\])/g, "$1");
        chip.lastElementChild!.textContent = chip.title.split("/").at(-1)!;
        nodes.push(chip);
        offset = token.index + token[0].length;
      }
      if (offset < value.length) nodes.push(value.slice(offset));
      field.replaceChildren(...nodes);
    }
    if (restore.current !== null) {
      focusAt(field, restore.current);
      restore.current = null;
    }
  });

  function caret(field: ComposerField) {
    const range = selection(field);
    return range && range[0] === range[1] ? range[0] : null;
  }

  // The catalog can finish loading after the page focused a restored draft.
  const bind = useCallback(
    (field: ComposerField | null) => {
      const previous = input.current;
      if (!field && previous && document.activeElement === previous)
        restore.current ??= selection(previous)?.[0] ?? promptLimit;
      input.current = field;
    },
    [input],
  );
  const shared = {
    ...props,
    ref: bind,
    onSelect: () => input.current && onCaret(caret(input.current)),
  };
  function replace(start: number, end: number, text: string) {
    if (disabled || readOnly) return;
    const next = value.slice(0, start) + text + value.slice(end);
    if (next.length > promptLimit) return;
    restore.current = start + text.length;
    onEdit(next, restore.current);
  }

  function deleteFile(backward: boolean) {
    const range = input.current && selection(input.current);
    if (!range) return false;
    const [position, endPosition] = range;
    if (endPosition !== position) {
      replace(position, endPosition, "");
      return true;
    }
    for (const token of tokens) {
      const end = token.index + token[0].length;
      const after = end + Number(value[end] === " ");
      if (backward ? position === after || position === end : position === token.index) {
        replace(token.index, after, "");
        return true;
      }
    }
    return false;
  }

  // Virtual keyboards can send a deletion without a Backspace keydown.
  useLayoutEffect(() => {
    const field = input.current;
    if (!(field instanceof HTMLDivElement) || disabled || readOnly) return;
    function beforeInput(event: InputEvent) {
      if (!event.cancelable || event.isComposing) return;
      if (event.inputType === "deleteContentBackward" && deleteFile(true)) event.preventDefault();
      if (event.inputType === "deleteContentForward" && deleteFile(false)) event.preventDefault();
    }
    field.addEventListener("beforeinput", beforeInput);
    return () => field.removeEventListener("beforeinput", beforeInput);
  });

  if (!rich)
    return (
      <Textarea
        {...shared}
        className={className}
        value={value}
        rows={2}
        maxLength={promptLimit}
        disabled={disabled}
        readOnly={readOnly}
        placeholder={placeholder}
        onKeyDown={onKeyDown}
        onChange={({ currentTarget }) => {
          const position = caret(currentTarget);
          if (files && currentTarget.value.match(fileToken)) restore.current = position;
          onEdit(currentTarget.value, position);
        }}
      />
    );

  return (
    <>
      <span hidden>
        <span
          ref={template}
          contentEditable={false}
          className="inline-flex max-w-full items-baseline gap-1 align-baseline font-medium text-info"
        >
          <SquareTerminalIcon className="size-3.5 shrink-0 self-center" />
          <span className="truncate" />
        </span>
      </span>
      <div
        {...shared}
        role="textbox"
        aria-multiline="true"
        aria-disabled={disabled}
        aria-readonly={readOnly}
        contentEditable={!disabled && !readOnly}
        className={cn(
          className,
          "w-full overflow-y-auto wrap-anywhere whitespace-pre-wrap outline-none aria-disabled:opacity-50",
        )}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          onKeyDown(event);
          if (event.defaultPrevented || disabled || readOnly) return;
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
            event.preventDefault();
            window.getSelection()?.selectAllChildren(event.currentTarget);
          } else if (event.key === "Enter") {
            event.preventDefault();
            const range = selection(event.currentTarget);
            if (range) replace(...range, "\n");
          } else if (
            (event.key === "Backspace" || event.key === "Delete") &&
            deleteFile(event.key === "Backspace")
          ) {
            event.preventDefault();
          }
        }}
        onInput={({ currentTarget }) => {
          const next = textOf(currentTarget);
          const position = caret(currentTarget);
          if (next.length > promptLimit || readOnly || disabled) {
            restore.current = position;
            onEdit(value, position);
            return;
          }
          if (!next.match(fileToken)) restore.current = position;
          onEdit(next, position);
        }}
        onPaste={(event) => {
          event.preventDefault();
          const range = selection(event.currentTarget);
          if (range)
            replace(...range, event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n"));
        }}
        onDrop={(event) => event.preventDefault()}
        onCopy={(event) => {
          const range = selection(event.currentTarget);
          if (!range) return;
          event.preventDefault();
          event.clipboardData.setData("text/plain", value.slice(...range));
        }}
        onCut={(event) => {
          const range = selection(event.currentTarget);
          if (!range) return;
          event.preventDefault();
          event.clipboardData.setData("text/plain", value.slice(...range));
          replace(...range, "");
        }}
      />
    </>
  );
}
