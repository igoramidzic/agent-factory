import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { defaultDependencyAccess } from "@af/core/api-contract";
import type { TaskDetailDto, WorkspaceEnvironment } from "@af/core/api-contract";
import { SettingsIcon, LoaderIcon, ShieldCheckIcon } from "lucide-react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { useState, type Dispatch, type SetStateAction } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { EnvironmentAccess } from "@/components/environment-access";
import { EnvironmentReview } from "@/components/environment-review";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useNow } from "@/hooks/use-now";
import { EnvironmentRepositories } from "@/components/environment-repositories";
import { resolveRepositories } from "@/components/chat-repositories";
import { environmentsKey } from "@/hooks/use-environments";
import {
  type DependencyAccess,
  choiceName,
  profileLabel,
  environmentChoices,
  targetFirst,
} from "@/lib/environments";
import { readDraft, saveDraft, draftKey, type SelectedRepo } from "@/lib/drafts";
import { API_BASE_URL, useSession } from "@/lib/session";
import { errorMessage, repoName } from "@/lib/format";

type Profile = WorkspaceEnvironment["profile"];
export type SetupEdits = {
  name?: string;
  profile?: Profile;
  dependencyAccess?: DependencyAccess;
  instructions?: string;
  choices?: SelectedRepo[];
  target?: number;
};

// Recommendations are untrusted text. Only exact, allowed profile names can
// preselect a toolchain. Notes are never evaluated by the worker.
export function setupSuggestion(answer: string) {
  // Models often leave a blank line between the two fields, so skip blank lines.
  const lines = answer
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const last = lines.at(-1);
  const profile = (Object.keys(profileLabel) as Profile[]).find(
    (k) => last === "Recommended profile: " + profileLabel[k],
  );
  const note = lines.at(-2);
  return {
    profile: profile ?? "auto",
    instructions:
      profile && note?.startsWith("Setup notes: ") ? note.slice(13).trim().slice(0, 1200) : "",
  };
}

// Keep the request alive when a narrow panel is closed or a source is opened.
export function useSetupPublication(projectId: TaskDetailDto["projectId"]) {
  const { client, user } = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      name,
      profile,
      instructions,
      choices,
      target,
      dependencyAccess,
    }: Required<SetupEdits>) => {
      const { current, refs } = await resolveRepositories(client, targetFirst(choices, target));
      if (!current.workspaceEnvironments)
        throw Error("Environments are unavailable. Refresh and try again.");
      const saved = await client.saveEnvironment({
        name: name.trim(),
        profile,
        dependencyAccess,
        repositories: refs,
        ...(instructions.trim() && { instructions: instructions.trim() }),
      });
      return { current, saved };
    },
    onError: (error) => toast.error(errorMessage(error)),
    onSuccess: ({ current, saved }) => {
      toast.success(saved.name + " saved for future chats");
      queryClient.setQueryData(["catalog"], current);
      const queryKey = environmentsKey(user.id);
      queryClient.setQueryData<WorkspaceEnvironment[]>(queryKey, (prev = []) => [
        saved,
        ...prev.filter((item) => item.id !== saved.id),
      ]);
      void queryClient.invalidateQueries({ queryKey });
      const key = draftKey(API_BASE_URL, user.id);
      const [primary, ...contextRepos] = environmentChoices(saved, current);
      saveDraft(key, {
        ...readDraft(key),
        repo: primary!,
        contextRepos,
        environment: { id: saved.id, version: saved.version },
      });
      void navigate("/" + (projectId ? "?project=" + encodeURIComponent(projectId) : ""));
    },
  });
}

function setupRepositories(task: TaskDetailDto, edits: SetupEdits) {
  const originals = task.chat?.repositories ?? [];
  const choices =
    edits.choices ?? originals.map(({ slug, tla, repo }) => ({ slug, ref: { tla, repo } }));
  const target = edits.target ?? 0;
  const repositories = choices.map((choice, i) => {
    const original = originals.find(
      (r) => r.slug === choice.slug && r.tla === choice.ref?.tla && r.repo === choice.ref?.repo,
    );
    return {
      slug: choiceName(choice),
      primary: i === target,
      inspected: !!original,
      ...(original?.sha && { sha: original.sha }),
    };
  });
  return { originals, choices, target, repositories };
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
        Saving your private environment for future chats. This can take a moment.
      </TooltipContent>
    </Tooltip>
  );
}

