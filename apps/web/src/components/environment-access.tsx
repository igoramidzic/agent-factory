import type { WorkspaceEnvironment } from "@af/core/api-contract";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type DependencyAccess = NonNullable<WorkspaceEnvironment["dependencyAccess"]>;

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
          <SelectItem value="offline">Offline only</SelectItem>
          <SelectItem value="approved">Approved pnpm mirror</SelectItem>
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">
        {value === "offline"
          ? "Dependencies must be available in the image or checkout."
          : "The runner can fetch a preapproved bundle for the lockfile if a mirror is configured."}{" "}
        Commands always run offline.
      </p>
    </div>
  );
}
