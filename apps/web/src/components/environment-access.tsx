import type { WorkspaceEnvironment } from "@af/core/api-contract";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type DependencyAccess = NonNullable<WorkspaceEnvironment["dependencyAccess"]>;

const dependencyOptions = [
  {
    value: "public",
    title: "Public packages",
    detail:
      "The runner can download dependencies before tests if allowed. Public registries can see package names and versions.",
  },
  {
    value: "offline",
    title: "Offline only",
    detail: "Use dependencies from the image or checkout.",
  },
  {
    value: "approved",
    title: "Approved pnpm mirror",
    detail: "Let the runner fetch an approved bundle for this lockfile if a mirror is configured.",
  },
] as const;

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
