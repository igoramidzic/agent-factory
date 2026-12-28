import {
  isPluginStart,
  isPluginEnd,
  mentionablePlugins,
  type ComposerMention,
} from "@af/core/api-contract";
import { MentionChip } from "@/components/mention-chip";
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

function textOf(node: Node): string {
  if (node instanceof Text) return node.data.replaceAll("\u00a0", " ");
  if (node instanceof HTMLElement && node.dataset.mention) return node.dataset.mention;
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

/** Where new text goes if the person is in the box. */
export function selectionEnd(input: ComposerField | null) {
  return input && document.activeElement === input ? selection(input)?.[1] : undefined;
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
  tokens: ComposerMention[];
  className: string;
  /** The height to start from, where the browser can't size the box to its text. */
  rows?: number;
  disabled: boolean;
  readOnly: boolean;
  placeholder: string;
  /** Follows a chip that is alone in the box, where the placeholder cannot show. */
  ghost?: string | undefined;
  onKeyDown: (event: KeyboardEvent<ComposerField>) => void;
  onCaret: (position: number | null) => void;
  onFocus: () => void;
  onEdit: (value: string, position: number | null) => void;
}

export function ComposerInput({
  input,
  value,
  tokens,
  className,
  rows = 2,
  disabled,
  readOnly,
  placeholder,
  ghost,
  onKeyDown,
  onCaret,
  onEdit,
  ...props
}: Props) {
  const templates = useRef<HTMLSpanElement>(null);
  const restore = useRef<number | null>(null);
  const rich = tokens.length > 0;

  // Leave ordinary typing and composition to the browser. Only rebuild on an
  // external edit, e.g. inserting a second file, restoring a draft or pasting.
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    if (field instanceof HTMLDivElement && templates.current) {
      const sameText = textOf(field) === value;
      const chips = field.querySelectorAll<HTMLElement>("[data-mention]");
      if (
        !sameText ||
        chips.length !== tokens.length ||
        tokens.some((token, i) => chips[i]?.dataset.mention !== token.raw)
      ) {
        if (sameText) restore.current ??= selection(field)?.[0] ?? null;
        const nodes: (string | Node)[] = [];
        let offset = 0;
        for (const token of tokens) {
          if (token.index > offset) nodes.push(value.slice(offset, token.index));
          const selector =
            '[data-chip="' +
            (token.plugin ?? (token.command ? "command" : token.skill ? "skill" : "file")) +
            '"]';
          const chip = templates.current.querySelector(selector)!.cloneNode(true) as HTMLElement;
          chip.dataset.mention = token.raw;
          if (token.skill) chip.lastElementChild!.textContent = token.skill;
          else if (!token.plugin && !token.command) {
            chip.title = token.title;
            chip.lastElementChild!.textContent = token.title.split("/").at(-1)!;
          }
          nodes.push(chip);
          offset = token.index + token.raw.length;
        }
        if (offset < value.length) nodes.push(value.slice(offset));
        field.replaceChildren(...nodes);
      }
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
        // The caret of an empty box says nothing about a text that comes from elsewhere, such as a
        // link that names a skill. It goes to the end, where the person adds to it.
        restore.current ??=
          (previous instanceof HTMLTextAreaElement && !previous.value
            ? undefined
            : selection(previous)?.[0]) ?? promptLimit;
      input.current = field;
    },
    [input],
  );
  const shared = {
    ...props,
    ref: bind,
    onSelect: () => input.current && onCaret(caret(input.current)),
  };
  function edit(next: string, position: number | null) {
    // Preserve selected plugins without adding visible spaces. Work backwards
    // so changing one token's encoding leaves the earlier offsets valid.
    if (position !== null) {
      const delta = next.length - value.length;
      const oldEnd = position - delta;
      for (const token of tokens.toReversed()) {
        // Such a name ends at a space, so what is typed right after the chip gets one.
        if (token.skill || token.command) {
          const end = token.index + token.raw.length;
          if (next.startsWith(token.raw, token.index) && /^\S/.test(next.slice(end))) {
            next = next.slice(0, end) + " " + next.slice(end);
            if (position >= end) position++;
            restore.current = position;
          }
          continue;
        }
        if (!token.plugin) continue;
        const start = token.index >= oldEnd ? token.index + delta : token.index;
        const end = start + token.raw.length;
        if ((start !== position && end > position) || !next.startsWith(token.raw, start)) continue;
        const name = token.raw.startsWith("@[") ? token.raw.slice(2, -1) : token.raw.slice(1);
        const raw =
          isPluginStart(next, start) && isPluginEnd(next, end) ? "@" + name : "@[" + name + "]";
        if (raw === token.raw) continue;
        next = next.slice(0, start) + raw + next.slice(end);
        if (end <= position) position += raw.length - token.raw.length;
        restore.current = position;
      }
    }
    if (next.length > promptLimit || readOnly || disabled) {
      restore.current = position;
      onEdit(value, position);
      return;
    }
    onEdit(next, position);
  }

  function replace(start: number, end: number, text: string) {
    if (disabled || readOnly) return;
    const next = value.slice(0, start) + text + value.slice(end);
    if (next.length > promptLimit) return;
    restore.current = start + text.length;
    edit(next, restore.current);
  }

  function deleteMention(backward: boolean) {
    const range = input.current && selection(input.current);
    if (!range) return false;
    const [position, endPosition] = range;
    if (endPosition !== position) {
      replace(position, endPosition, "");
      return true;
    }
    for (const token of tokens) {
      const end = token.index + token.raw.length;
      const after = end + Number(value[end] === " ");
      // Deleting the last character on this line can move the native caret
      // above the chip. Keep it at the beginning of the same line instead.
      if (
        backward &&
        position === token.index &&
        (position === 1 || value[position - 2] === "\n")
      ) {
        replace(position - 1, position, "");
        return true;
      }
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
      // At the start of a line Chromium can skip an inline chip and lose
      // the first keystroke. Insert at the actual selection in that case.
      if (event.inputType === "insertText" && event.data && input.current) {
        const position = caret(input.current);
        if (
          position !== null &&
          value[position - 1] === "\n" &&
          tokens.some((token) => token.index === position)
        ) {
          event.preventDefault();
          replace(position, position, event.data);
        }
      }
      if (event.inputType === "deleteContentBackward" && deleteMention(true))
        event.preventDefault();
      if (event.inputType === "deleteContentForward" && deleteMention(false))
        event.preventDefault();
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
        rows={rows}
        maxLength={promptLimit}
        disabled={disabled}
        readOnly={readOnly}
        placeholder={placeholder}
        onKeyDown={onKeyDown}
        onChange={({ currentTarget }) => onEdit(currentTarget.value, caret(currentTarget))}
      />
    );

  return (
    <>
      <span hidden ref={templates}>
        <MentionChip />
        <MentionChip skill="" />
        <MentionChip command="plan" />
        {mentionablePlugins.map((id) => (
          <MentionChip key={id} plugin={id} />
        ))}
      </span>
      <div
        {...shared}
        role="textbox"
        aria-multiline="true"
        aria-disabled={disabled}
        aria-readonly={readOnly}
        aria-placeholder={ghost}
        data-ghost={ghost}
        contentEditable={!disabled && !readOnly}
        className={cn(
          className,
          ghost &&
            "after:pointer-events-none after:text-muted-foreground after:content-[attr(data-ghost)]",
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
            deleteMention(event.key === "Backspace")
          ) {
            event.preventDefault();
          }
        }}
        onInput={({ currentTarget, nativeEvent }) => {
          // Chromium inserts a placeholder <br> when deleting the last character
          // before a non-editable chip. Intentional newlines are text nodes.
          if (nativeEvent.inputType?.startsWith("delete")) {
            currentTarget.querySelectorAll("br").forEach((br) => br.remove());
          }
          edit(textOf(currentTarget), caret(currentTarget));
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
