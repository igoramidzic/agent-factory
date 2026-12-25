import type {
  JiraAction,
  JiraWrite,
  PluginAction,
  PluginDecision,
  ReplyAction,
} from "@af/core/api-contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRightIcon, CheckIcon } from "lucide-react";
import { createContext, useContext, useLayoutEffect, type ReactNode } from "react";
import { Link } from "react-router";
import { GithubIcon } from "@/components/github-icon";
import { GitlabIcon } from "@/components/gitlab-icon";
import { JiraLogo } from "@/components/jira-logo";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session";
import { errorMessage } from "@/lib/format";

// The preview can arrive after the final message has already been measured.
export const PluginPreviewReady = createContext<(() => void) | undefined>(undefined);

function heading(write: JiraWrite) {
  switch (write.action) {
    case "comment":
      return "Comment on " + write.issue;
    case "transition":
      return "Move " + write.issue + " to " + write.transitionName;
    case "create":
      return "Create " + write.issueType + " in " + write.project;
    case "update":
      return "Update " + write.issue;
  }
}

function Preview({ write }: { write: JiraWrite }) {
  if (write.action === "transition") return <p>Transition ID {write.transitionId}</p>;
  if (write.action === "comment") return <p>{write.body}</p>;
  return (
    <>
      {write.summary && (
        <p>
          <span className="text-muted-foreground">Summary · </span>
          {write.summary}
        </p>
      )}
      {write.description && (
        <p>
          <span className="text-muted-foreground">Description · </span>
          {write.description}
        </p>
      )}
      {write.assignee !== undefined && (
        <p>
          <span className="text-muted-foreground">Assignee · </span>
          {write.assignee ?? "Unassigned"}
        </p>
      )}
    </>
  );
}

const labels = {
  sending: "Sending to Jira…",
  dismissed: "Dismissed",
  expired: "This proposal expired when the chat continued.",
  rejected:
    "Jira rejected this change. Check permissions, required fields and the current issue status.",
  uncertain: "Couldn’t verify this change. Check Jira before asking again.",
  completed: "Saved in Jira",
  pending: "Review before sending to Jira",
};

const demoLabels = {
  ...labels,
  pending: "Review before updating the shared demo board",
  sending: "Updating the demo board…",
  completed: "Saved on the demo board",
  rejected: "Couldn’t update the demo board. Check the issue and try again.",
  uncertain: "Couldn’t verify this change. Check the demo board before asking again.",
};

/** How a proposed change to one system looks and what its buttons say. */
interface Look {
  icon: ReactNode;
  title: string;
  place: string;
  preview: ReactNode;
  status: string;
  confirm: string;
  /** Where the saved change is, once it is there. */
  link?: ReactNode;
}

function jiraLook({ site, write, status, result }: JiraAction): Look {
  const demo = site === "demo";
  return {
    icon: <JiraLogo brand className="size-5 shrink-0" />,
    title: heading(write),
    place: demo ? "Jira demo · CODI" : new URL(site).hostname,
    preview: <Preview write={write} />,
    status: demo ? demoLabels[status] : labels[status],
    confirm: "Confirm",
    link:
      result &&
      (demo ? (
        <Link to={result.url}>
          {result.key} <ArrowUpRightIcon />
        </Link>
      ) : (
        <a href={result.url} target="_blank" rel="noreferrer">
          {result.key} <ArrowUpRightIcon />
        </a>
      )),
  };
}

