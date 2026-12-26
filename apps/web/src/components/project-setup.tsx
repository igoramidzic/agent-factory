import { useMutation } from "@tanstack/react-query";
import type { CatalogResponse, Project, TaskDetailDto } from "@af/core/api-contract";
import { SettingsIcon, LoaderIcon, ShieldCheckIcon } from "lucide-react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { notice } from "@/lib/notice";
import { type Dispatch, type SetStateAction } from "react";
import { ProjectFields } from "@/components/project-fields";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useNow } from "@/hooks/use-now";
import { useTaskProject } from "@/hooks/use-projects";
import { useSaveProject } from "@/hooks/use-save-project";
import { useWorkspaceCatalog } from "@/hooks/use-workspace";
import { errorMessage, repoName } from "@/lib/format";
import {
  canSaveProject,
  INSTRUCTIONS_LIMIT,
  profileLabel,
  projectsAvailable,
  projectValues,
  type ProjectValues,
} from "@/lib/projects";

/** What was changed by hand. The rest follows the project and the latest suggestions. */
export type SetupEdits = Partial<ProjectValues>;

// Recommendations are untrusted text. Only exact, allowed profile names can
// preselect a toolchain. Notes are never evaluated as commands.
export function setupSuggestion(answer: string) {
  // Models often leave a blank line between the two fields, so skip blank lines.
  const lines = answer
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const last = lines.at(-1);
  const profile = (Object.keys(profileLabel) as Project["profile"][]).find(
    (k) => last === "Recommended profile: " + profileLabel[k],
  );
  if (!profile) return undefined;
  const note = lines.at(-2);
  return {
    profile,
    instructions: note?.startsWith("Setup notes: ") ? note.slice(13).trim().slice(0, 1200) : "",
  };
}

// Keep the request alive when a narrow panel is closed or a source is opened.
export function useSaveSetup() {
  const navigate = useNavigate();
  const save = useSaveProject();
  return useMutation({
    mutationFn: ({ values, project }: { values: ProjectValues; project: Project | undefined }) =>
      save(values, project),
    onError: (error) => notice.failure(error),
    onSuccess: (saved) => {
      toast.success(saved.name + " saved for new chats");
      void navigate("/", { state: { newChatProject: saved.id } });
    },
  });
}

/** The project's own instructions stay. The suggestion goes after them, once. */
function withSuggestion(own = "", suggested = "") {
  if (!own || !suggested || own.includes(suggested)) return own || suggested;
  const joined = own + "\n\n" + suggested;
  return joined.length > INSTRUCTIONS_LIMIT ? own : joined;
}

/** What the panel starts from: the project the chat belongs to, or what the chat inspected. */
function setupValues(
  task: TaskDetailDto,
  project: Project | undefined,
  catalog: CatalogResponse,
  suggestion: ReturnType<typeof setupSuggestion>,
): ProjectValues {
  const inspected = task.chat?.repositories ?? [];
  const saved = projectValues(project, catalog);
  return {
    ...saved,
    name: saved.name || repoName(inspected[0]?.repo ?? "").slice(0, 80),
    choices: project
      ? saved.choices
      : inspected.map(({ slug, tla, repo }) => ({ slug, ref: { tla, repo } })),
    profile: suggestion?.profile ?? saved.profile,
    instructions: withSuggestion(saved.instructions, suggestion?.instructions),
  };
}

function Publishing({ since }: { since: number }) {
  const seconds = Math.max(0, Math.floor((useNow() - since) / 1000));
  const time = [Math.floor(seconds / 60), seconds % 60]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="status" tabIndex={0} className="inline-flex items-center gap-2 text-sm">
          <LoaderIcon className="size-3.5 animate-spin" /> Publishing
          <span aria-hidden="true" className="text-muted-foreground tabular-nums">
            {time}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent sideOffset={8}>
        Saving your private project for new chats. This can take a moment.
      </TooltipContent>
    </Tooltip>
  );
}

type SetupProps = {
  task: TaskDetailDto;
  edits: SetupEdits;
  setEdits: Dispatch<SetStateAction<SetupEdits>>;
  save: ReturnType<typeof useSaveSetup>;
};

