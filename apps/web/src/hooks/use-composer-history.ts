import { useLayoutEffect, useRef, type KeyboardEvent } from "react";

type Snapshot = { text: string; caret: number };
type History = { undo: Snapshot[]; redo: Snapshot[]; current: Snapshot; typing: boolean };

// The browser's own undo stack belongs to a single element and knows only what was typed there.
// The first chip replaces the textarea and a suggestion fills it, so from then on keep one
// history across both editing surfaces.
export function useComposerHistory(value: string, scope: string) {
  const ref = useRef<History | null>(null);
  useLayoutEffect(() => {
    ref.current = null;
  }, [scope]);
  useLayoutEffect(() => {
    // Sending, clearing or loading a different draft ends the editing session.
    if (ref.current?.current.text !== value) ref.current = null;
  }, [value]);

  function record(next: string, before: number | null, after: number | null, start: boolean) {
    if (next === value) return;
    if (!ref.current && !start) return;
    const previous = { text: value, caret: before ?? value.length };
    const history = (ref.current ??= {
      undo: [],
      redo: [],
      current: previous,
      typing: false,
    });
    const position = after ?? next.length;
    const typing =
      next.length === value.length + 1 &&
      position === previous.caret + 1 &&
      next[position - 1] !== "\n";
    if (!(typing && history.typing && history.current.caret === previous.caret)) {
      history.undo.push(previous);
      if (history.undo.length > 100) history.undo.shift();
    }
    history.redo = [];
    history.typing = typing;
    history.current = { text: next, caret: position };
  }

  function navigate(event: KeyboardEvent) {
    const history = ref.current;
    if (!history || !(event.metaKey || event.ctrlKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key !== "z" && !(event.ctrlKey && key === "y")) return;
    event.preventDefault();
    event.stopPropagation();
    const redo = event.shiftKey || key === "y";
    const next = (redo ? history.redo : history.undo).pop();
    if (!next) return;
    (redo ? history.undo : history.redo).push(history.current);
    history.current = next;
    history.typing = false;
    return next;
  }

  return { record, navigate };
}