function replyLook({ plugin, site, write, status, result }: ReplyAction): Look {
  const gitlab = plugin === "gitlab";
  const host = gitlab ? "GitLab" : "GitHub";
  const Icon = gitlab ? GitlabIcon : GithubIcon;
  const { to } = write;
  const link = result?.url ?? to.url;
  return {
    icon: <Icon className="size-5 shrink-0" />,
    title: `Reply to ${to.author ?? "a comment"} on ${gitlab ? "!" : "#"}${write.number}`,
    place: new URL(site).hostname,
    preview: (
      <>
        {to.body && (
          <blockquote className="line-clamp-4 border-l-2 pl-3 text-muted-foreground">
            {to.body}
          </blockquote>
        )}
        {/* As written, not rendered, so nothing in it can hide before it is sent. */}
        <p>{write.body}</p>
      </>
    ),
    status: {
      pending: `Sent from your ${host} account when you confirm`,
      sending: `Sending to ${host}…`,
      completed: `Sent to ${host}`,
      dismissed: "Dismissed",
      expired: "This draft expired when the chat continued.",
      rejected: `${host} refused this reply. Check your access and whether the comment is still there.`,
      uncertain: `Couldn’t verify this reply. Check ${host} before asking again.`,
    }[status],
    confirm: "Send reply",
    link: link && (
      <a href={link} target="_blank" rel="noreferrer">
        {result ? "View reply" : "View comment"} <ArrowUpRightIcon />
      </a>
    ),
  };
}

function Action({ taskId, action }: { taskId: string; action: PluginAction }) {
  const { client, user } = useSession();
  const look = action.plugin === "jira" ? jiraLook(action) : replyLook(action);
  const cache = useQueryClient();
  const onReady = useContext(PluginPreviewReady);
  useLayoutEffect(() => onReady?.(), [onReady]);
  const { id, status, result } = action;
  const queryKey = ["plugin-actions", taskId];
  const decide = useMutation({
    retry: false,
    mutationFn: (decision: PluginDecision["decision"]) =>
      client.decidePluginAction(taskId, { id, decision }),
    onSuccess: (updated) => {
      cache.setQueryData<PluginAction[]>(queryKey, (actions) =>
        actions?.map((a) => (a.id === id ? updated : a)),
      );
      if (updated.site === "demo" && updated.status === "completed")
        void cache.invalidateQueries({ queryKey: ["jira", user.id] });
    },
    onSettled: () => cache.invalidateQueries({ queryKey }),
  });
  const pending = status === "pending";
  return (
    <section
      aria-label={look.title}
      className="mt-3 grid min-w-0 gap-3 border bg-card p-4 text-sm wrap-anywhere"
    >
      <div className="flex items-center gap-3">
        {look.icon}
        <div>
          <h4 className="font-medium">{look.title}</h4>
          <p className="text-xs text-muted-foreground">{look.place}</p>
        </div>
      </div>
      {pending && (
        <div className="grid gap-2 border-y py-3 whitespace-pre-wrap">{look.preview}</div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span
          role="status"
          className="mr-auto flex items-center gap-1 text-xs text-muted-foreground"
        >
          {result && <CheckIcon className="size-4" />}
          {look.status}
        </span>
        {pending && (
          <div className="ml-auto flex gap-2">
            <Button
              variant="ghost"
              disabled={decide.isPending}
              onClick={() => decide.mutate("dismiss")}
            >
              Dismiss
            </Button>
            <Button disabled={decide.isPending} onClick={() => decide.mutate("confirm")}>
              {decide.isPending && decide.variables === "confirm" ? "Sending…" : look.confirm}
            </Button>
          </div>
        )}
        {look.link && !pending && status !== "dismissed" && status !== "expired" && (
          <Button asChild variant="outline" size="sm">
            {look.link}
          </Button>
        )}
      </div>
      {decide.error && pending && (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage(decide.error)}
        </p>
      )}
    </section>
  );
}

export function PluginActions({ taskId, ids }: { taskId: string; ids: string[] }) {
  const { client } = useSession();
  const actions = useQuery({
    queryKey: ["plugin-actions", taskId],
    queryFn: () => client.pluginActions(taskId),
    refetchInterval: (query) =>
      query.state.data?.some((a) => a.status === "sending") ? 3000 : false,
  });
  if (actions.isPending) return <p role="status">Loading proposed changes…</p>;
  if (actions.isError)
    return (
      <Button variant="outline" onClick={() => void actions.refetch()}>
        Retry loading proposed changes
      </Button>
    );
  return ids.map((id) => {
    const action = actions.data.find((item) => item.id === id);
    return action && <Action key={id} taskId={taskId} action={action} />;
  });
}
