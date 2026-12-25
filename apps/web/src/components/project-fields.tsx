import type { CatalogResponse, Project } from "@af/core/api-contract";
import type { ReactNode } from "react";
import { DefaultRepository, ProjectRepositories } from "@/components/project-repositories";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { INSTRUCTIONS_LIMIT, profileLabel, type ProjectValues } from "@/lib/projects";

/**
 * What a project holds, to fill in. Whatever comes and goes with its repositories is last, so
 * choosing them moves nothing else. `children` come right after them.
 */
export function ProjectFields({
  values,
  onChange,
  catalog,
  disabled,
  autoFocus = false,
  children,
}: {
  values: ProjectValues;
  onChange: (change: Partial<ProjectValues>) => void;
  catalog: CatalogResponse;
  disabled: boolean;
  autoFocus?: boolean;
  children?: ReactNode;
}) {
  return (
    <>
      <label className="grid min-w-0 gap-1.5">
        Name
        <Input
          required
          autoFocus={autoFocus}
          maxLength={80}
          placeholder="Website redesign"
          value={values.name}
          disabled={disabled}
          onChange={(event) => onChange({ name: event.target.value })}
        />
      </label>
      <div className="grid min-w-0 grid-cols-1 gap-1.5">
        <label className="grid min-w-0 gap-1.5">
          Instructions
          <Textarea
            className="max-h-48 min-h-20"
            maxLength={INSTRUCTIONS_LIMIT}
            placeholder="How to build and test, conventions to follow, what to avoid"
            aria-describedby="project-instructions-hint"
            value={values.instructions}
            disabled={disabled}
            onChange={(event) => onChange({ instructions: event.target.value })}
          />
        </label>
        <p id="project-instructions-hint" className="text-xs text-muted-foreground">
          Every chat follows these from its next message. Keep credentials out.
        </p>
      </div>
      <ProjectRepositories
        catalog={catalog}
        choices={values.choices}
        change={(choices) => onChange({ choices })}
        target={values.target}
        setTarget={(target) => onChange({ target })}
        disabled={disabled}
      />
      {children}
      {values.choices.length > 0 && (
        <div className="@container">
          <div className="grid min-w-0 grid-cols-1 gap-x-3 gap-y-4 @sm:grid-cols-2">
            <DefaultRepository
              choices={values.choices}
              target={values.target}
              setTarget={(target) => onChange({ target })}
              disabled={disabled}
            />
            <div className="grid min-w-0 grid-cols-1 content-start gap-1.5 only:col-span-full">
              <span>Project type</span>
              <Select
                value={values.profile}
                onValueChange={(profile) => onChange({ profile: profile as Project["profile"] })}
                disabled={disabled}
              >
                <SelectTrigger aria-label="Project type" className="w-full min-w-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {Object.entries(profileLabel).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">The tools new chats start with</p>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
