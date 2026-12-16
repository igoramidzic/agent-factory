import type { SuggestionDiagnosis } from "@af/core/api-contract";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useDiagnoseSuggestion } from "@/hooks/use-suggestions";
import { errorMessage } from "@/lib/format";

const reasons: Record<SuggestionDiagnosis["reason"], string> = {
  read_only_mode: "GitLab is in read-only mode. Suggestions require AF_SCM_GITLAB_MODE=read-write.",
  unconfigured:
    "This server has no GitLab connection configured for suggestions. Check GitLab sign-in or the factory token.",
  no_connection:
    "No usable GitLab connection. Sign in with GitLab again if you use a personal token.",
  wrong_instance:
    "This link points to a different GitLab instance. Check the server’s AF_SCM_GITLAB_URL, including any path prefix.",
  invalid_target: "Paste a GitLab merge request or comment link, or enter group/project!123.",
  missing_login:
    "Your account has no GitLab username mapping. With a shared token, only MRs opened by your factory tasks can match. Check scm.gitlab for your sign-in email.",
  not_listed:
    "No match among the 200 most recently updated open MRs per author. Check the project, author mapping and token access. Forks and archived projects are excluded.",
  outside_catalog:
    "This project is outside your accessible GitLab catalog. Check the project slug, SCM provider and your access.",
  active_task:
    "You already have an active task on this MR. Check Mine, including tasks waiting for input.",
  read_only_repo: "This repository is read-only in your catalog.",
  not_writable:
    "The project is unavailable, archived, missing a default branch or not writable with this connection.",
  stale:
    "GitLab’s MR details no longer match the list or the MR is inaccessible. Retry after GitLab updates.",
  gitlab_error:
    "GitLab lookup failed. Check the connection and token permissions. For HTTP 429, wait before retrying.",
  zero_count:
    "GitLab listed zero user comments, so normal scans skip discussions. The counts below come from a direct check.",
  missing_note:
    "This comment was absent from the discussion items returned by GitLab. Check the link and comment visibility.",
  no_comments: "GitLab returned no discussion items for this MR.",
  system: "Only GitLab activity was found for this selection. System notes are ignored.",
  resolved: "The discussion is resolved.",
  superseded: "A later comment in this discussion determines whether it needs a reply.",
  dismissed: "The comment is covered by a previous dismissal.",
  seen: "A completed task already read this comment.",
  author: "The latest comment is from the MR author or your mapped GitLab account.",
  factory: "The latest comment carries the factory’s own reply marker.",
  incomplete: "GitLab returned a comment without an author or text.",
  later_batch:
    "This comment is beyond the first 30 pending discussions. It can appear after the earlier feedback is handled.",
  eligible:
    "Feedback qualifies for a suggestion. The task list will refresh. Check for a grouped suggestion or expand the list.",
};

const accessMessages: Record<NonNullable<SuggestionDiagnosis["projectAccess"]>, string> = {
  not_found:
    "GitLab returned 404 for the project. Check whether the signed-in account can open the project at this path.",
  archived: "GitLab reports that this project is archived. Suggestions require a writable project.",
  no_default_branch:
    "GitLab returned no default branch for the project. Check its default branch setting and the project API response.",
  developer_unconfirmed:
    "GitLab did not confirm Developer access for this project. Check your membership and any inherited group access.",
  direct: "GitLab confirmed at least Developer access through the project permissions.",
  membership: "GitLab confirmed at least Developer access through the membership lookup.",
};

export function DiagnosisResult({ report }: { report: SuggestionDiagnosis }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      toast.success("Diagnostics copied");
    } catch {
      toast.error("Could not copy diagnostics.");
    }
  };
  return (
    <div role="status" className="grid gap-2 border-t pt-3">
      <p>
        {report.reason === "not_writable" && report.projectAccess
          ? accessMessages[report.projectAccess]
          : reasons[report.reason]}
      </p>
      {report.reason !== "not_writable" && report.projectAccess && (
        <p>{accessMessages[report.projectAccess]}</p>
      )}
      {report.loginMapped === false && report.reason !== "missing_login" && (
        <p>No scm.gitlab username is mapped to your account.</p>
      )}
      {report.discussions === 200 && (
        <p>Reached the 200-item limit. Later comments may be missing.</p>
      )}
      <div className="grid gap-1 text-muted-foreground">
        <span>
          GitLab connection · {report.mode}
          {report.loginMapped !== undefined &&
            (report.loginMapped ? " · username mapped" : " · username missing")}
        </span>
        {report.projectRole && <span>Project role · {report.projectRole}</span>}
        {report.stage && (
          <span>
            Failed lookup · {report.stage}
            {report.status && ` · HTTP ${report.status}`}
          </span>
        )}
        {report.discussions !== undefined && (
          <span>
            Discussion items · {report.discussions} · Pending in batch · {report.pending}
          </span>
        )}
        {report.cached && <span>A cached comment preview was bypassed.</span>}
      </div>
      <Button
        variant="outline"
        size="sm"
        className="justify-self-start"
        onClick={() => void copy()}
      >
        Copy diagnostics
      </Button>
    </div>
  );
}

export function SuggestionDiagnostics() {
  return (
    <DialogContent className="max-h-[90dvh] overflow-y-auto wrap-anywhere sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Diagnose MR suggestions</DialogTitle>
        <DialogDescription>
          Check why a comment is missing. This reads GitLab without starting a task or changing your
          settings.
        </DialogDescription>
      </DialogHeader>
      <DiagnosisForm />
    </DialogContent>
  );
}

// Mount with the dialog so a private link and report are cleared on close.
function DiagnosisForm() {
  const check = useDiagnoseSuggestion();
  const [target, setTarget] = useState("");
  return (
    <>
      <form
        className="grid min-w-0 gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!check.isPending && target.trim()) check.mutate(target.trim().replace(/\?[^#]*/, ""));
        }}
      >
        <label htmlFor="diagnose-mr">Merge request or comment link</label>
        <Input
          id="diagnose-mr"
          placeholder="GitLab URL or group/project!123"
          value={target}
          required
          maxLength={2048}
          disabled={check.isPending}
          onChange={(event) => {
            setTarget(event.currentTarget.value);
            check.reset();
          }}
        />
        <Button
          className="justify-self-start"
          disabled={check.isPending || !target.trim()}
          type="submit"
        >
          {check.isPending ? "Checking…" : "Check MR"}
        </Button>
      </form>
      {check.error && <p role="alert">{errorMessage(check.error)}</p>}
      {check.data && <DiagnosisResult report={check.data} />}
    </>
  );
}
