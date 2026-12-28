import type { PluginStatus } from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import {
  ArrowUpRightIcon,
  GitPullRequestArrowIcon,
  SearchIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { GitlabIcon } from "@/components/gitlab-icon";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { track } from "@/lib/analytics";
import { errorMessage } from "@/lib/format";
import { gitlabTarget, startRedirectSignIn } from "@/lib/redirect-sign-in";
import { useSession } from "@/lib/session";

/** What a plugin can do once it is connected. */
export function Abilities({ children }: { children: ReactNode }) {
  return (
    <ul className="grid gap-3 border-y py-4 [&_li]:flex [&_li]:gap-3 [&_svg]:mt-0.5 [&_svg]:size-4 [&_svg]:shrink-0">
      {children}
    </ul>
  );
}

export const GitLabLogo = ({ className }: { className: string }) => (
  <GitlabIcon className={cn("shrink-0 text-[#fc6d26]", className)} />
);

/** Where the service has no application at GitLab to connect with. */
export const gitLabSetup = "Setup required. Your administrator needs to enable connecting GitLab.";

/** Leaves for GitLab. The app finishes this when GitLab sends the person back. */
export function authorizeGitLab(
  oauth: NonNullable<PluginStatus["oauth"]>,
  userId: string,
  /** The chat that goes on once they are connected. */
  chat?: string,
) {
  track("Plugin Connection Started", { plugin: "gitlab" });
  return startRedirectSignIn("gitlab-plugin", gitlabTarget(oauth), userId, chat);
}

/** Connects or disconnects the person's GitLab account. `children`: the button that asks for it. */
export function GitLabConnection({
  status,
  children,
}: {
  status: PluginStatus;
  children: ReactNode;
}) {
  const { client, user } = useSession();
  const cache = useQueryClient();
  const { connected, site, oauth } = status;
  const [open, setOpen] = useState(false);
  const host = site && new URL(site).host;
  const action = useMutation({
    mutationFn: async () => {
      if (!connected) return oauth && authorizeGitLab(oauth, user.id);
      await client.disconnectPlugin("gitlab");
      setOpen(false);
      // Their account decides about repositories, open requests and Reviews too.
      await cache.invalidateQueries();
    },
  });
  // The page is about to be replaced by GitLab's.
  const busy = action.isPending || (action.isSuccess && !connected && open);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy && open) return;
        action.reset();
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent className="p-6 sm:max-w-md" showCloseButton={!busy}>
        <GitLabLogo className="size-9" />
        {connected ? (
          <DialogHeader>
            <DialogTitle className="text-lg">Disconnect GitLab?</DialogTitle>
            <DialogDescription className="wrap-anywhere">
              Chat will lose access to your projects on {host}. Your chats, branches and merge
              requests will stay in place.
            </DialogDescription>
          </DialogHeader>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="text-lg">Connect GitLab</DialogTitle>
              <DialogDescription className="wrap-anywhere">
                Work in chat with the projects you can access on {host}.
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="-mx-6 px-6">
              <Abilities>
                <li>
                  <SearchIcon />
                  Find projects and read their code, merge requests and pipelines.
                </li>
                <li>
                  <GitPullRequestArrowIcon />
                  Push branches, open merge requests and reply on them when you ask.
                </li>
                <li>
                  <ShieldCheckIcon />
                  Everything happens as you. The model can read what it looks up.
                </li>
              </Abilities>
              <p className="text-muted-foreground">
                {oauth
                  ? "You’ll continue to GitLab to authorize access. You can disconnect here at any time."
                  : gitLabSetup}
              </p>
            </DialogBody>
          </>
        )}
        {action.isError && (
          <p role="alert" className="text-destructive wrap-anywhere">
            {connected
              ? "Couldn’t disconnect GitLab. Try again."
              : "Couldn’t connect GitLab. " + errorMessage(action.error)}
          </p>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline" disabled={busy}>
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="button"
            variant={connected ? "destructive" : "default"}
            disabled={busy || (!connected && !oauth)}
            onClick={() => action.mutate()}
          >
            {busy ? "Please wait…" : connected ? "Disconnect" : "Continue to GitLab"}
            {!connected && <ArrowUpRightIcon />}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
