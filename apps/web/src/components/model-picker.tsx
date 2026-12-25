import { CheckIcon, ChevronDownIcon, ChevronRightIcon, CpuIcon, RotateCcwIcon } from "lucide-react";
import { cn } from "cn";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import {
  defaultChoice,
  EFFORT_LABELS,
  EFFORTS,
  ladder,
  modelNames,
  type ModelChoice,
  type TaskModels,
} from "@/lib/models";

// The chat box is already muted in dark themes, so hover tints it with the text colour instead.
const trigger =
  "ml-1 h-8 min-w-0 max-w-full shrink gap-1 border-transparent bg-transparent px-2 text-xs font-normal text-muted-foreground hover:bg-foreground/10 hover:text-foreground aria-expanded:bg-foreground/10 dark:bg-transparent dark:hover:bg-foreground/10 dark:aria-expanded:bg-foreground/10";

export function useModelCommand() {
  const [open, onOpenChange] = useState(false);
  return {
    control: { open, onOpenChange },
    command: {
      name: "/model" as const,
      label: "Model settings",
      keywords: ["thinking", "effort", "settings"],
      icon: CpuIcon,
      run: () => onOpenChange(true),
    },
  };
}

/**
 * One model is shown as text. Two are a plain choice. Three or more get a
 * slider through the recommended set, or through the thinking levels of one
 * chosen model.
 */