type SetupProps = {
  task: TaskDetailDto;
  edits: SetupEdits;
  setEdits: Dispatch<SetStateAction<SetupEdits>>;
  save: ReturnType<typeof useSetupPublication>;
};

export function EnvironmentSetupActions({
  task,
  edits,
  setEdits,
  save,
  open,
  onEdit,
}: SetupProps & { open: boolean; onEdit: () => void }) {
  const { repositories, choices } = setupRepositories(task, edits);
  const access = edits.dependencyAccess ?? defaultDependencyAccess;
  const [step, setStep] = useState<0 | 1>();
  // Changes from the card and the editor share the same unsaved value. Skip
  // discards a tentative radio choice without undoing a later editor change.
  const [proposal, propose] = useState<{ before: DependencyAccess; value: DependencyAccess }>();
  const discard = () => {
    if (proposal && access === proposal.value)
      setEdits((prev) => ({ ...prev, dependencyAccess: proposal.before }));
    propose(undefined);
  };
  const [reviewedAccess, confirmAccess] = useState<DependencyAccess>();
  const [reviewedRepos, confirmRepos] = useState<string>();
  // A different target, newly resolved SHA or a replacement with the same name needs review.
  const scope = JSON.stringify([repositories, choices.map((c) => c.slug)]);
  const attention = Number(reviewedAccess !== access) + Number(reviewedRepos !== scope);
  const close = () => {
    setStep(undefined);
    discard();
  };
  const acceptAccess = () => {
    confirmAccess(access);
    propose(undefined);
    setStep(1);
  };
  if (!save.isPending && step !== undefined)
    return (
      <div className="mb-2 min-w-0">
        <EnvironmentReview
          step={step}
          access={access}
          repositories={repositories}
          onAccessChange={(value) => {
            propose({ before: proposal?.value === access ? proposal.before : access, value });
            setEdits((prev) => ({ ...prev, dependencyAccess: value }));
          }}
          onStepChange={(next) => (next === 1 ? acceptAccess() : setStep(0))}
          onClose={close}
          onComplete={(skip) => {
            if (step === 0) {
              if (!skip) acceptAccess();
              else {
                discard();
                setStep(1);
              }
            } else {
              if (!skip && choices.length) confirmRepos(scope);
              if (skip) close();
              else {
                setStep(undefined);
                propose(undefined);
                if (!open) onEdit();
              }
            }
          }}
        />
      </div>
    );
  return (
    <div className="mb-2 flex flex-wrap justify-center gap-2 text-xs">
      {save.isPending ? (
        <div className="inline-flex min-h-8 items-center border border-input bg-background px-3">
          <Publishing since={save.submittedAt} />
        </div>
      ) : (
        <>
          <Button
            size="sm"
            type="button"
            variant="outline"
            aria-expanded={open}
            className="font-normal text-muted-foreground"
            onClick={onEdit}
          >
            <SettingsIcon /> Edit environment
          </Button>
          {attention > 0 && (
            <Button
              size="sm"
              type="button"
              variant="outline"
              className="font-normal"
              onClick={() => setStep(reviewedAccess === access ? 1 : 0)}
            >
              Needs attention{" "}
              <span className="font-medium text-primary tabular-nums">{attention}</span>
            </Button>
          )}
        </>
      )}
    </div>
  );
}

