import { useState, type ReactNode } from "react";
import { JIRA_KINDS, JIRA_PRIORITIES, JIRA_STATUSES, type JiraBoard } from "@af/core/api-contract";
import { Select, SelectTrigger, SelectContent, SelectItem } from "@/components/ui/select";
import { Avatar, Kind, Priority } from "./jira-icons";

type Option = { value: string; label: string; icon?: ReactNode };
export const kinds = JIRA_KINDS.map((kind) => ({
  value: kind,
  label: kind,
  icon: <Kind kind={kind} />,
}));
export const priorities = JIRA_PRIORITIES.map((priority) => ({
  value: priority,
  label: priority,
  icon: <Priority priority={priority} />,
}));
export const statuses = JIRA_STATUSES.map((status) => ({
  value: status,
  label: status,
  icon: <span aria-hidden className="j-status-dot" data-status={status} />,
}));
export function assignees(people: JiraBoard["people"], you?: string) {
  return [
    { value: you ? "" : "none", label: "Unassigned", icon: <Avatar /> },
    ...people.map((p) => ({
      value: p.id,
      label: p.name + (p.id === you ? " (you)" : p.sample ? " (sample)" : ""),
      icon: <Avatar person={p} you={p.id === you} />,
    })),
  ];
}

interface Props {
  label: string;
  options: Option[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  name?: string;
  disabled?: boolean;
  placeholder?: string;
  filter?: string;
  showIcon?: boolean;
}

export function JiraSelect({
  label,
  options,
  value,
  defaultValue,
  onChange,
  name,
  disabled,
  placeholder,
  filter,
  showIcon,
}: Props) {
  const [local, setLocal] = useState(defaultValue ?? "");
  const selected = value ?? local;
  const choices = filter
    ? [{ value: "", label: "All " + filter.toLowerCase() }, ...options]
    : options;
  const current = options.find((o) => o.value === selected);
  // Radix reserves an empty value for a cleared selection. The form uses "" for unassigned.
  const empty = "__clear__";
  const status = options === statuses;
  return (
    <>
      {name && <input type="hidden" name={name} value={selected} />}
      <Select
        disabled={disabled}
        value={selected || empty}
        onValueChange={(raw) => {
          const next = raw === empty ? "" : raw;
          setLocal(next);
          onChange?.(next);
        }}
      >
        <SelectTrigger
          aria-label={label}
          data-active={filter && selected ? true : undefined}
          data-status={status ? selected : undefined}
          className={status ? "j-select j-status" : "j-select"}
        >
          {showIcon && current?.icon}
          <span className="j-selected">{current?.label ?? placeholder}</span>
        </SelectTrigger>
        <SelectContent
          position="popper"
          align="start"
          side="bottom"
          collisionPadding={10}
          className="jira j-options"
        >
          {choices.map((o) => (
            <SelectItem key={o.value} textValue={o.label} value={o.value || empty}>
              <span aria-hidden="true" className="j-option-icon">
                {o.icon}
              </span>
              <span>{o.label}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </>
  );
}
