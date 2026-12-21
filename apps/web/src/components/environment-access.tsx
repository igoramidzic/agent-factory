import { dependencyOptions, type DependencyAccess } from "@/lib/environments";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export function EnvironmentAccess({
  value,
  onChange,
  disabled,
}: {
  value: DependencyAccess;
  onChange: (value: DependencyAccess) => void;
  disabled: boolean;
}) {
  return (
    <div className="grid min-w-0 grid-cols-1 gap-1.5">
      <span className="font-medium">Dependency access</span>
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(next) => onChange(next as DependencyAccess)}
      >
        <SelectTrigger className="w-full" aria-label="Dependency access">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          {dependencyOptions.map(({ value, title }) => (
            <SelectItem key={value} value={value}>
              {title}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">
        {dependencyOptions.find((option) => option.value === value)?.detail} Offline only disables
        shell commands on shared dev jobs.
      </p>
    </div>
  );
}
