import type { CatalogResponse } from "@af/core/api-contract";
import { CpuIcon } from "lucide-react";
import { Select, SelectTrigger, SelectContent, SelectItem } from "@/components/ui/select";

export function ModelPicker({
  models,
  value,
  onChange,
  disabled,
}: {
  models: NonNullable<CatalogResponse["taskModels"]>;
  value: string;
  onChange: (model: string) => void;
  disabled?: boolean;
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger
        size="sm"
        aria-label="Task model"
        title={value}
        className="min-w-0 max-w-[calc(100%-3rem)] sm:max-w-[40%] shrink-0 border-transparent px-1.5 text-muted-foreground hover:text-foreground"
      >
        <CpuIcon className="size-3.5" />
        <span className="truncate">{value}</span>
      </SelectTrigger>
      <SelectContent
        position="popper"
        align="start"
        collisionPadding={10}
        className="max-w-[calc(100vw-1.25rem)]"
      >
        <p className="px-2 py-1.5 text-xs text-muted-foreground">Author and reviewer</p>
        {models.available.map((id) => (
          <SelectItem key={id} value={id}>
            <span className="wrap-anywhere">{id}</span>
            {id === models.default && (
              <span className="shrink-0 text-xs text-muted-foreground">Default</span>
            )}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
