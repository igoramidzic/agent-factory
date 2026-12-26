import type {
  JiraAction,
  JiraWrite,
  PluginAction,
  PluginDecision,
  ReplyAction,
} from "@af/core/api-contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRightIcon, LoaderIcon } from "lucide-react";
import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from "react";
import { Link } from "react-router";
import { ChatDraft, DraftOutcome, DraftStatus, NextStep } from "@/components/chat-draft";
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

const verbs = {
  comment: "Add comment",
  transition: "Move issue",
  create: "Create issue",
  update: "Update issue",
} satisfies Record<JiraWrite["action"], string>;

const labels = {
  pending: "",
  sending: "Sending to Jira…",
  dismissed: "Not saved",
  // Only a reply on a request waits for something.
  waiting: "",
  expired: "Not saved, the chat went on",
  rejected:
    "Jira rejected this change. Check permissions, required fields and the current issue status.",
  uncertain: "Couldn’t verify this change. Check Jira before asking again.",
  completed: "Saved in Jira",
};

const demoLabels = {
  ...labels,
  sending: "Updating the demo board…",
  completed: "Saved on the demo board",
  rejected: "Couldn’t update the demo board. Check the issue and try again.",
  uncertain: "Couldn’t verify this change. Check the demo board before asking again.",
};

/** How a proposed change to one system looks and what its button says. */
interface Look {
  icon: ReactNode;
  /** What it is, whatever became of it. */
  name: string;
  place?: string;
  /** What it answers. */
  quote?: { text: string; url: string | null | undefined };
  preview: ReactNode;
  /** What became of it. Nothing yet while the person decides. */
  status: string;
  /** The answer once it is there. */
  saved: string;
  confirm: string;
  /** What confirming does, where the button itself does not say. */
  hint?: string | undefined;
  /** Where the saved change is, once it is there. */
  link?: ReactNode;
}

