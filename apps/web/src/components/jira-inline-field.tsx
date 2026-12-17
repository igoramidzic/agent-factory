import type { JiraIssue } from "@af/core/api-contract";
import { Check, X } from "lucide-react";
import { useLayoutEffect, useRef } from "react";

const names = { summary: "Summary", description: "Description", label: "Label" };
export interface JiraDraft {
  field: keyof typeof names;
  revision: number;
  original: string;
  value: string;
}

interface Props {
  field: JiraDraft["field"];
  issue: JiraIssue;
  draft?: JiraDraft;
  disabled: boolean;
  onDraft: (draft?: JiraDraft) => void;
  onSave: (draft: JiraDraft) => void;
}

export function JiraInlineField({ field, issue, draft, disabled, onDraft, onSave }: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const editing = draft?.field === field;
  const wasEditing = useRef(false);
  const activeField = draft?.field;
  useLayoutEffect(() => {
    if (wasEditing.current && !activeField) trigger.current?.focus();
    wasEditing.current = editing;
  }, [editing, activeField]);

  const summary = field === "summary";
  const description = field === "description";
  if (!editing) {
    const value = issue[field];
    const button = (
      <button
        type="button"
        className="j-inline-value"
        ref={trigger}
        title={`Edit ${field}`}
        disabled={disabled}
        onClick={() => onDraft({ field, revision: issue.revision, original: value, value })}
      >
        {field === "label" && value ? (
          <span data-label={value} className="j-label">
            {value}
          </span>
        ) : (
          value || <span>{description ? "Add a description…" : "Add label"}</span>
        )}
      </button>
    );
    return summary ? <h1>{button}</h1> : button;
  }

  const control = {
    "aria-label": names[field],
    value: draft.value,
    autoFocus: true,
    readOnly: disabled,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const value = event.target.value;
      onDraft({ ...draft, value: summary ? value.replace(/\r?\n/g, " ") : value });
    },
  };
  const invalid = summary && !draft.value.trim();
  return (
    <form
      className="j-inline-editor"
      data-field={field}
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled || invalid) return;
        if (draft.value.trim() === draft.original) onDraft();
        else onSave(draft);
      }}
    >
      {description || summary ? (
        <textarea
          {...control}
          rows={summary ? 1 : 5}
          maxLength={summary ? 240 : 12000}
          required={summary}
          placeholder={summary ? "What needs to be done?" : "Add a description…"}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (summary || event.metaKey || event.ctrlKey) &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
        />
      ) : (
        <input {...control} maxLength={32} />
      )}
      <div className="j-buttons">
        <button
          type="submit"
          className="j-primary"
          aria-label={description ? "Save" : `Save ${field}`}
          disabled={disabled || invalid}
        >
          {description ? "Save" : <Check size={16} />}
        </button>
        <button
          type="button"
          aria-label={description ? "Cancel" : `Cancel editing ${field}`}
          disabled={disabled}
          onClick={() => onDraft()}
        >
          {description ? "Cancel" : <X size={16} />}
        </button>
      </div>
    </form>
  );
}
