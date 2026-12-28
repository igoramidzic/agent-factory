import type { PluginStatus } from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRightIcon,
  CheckIcon,
  CopyIcon,
  PenLineIcon,
  SearchIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { notice } from "@/lib/notice";
import { MentionChip } from "@/components/mention-chip";
import {
  Abilities,
  GitLabConnection,
  GitLabLogo,
  gitLabSetup,
} from "@/components/gitlab-connection";
import { JiraLogo } from "@/components/jira-logo";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { pluginsKey, usePlugins } from "@/hooks/use-plugins";
import { useSession } from "@/lib/session";

export function JiraExample({ demo = false }: { demo?: boolean }) {
  const question = demo ? "What’s the status of CODI-101?" : "What issues are assigned to me?";
  async function copy() {
    try {
      await navigator.clipboard.writeText(question);
      notice.success("Question copied", "copy");
    } catch {
      notice.error("Select the question to copy it. Clipboard access is unavailable.", "copy");
    }
  }
  return (
    <div className="flex min-w-0 items-center gap-2 text-xs">
      <p>
        <MentionChip plugin="jira" /> {question}
      </p>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Copy question"
        title="Copy question"
        onClick={() => void copy()}
      >
        <CopyIcon className="size-3.5" />
      </Button>
    </div>
  );
}

function Permissions({ status: { configured, demo } }: { status: PluginStatus }) {
  return (
    <>
      <DialogHeader>
        <DialogTitle className="text-lg">{demo ? "Connect Jira demo" : "Connect Jira"}</DialogTitle>
        <DialogDescription>
          {demo
            ? "Ask in chat about sample issues on the shared CODI board."
            : "Ask in chat about issues in your Jira Cloud account."}
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="-mx-6 px-6">
        <Abilities>
          <li>
            <SearchIcon />
            {demo
              ? "Search the demo board and read issues and comments."
              : "Search projects, people, issues and comments you can access."}
          </li>
          <li>
            <PenLineIcon />
            Create or edit issues, change status and post comments after you confirm.
          </li>
          <li>
            <ShieldCheckIcon />
            {demo
              ? "The model can read the results. Anyone with access to the board can see your changes."
              : "Jira receives relevant details from your request. The model can read the results."}
          </li>
        </Abilities>
        <p className="text-muted-foreground">
          {demo
            ? "This connects only to the demo board. No Atlassian account is needed."
            : configured
              ? "You’ll continue to Atlassian to authorize access. You can disconnect here at any time."
              : "Ask your administrator to configure the Jira Cloud connection before you continue."}
        </p>
      </DialogBody>
    </>
  );
}

const actionLabels = {
  disconnect: "Disconnect",
  demo: "Connect demo",
  connect: "Continue to Atlassian",
};