function jiraLook({ site, write, status, result }: JiraAction): Look {
  const demo = site === "demo";
  return {
    icon: <JiraLogo brand className="size-4 shrink-0" />,
    name: heading(write),
    place: demo ? "Jira demo · CODI" : new URL(site).hostname,
    preview: <Preview write={write} />,
    status: demo ? demoLabels[status] : labels[status],
    saved: demo ? "I saved it on the demo board." : "I saved it in Jira.",
    confirm: verbs[write.action],
    hint: demo ? "Everyone on the demo board will see it" : undefined,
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
  const whom = `${to.author ?? "a comment"} on ${gitlab ? "!" : "#"}${write.number}`;
  return {
    icon: <Icon className="size-4 shrink-0" />,
    name: "Reply to " + whom,
    ...(to.body && { quote: { text: to.body, url: to.url } }),
    // As written, not rendered, so nothing in it can hide before it is sent.
    preview: <p>{write.body}</p>,
    status: {
      pending: "",
      waiting: "",
      sending: `Sending to ${host}…`,
      completed: "Sent",
      dismissed: "Not sent",
      expired: "Not sent, the chat went on",
      rejected: `${host} refused this reply. Check your access and whether the comment is still there.`,
      uncertain: `Couldn’t verify this reply. Check ${host} before asking again.`,
    }[status],
    saved: `I sent the reply on ${host}.`,
    confirm: "Send reply",
    hint: "Posts from your account on " + new URL(site).hostname,
    link: link && (
      <a href={link} target="_blank" rel="noreferrer">
        {result ? "View reply" : "View comment"} <ArrowUpRightIcon />
      </a>
    ),
  };
}

const section = "mt-4 grid min-w-0 grid-cols-1 gap-3 text-sm wrap-anywhere outline-none";

/** The start of what a reply answers. All of it is one click away. */
function Quote({ text, url }: NonNullable<Look["quote"]>) {
  const props = { title: text, className: "min-w-0 truncate opacity-70" };
  return url ? (
    <a
      {...props}
      href={url}
      target="_blank"
      rel="noreferrer"
      className={props.className + " underline-offset-4 hover:underline"}
    >
      “{text}”
    </a>
  ) : (
    <span {...props}>“{text}”</span>
  );
}

const lookOf = (action: PluginAction) =>
  action.plugin === "jira" ? jiraLook(action) : replyLook(action);

function Action({
  taskId,
  action,
  confirmed,
}: {
  taskId: string;
  action: PluginAction;
  /** The chat says below that it was confirmed, and what came of it. */
  confirmed: boolean;
}) {
  const { client, user } = useSession();
  const look = lookOf(action);
  const cache = useQueryClient();
  const onReady = useContext(PluginPreviewReady);
  useLayoutEffect(() => onReady?.(), [onReady]);
  const { id, status } = action;
  const card = useRef<HTMLElement>(null);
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
      // The buttons are gone once it is decided, so the card takes the focus they had.
      card.current?.focus({ preventScroll: true });
    },
    onSettled: () => cache.invalidateQueries({ queryKey }),
  });
  const pending = status === "pending";
  if (action.plugin !== "jira" && status === "waiting")
    return (
      <p role="status" className="mt-3 text-sm text-muted-foreground">
        I drafted a reply to {action.write.to.author ?? "the comment"}. You can send it once the
        change is pushed.
      </p>
    );
  const done = status === "completed";
  const sending = decide.isPending && decide.variables === "confirm";
  return (
    <section ref={card} tabIndex={-1} aria-label={look.name} className={section}>
      <ChatDraft
        icon={look.icon}
        about={
          <>
            <h4 className="shrink-0 max-sm:shrink">
              {[look.name, look.place].filter(Boolean).join(" · ")}
            </h4>
            {look.quote && <Quote {...look.quote} />}
          </>
        }
      >
        <div className="grid gap-2 whitespace-pre-wrap">{look.preview}</div>
      </ChatDraft>
      {pending ? (
        <NextStep
          onDismiss={() => decide.mutate("dismiss")}
          dismissLabel={"Dismiss: " + look.name}
          disabled={decide.isPending}
        >
          <Button
            type="button"
            size="sm"
            title={look.hint}
            disabled={decide.isPending}
            onClick={() => decide.mutate("confirm")}
          >
            {sending && <LoaderIcon className="animate-spin" />}
            {look.confirm}
          </Button>
        </NextStep>
      ) : (
        (done || !confirmed) && (
          <DraftStatus
            done={done}
            link={!confirmed && status !== "dismissed" && status !== "expired" && look.link}
          >
            {look.status}
          </DraftStatus>
        )
      )}
      {decide.error && pending && (
        <p role="alert" className="text-destructive">
          {errorMessage(decide.error)}
        </p>
      )}
    </section>
  );
}

function usePluginActions(taskId: string) {
  const { client } = useSession();
  return useQuery({
    queryKey: ["plugin-actions", taskId],
    queryFn: () => client.pluginActions(taskId),
    refetchInterval: (query) =>
      query.state.data?.some((a) => a.status === "sending") ? 3000 : false,
  });
}

/** What came of a change the person confirmed, under what they said. */
export function PluginActionOutcome({ taskId, id }: { taskId: string; id: string }) {
  const action = usePluginActions(taskId).data?.find((item) => item.id === id);
  if (!action) return null;
  const { status } = action;
  // It is claimed by now, whatever was read of it before.
  const busy = status === "sending" || status === "pending";
  const look = lookOf(busy ? { ...action, status: "sending" } : action);
  return (
    <DraftOutcome busy={busy} link={!busy && look.link}>
      {status === "completed" ? look.saved : look.status}
    </DraftOutcome>
  );
}

export function PluginActions({
  taskId,
  ids,
  confirmed,
}: {
  taskId: string;
  ids: string[];
  confirmed?: string[];
}) {
  const actions = usePluginActions(taskId);
  if (actions.isPending) return <p role="status">Loading proposed changes…</p>;
  if (actions.isError)
    return (
      <Button variant="outline" onClick={() => void actions.refetch()}>
        Retry loading proposed changes
      </Button>
    );
  return ids.map((id) => {
    const action = actions.data.find((item) => item.id === id);
    return (
      action && (
        <Action key={id} taskId={taskId} action={action} confirmed={!!confirmed?.includes(id)} />
      )
    );
  });
}