export function EnvironmentSetupPanel({
  task,
  answer,
  edits,
  setEdits,
  save,
}: SetupProps & { answer: string }) {
  const { client } = useSession();
  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: () => client.catalog(),
    staleTime: 60000,
  });
  const { originals, choices, target, repositories } = setupRepositories(task, edits);
  const dependencyAccess = edits.dependencyAccess ?? defaultDependencyAccess;
  const suggestion = setupSuggestion(answer);
  const profile = edits.profile ?? suggestion.profile;
  const instructions = edits.instructions ?? suggestion.instructions;
  const name = edits.name ?? repoName(originals[0]?.repo ?? "").slice(0, 80);
  const inspecting = task.status === "queued" || task.status === "running";
  const ready =
    !inspecting &&
    !!choices[target] &&
    !!name.trim() &&
    !!catalog.data?.workspaceEnvironments &&
    choices.every((c) => !!c.slug);
  const disabled = save.isPending || save.isSuccess;
  const update = (value: SetupEdits) => setEdits((before) => ({ ...before, ...value }));
  const changed = choices.length !== originals.length || repositories.some((r) => !r.inspected);
  return (
    <section
      aria-label="Environment settings"
      className="flex h-full min-w-0 flex-col bg-background text-sm"
    >
      <div className="grid min-h-0 flex-1 content-start grid-cols-1 gap-5 overflow-y-auto p-5">
        <label className="grid gap-2 font-medium">
          Environment name
          <Input
            className="font-normal"
            value={name}
            maxLength={80}
            disabled={disabled}
            onChange={(e) => update({ name: e.target.value })}
          />
        </label>
        {catalog.data ? (
          <EnvironmentRepositories
            catalog={catalog.data}
            choices={choices}
            change={(choices) => update({ choices })}
            target={target}
            setTarget={(target) => update({ target })}
            disabled={disabled}
          />
        ) : catalog.error ? (
          <Button onClick={() => void catalog.refetch()}>Retry loading repositories</Button>
        ) : (
          <p role="status">Loading repositories…</p>
        )}
        {changed && (
          <p role="status" className="text-xs text-muted-foreground">
            This chat inspected the original selection. Check the notes for added repositories
            before saving.
          </p>
        )}
        <div className="grid min-w-0 grid-cols-1 gap-2">
          <span className="font-medium">Project type</span>
          <Select
            disabled={disabled}
            value={profile}
            onValueChange={(value) => update({ profile: value as Profile })}
          >
            <SelectTrigger className="w-full" aria-label="Project type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {Object.entries(profileLabel).map(([key, value]) => (
                <SelectItem key={key} value={key}>
                  {value}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            Automatic checks each repository separately. Catalog image overrides take priority.
          </p>
        </div>
        <EnvironmentAccess
          value={dependencyAccess}
          disabled={disabled}
          onChange={(dependencyAccess) => update({ dependencyAccess })}
        />
        <label className="grid gap-2 font-medium">
          Setup notes
          <textarea
            className="min-h-28 w-full border border-input bg-transparent px-3 py-2 text-sm font-normal"
            maxLength={2000}
            value={instructions}
            disabled={disabled}
            onChange={(e) => update({ instructions: e.target.value })}
            placeholder="Guidance for new chats, such as build and test commands"
          />
          <span className="text-xs font-normal text-muted-foreground">
            Review any suggestions. Notes guide the agent and never run as an install script. Keep
            credentials out.
          </span>
        </label>
        {answer && (edits.profile !== undefined || edits.instructions !== undefined) && (
          <Button
            variant="outline"
            disabled={disabled}
            onClick={() =>
              setEdits(({ name, choices, target, dependencyAccess }) => ({
                ...(dependencyAccess && { dependencyAccess }),
                ...(name !== undefined && { name }),
                ...(choices && { choices }),
                ...(target !== undefined && { target }),
              }))
            }
          >
            Use latest suggestions
          </Button>
        )}
        <div className="flex items-start gap-2 border p-3 text-xs text-muted-foreground">
          <ShieldCheckIcon className="size-4 shrink-0" />
          Clean workspaces can be reused for up to 48 hours on enabled runners.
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
              onClick={() =>
                save.mutate({ name, choices, target, profile, instructions, dependencyAccess })
              }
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
      Save for future chats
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