function Connection({ status }: { status: PluginStatus }) {
  const { client, user } = useSession();
  const cache = useQueryClient();
  const { connected, configured, site, demo } = status;
  const mode = connected ? "disconnect" : demo ? "demo" : "connect";
  const [dialog, setDialog] = useState<typeof mode | null>(null);
  const action = useMutation({
    mutationFn: async () => {
      if (connected) {
        await client.disconnectPlugin("jira");
        await cache.invalidateQueries({ queryKey: pluginsKey(user.id) });
        return;
      }
      const result = await client.connectPlugin("jira");
      if ("demo" in result || demo) {
        // A deployment can change while Settings is open. Never redirect a demo consent to Cloud.
        await cache.invalidateQueries({ queryKey: pluginsKey(user.id) });
        return;
      }
      const target = new URL(result.url);
      if (target.origin !== "https://auth.atlassian.com" || target.pathname !== "/authorize")
        throw new Error("Unexpected Jira authorization URL.");
      return target.href;
    },
  });

  return (
    <Dialog
      open={dialog === mode}
      onOpenChange={(next) => {
        if (action.isPending) return;
        action.reset();
        setDialog(next ? mode : null);
      }}
    >
      <DialogTrigger asChild>
        <Button variant={connected || !configured ? "outline" : "default"}>
          {connected ? "Disconnect" : configured ? "Connect" : "Details"}
        </Button>
      </DialogTrigger>
      <DialogContent className="p-6 sm:max-w-md" showCloseButton={!action.isPending}>
        <JiraLogo brand size={36} />
        {connected ? (
          <DialogHeader>
            <DialogTitle className="text-lg">
              {demo ? "Disconnect Jira demo?" : "Disconnect Jira?"}
            </DialogTitle>
            <DialogDescription className="wrap-anywhere">
              Chat will lose access to {demo ? "the shared CODI board" : (site ?? "your Jira site")}
              . Your previous messages and changes to issues will stay in place.
            </DialogDescription>
          </DialogHeader>
        ) : (
          <Permissions status={status} />
        )}
        {action.isError && (
          <p role="alert" className="text-destructive">
            {connected ? "Couldn’t disconnect Jira." : "Couldn’t start the Jira connection."} Try
            again.
          </p>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" disabled={action.isPending}>
              Cancel
            </Button>
          </DialogClose>
          <Button
            variant={connected ? "destructive" : "default"}
            disabled={action.isPending || (!connected && !configured)}
            onClick={() =>
              action.mutate(undefined, {
                onSuccess: (url) => {
                  if (url) window.location.assign(url);
                  else setDialog(null);
                },
              })
            }
          >
            {action.isPending ? "Please wait…" : actionLabels[mode]}
            {!connected && !demo && <ArrowUpRightIcon />}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function JiraPlugin({ status }: { status: PluginStatus }) {
  const { connected, configured, site, demo } = status;
  return (
    <Card bleed={false}>
      <CardContent className="grid gap-4">
        <div className="flex items-center gap-3">
          <JiraLogo brand size={32} className="shrink-0" />
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold">Jira</h3>
            <p className="text-muted-foreground">{demo ? "Demo · CODI" : "Atlassian"}</p>
          </div>
          <Connection status={status} />
        </div>
        {demo ? (
          <p>
            Search and update sample issues from chat. Changes appear on the{" "}
            <Link className="underline underline-offset-4" to="/jira">
              shared demo board
            </Link>
            .
          </p>
        ) : (
          <p>Find issues, summarize discussions and update tickets from chat.</p>
        )}
        {connected ? (
          <p role="status" className="flex flex-wrap items-center gap-x-2">
            <span className="inline-flex items-center gap-1 font-medium text-positive">
              <CheckIcon className="size-4" /> Connected
            </span>
            {site && <span className="text-muted-foreground wrap-anywhere">{site}</span>}
          </p>
        ) : !configured ? (
          <p className="text-muted-foreground">
            Setup required. Your administrator needs to enable Jira Cloud.
          </p>
        ) : null}
      </CardContent>
      {connected && (
        <CardFooter className="flex-wrap justify-between gap-3 py-3">
          <JiraExample demo={!!demo} />
          <Button asChild size="sm">
            <Link to="/?plugin=jira">
              New chat <ArrowUpRightIcon />
            </Link>
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}

function GitLabPlugin({ status }: { status: PluginStatus }) {
  const { connected, configured, site, account } = status;
  return (
    <Card bleed={false}>
      <CardContent className="grid gap-4">
        <div className="flex items-center gap-3">
          <GitLabLogo className="size-8" />
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold">GitLab</h3>
            <p className="truncate text-muted-foreground">{site && new URL(site).host}</p>
          </div>
          <GitLabConnection status={status}>
            <Button variant={connected || !configured ? "outline" : "default"}>
              {connected ? "Disconnect" : configured ? "Connect" : "Details"}
            </Button>
          </GitLabConnection>
        </div>
        <p>Ask about your projects, change their code and open merge requests from chat.</p>
        {connected ? (
          <p role="status" className="flex flex-wrap items-center gap-x-2">
            <span className="inline-flex items-center gap-1 font-medium text-positive">
              <CheckIcon className="size-4" /> Connected
            </span>
            {account && <span className="text-muted-foreground wrap-anywhere">@{account}</span>}
          </p>
        ) : !configured ? (
          <p className="text-muted-foreground">{gitLabSetup}</p>
        ) : null}
      </CardContent>
    </Card>
  );
}

const cards = { gitlab: GitLabPlugin, jira: JiraPlugin };

export function Plugins() {
  const query = usePlugins();
  const [params] = useSearchParams();
  if (query.isPending)
    return <Skeleton role="status" aria-label="Loading plugins" className="h-32" />;
  if (query.isError) {
    return (
      <Alert variant="destructive">
        <AlertDescription>
          Couldn’t load plugins.
          <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <>
      <p className="text-muted-foreground">
        Connect a plugin, and the agent uses it when your message calls for it.
      </p>
      {params.get("jira") === "error" &&
        query.data.plugins.some((p) => p.id === "jira" && !p.demo) && (
          <Alert variant="destructive">
            <AlertDescription>
              Couldn’t connect Jira. Check your permissions and try again. If you use multiple Jira
              sites, ask your administrator to select one.
            </AlertDescription>
          </Alert>
        )}
      {query.data.plugins.length === 0 && <p>No plugins are available.</p>}
      {query.data.plugins.map((status) => {
        const Plugin = cards[status.id];
        return <Plugin key={status.id} status={status} />;
      })}
    </>
  );
}