export function ProjectSetupActions({
  save,
  open,
  onEdit,
}: Pick<SetupProps, "save"> & { open: boolean; onEdit: () => void }) {
  return (
    <div className="mb-2 flex flex-wrap justify-center gap-2 text-xs">
      {save.isPending ? (
        <div className="inline-flex min-h-8 items-center border border-input bg-background px-3">
          <Publishing since={save.submittedAt} />
        </div>
      ) : (
        <Button
          size="sm"
          type="button"
          variant="outline"
          aria-expanded={open}
          className="font-normal text-muted-foreground"
          onClick={onEdit}
        >
          <SettingsIcon /> Edit project
        </Button>
      )}
    </div>
  );
}

export function ProjectSetupPanel({
  task,
  answer,
  edits,
  setEdits,
  save,
}: SetupProps & { answer: string }) {
  const catalog = useWorkspaceCatalog(true);
  const { project, loading } = useTaskProject(task);
  const inspecting = task.status === "queued" || task.status === "running";
  // Wait for the project as well: without it, saving would make another one.
  const values =
    catalog.data && !loading
      ? { ...setupValues(task, project, catalog.data, setupSuggestion(answer)), ...edits }
      : undefined;
  const originals = task.chat?.repositories ?? [];
  const changed = values?.choices.some(
    ({ ref }) => !originals.some((r) => r.tla === ref?.tla && r.repo === ref.repo),
  );
  const ready =
    !inspecting && !!values && canSaveProject(values) && projectsAvailable(catalog.data);
  const disabled = save.isPending || save.isSuccess;
  return (
    <section
      aria-label="Project settings"
      className="flex h-full min-w-0 flex-col bg-background text-sm"
    >
      <div className="panel-scroll grid min-h-0 flex-1 content-start grid-cols-1 gap-5 overflow-y-auto px-5 py-5">
        {values && catalog.data ? (
          <ProjectFields
            values={values}
            onChange={(change) => setEdits((before) => ({ ...before, ...change }))}
            catalog={catalog.data}
            disabled={disabled}
          >
            {changed && (
              <p role="status" className="text-xs text-muted-foreground">
                This chat did not inspect every repository here. Check the instructions before
                saving.
              </p>
            )}
          </ProjectFields>
        ) : catalog.error ? (
          <Button onClick={() => void catalog.refetch()}>Retry loading the project</Button>
        ) : (
          <p role="status">Loading the project…</p>
        )}
        {answer && (edits.profile !== undefined || edits.instructions !== undefined) && (
          <Button
            variant="outline"
            disabled={disabled}
            onClick={() =>
              setEdits((before) => {
                const kept = { ...before };
                delete kept.profile;
                delete kept.instructions;
                return kept;
              })
            }
          >
            Use latest suggestions
          </Button>
        )}
        <div className="flex items-start gap-2 border p-3 text-xs text-muted-foreground">
          <ShieldCheckIcon className="size-4 shrink-0" />
          When commands are enabled, setup and commands can download packages. Only use repositories
          you trust.
        </div>
      </div>
      <footer className="grid shrink-0 gap-2 border-t border-input p-4">
        {save.error && (
          <p role="alert" className="text-xs text-destructive">
            {errorMessage(save.error)}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span role="status" className="text-xs text-muted-foreground">
            {save.isPending
              ? "Private"
              : inspecting
                ? "Inspecting repositories…"
                : "Private · Unsaved"}
          </span>
          {save.isPending ? (
            <Publishing since={save.submittedAt} />
          ) : (
            <SaveButton
              busy={inspecting}
              disabled={disabled || !ready}
              onClick={() => values && save.mutate({ values, project })}
            />
          )}
        </div>
      </footer>
    </section>
  );
}

// A disabled button gets no pointer events, so the reason sits on a wrapper.
function SaveButton({
  busy,
  disabled,
  onClick,
}: {
  busy: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  const button = (
    <Button disabled={disabled} type="button" onClick={onClick}>
      Save project
    </Button>
  );
  if (!busy) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className="inline-flex">
          {button}
        </span>
      </TooltipTrigger>
      <TooltipContent sideOffset={8}>Wait for the current turn to finish.</TooltipContent>
    </Tooltip>
  );
}