export function ModelPicker({
  label = "Task model",
  models,
  value,
  onChange,
  disabled,
  inChat = false,
  chevron = false,
  control,
}: {
  label?: string;
  models: TaskModels;
  value: ModelChoice;
  onChange: (choice: ModelChoice) => void;
  disabled?: boolean;
  /** Always offer the slider in chat, even with a small catalog. */
  inChat?: boolean;
  /** Show that it opens, where it stands among other pickers. */
  chevron?: boolean;
  control?: { open: boolean; onOpenChange: (open: boolean) => void };
}) {
  const [open, onOpenChange] = useState(false);
  const popup = control ?? { open, onOpenChange };
  if (inChat) {
    const single = models.available.length === 1 && models.available[0] === value.model;
    return (
      <ModelSlider
        {...popup}
        label={label}
        models={models}
        value={single ? { ...value, pinned: true } : value}
        onChange={onChange}
        disabled={disabled}
        single={single}
        chevron={chevron}
      />
    );
  }
  const names = modelNames(models.available);
  const name = (id: string) => names.get(id) ?? id;

  if (models.available.length < 2) {
    return (
      <span
        aria-label={label}
        title={value.model}
        className="min-w-0 truncate px-1.5 text-xs text-muted-foreground"
      >
        {name(value.model)}
      </span>
    );
  }

  if (models.available.length === 2) {
    return (
      <Select
        {...popup}
        value={value.model}
        onValueChange={(model) => onChange({ ...value, model, pinned: true })}
        disabled={disabled}
      >
        <SelectTrigger aria-label={label} title={value.model} className={trigger}>
          <span className="truncate">{name(value.model)}</span>
        </SelectTrigger>
        <SelectContent position="popper" align="end" collisionPadding={10}>
          {models.available.map((id) => (
            <SelectItem key={id} value={id} title={id}>
              <span className="wrap-anywhere">{name(id)}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  return (
    <ModelSlider
      {...popup}
      label={label}
      models={models}
      value={value}
      onChange={onChange}
      disabled={disabled}
    />
  );
}

function ModelSlider({
  open,
  onOpenChange,
  label,
  models,
  value,
  onChange,
  disabled,
  single = false,
  chevron = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  label: string;
  models: TaskModels;
  value: ModelChoice;
  onChange: (choice: ModelChoice) => void;
  disabled?: boolean | undefined;
  single?: boolean;
  chevron?: boolean;
}) {
  const [listing, setListing] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const names = modelNames(models.available);
  const name = (id: string) => names.get(id) ?? id;
  const stops = ladder(models);
  const fallback = defaultChoice(models);
  const effort = EFFORT_LABELS[value.effort];
  const position = value.pinned
    ? EFFORTS.indexOf(value.effort)
    : Math.max(
        0,
        stops.findIndex((stop) => stop.model === value.model && stop.effort === value.effort),
      );
  const atDefault =
    !value.pinned && value.model === fallback.model && value.effort === fallback.effort;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setListing(false);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          aria-label={label}
          aria-description={`${name(value.model)}, ${effort} thinking`}
          title={value.model}
          disabled={disabled}
          className={trigger}
        >
          <span className="truncate text-foreground">{name(value.model)}</span>
          <span className="shrink-0">{effort}</span>
          {chevron && <ChevronDownIcon className="size-3.5" />}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="bottom"
        collisionPadding={10}
        ref={content}
        onOpenAutoFocus={(event) => {
          // Start on the slider, so the arrow keys move it straight away.
          const slider = content.current?.querySelector<HTMLElement>("[role=slider]");
          if (slider) {
            event.preventDefault();
            slider.focus();
          }
        }}
        className="max-h-(--radix-popover-content-available-height) w-72 max-w-[calc(100vw-1.25rem)] gap-2 overflow-y-auto p-2.5 shadow-lg"
      >
        {listing && (
          <div
            role="listbox"
            aria-label="Select model"
            className="flex max-h-56 flex-col overflow-y-auto"
          >
            <p className="px-2 py-1.5 text-sm text-muted-foreground">Select model</p>
            <ListOption
              selected={!value.pinned}
              onSelect={() => {
                onChange(fallback);
                setListing(false);
              }}
              label="Default"
              hint="Recommended set of models"
            />
            {models.available.map((id) => (
              <ListOption
                key={id}
                title={id}
                selected={value.pinned && value.model === id}
                onSelect={() => {
                  onChange({ ...value, model: id, pinned: true });
                  setListing(false);
                }}
                label={name(id)}
              />
            ))}
          </div>
        )}
        {!listing && (
          <>
            {single ? (
              <div className="flex justify-between border-t px-2 pt-2 text-sm first:border-0 first:pt-0">
                Thinking <span className="text-muted-foreground">{effort}</span>
              </div>
            ) : (
              <div className="relative flex min-h-11 items-center">
                <button
                  type="button"
                  aria-label="Choose a model"
                  onClick={() => setListing(true)}
                  className={cn(
                    "flex min-w-0 flex-1 flex-col items-center px-2 py-1 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-info/40",
                    // Leave room for the reset button while keeping the text centred.
                    !value.pinned && "mx-8",
                  )}
                >
                  {value.pinned ? (
                    <span className="flex max-w-full items-center gap-1 text-sm">
                      <span className="truncate font-medium">{name(value.model)}</span>
                      <span className="shrink-0 text-muted-foreground">{effort}</span>
                      <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    </span>
                  ) : (
                    <>
                      <span className="text-base font-semibold text-info">{effort}</span>
                      <span className="flex max-w-full items-center gap-0.5 text-xs text-muted-foreground">
                        <span className="truncate">{name(value.model)}</span>
                        <ChevronRightIcon className="size-3.5 shrink-0" />
                      </span>
                    </>
                  )}
                </button>
                {!value.pinned && !atDefault && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Reset to default"
                    title="Reset to default"
                    className="absolute right-0 text-muted-foreground"
                    onClick={() => {
                      onChange(fallback);
                      // The button goes away at the default, so keep focus in the popover.
                      content.current?.querySelector<HTMLElement>("[role=slider]")?.focus();
                    }}
                  >
                    <RotateCcwIcon />
                  </Button>
                )}
              </div>
            )}
            <div className="pb-0.5">
              <Slider
                label={value.pinned ? "Thinking" : "Model and thinking"}
                max={value.pinned ? EFFORTS.length - 1 : stops.length - 1}
                value={position}
                valueText={`${name(value.model)}, ${effort}`}
                onChange={(index) => {
                  if (value.pinned) {
                    onChange({ ...value, effort: EFFORTS[index] ?? value.effort });
                  } else {
                    const stop = stops[index];
                    if (stop) onChange({ ...stop, pinned: false });
                  }
                }}
              />
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

function ListOption({
  label,
  hint,
  title,
  selected,
  onSelect,
}: {
  label: string;
  hint?: string;
  title?: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      title={title}
      onClick={onSelect}
      className="flex items-center gap-2 px-2 py-1 text-left text-sm outline-none hover:bg-muted focus-visible:bg-muted"
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="wrap-anywhere">{label}</span>
        {hint && <span className="text-muted-foreground">{hint}</span>}
      </span>
      {selected && <CheckIcon className="size-3.5 shrink-0" />}
    </button>
  );
}
