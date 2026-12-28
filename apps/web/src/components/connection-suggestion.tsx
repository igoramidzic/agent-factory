import { useMutation } from "@tanstack/react-query";
import { LoaderIcon } from "lucide-react";
import { useEffect } from "react";
import { authorizeGitLab, GitLabConnection } from "@/components/gitlab-connection";
import { GitlabIcon } from "@/components/gitlab-icon";
import { NextStep } from "@/components/next-step";
import { Button } from "@/components/ui/button";
import { usePlugins } from "@/hooks/use-plugins";
import { notice } from "@/lib/notice";
import type { ConnectionOffer } from "@/lib/offers";
import { takeResumed } from "@/lib/redirect-sign-in";
import { useSession } from "@/lib/session";

const NO = "I don’t want to connect GitLab now.";

/**
 * Asks for the account that the request needs. Only the person can connect it. Once they have, a
 * message of theirs lets the agent go on, whether they connected it here or in the settings.
 */
export function ConnectionSuggestion({
  taskId,
  offer: { plugin, message, required },
  busy,
  sending,
  onSend,
  onDecline,
  onDismiss,
}: {
  taskId: string;
  offer: ConnectionOffer;
  busy: boolean;
  /** The message on its way. */
  sending: string | undefined;
  onSend: (text: string) => void;
  onDecline: (text: string) => void;
  onDismiss: () => void;
}) {
  const { user } = useSession();
  // The answer may be what found out that GitLab no longer accepts the account.
  const plugins = usePlugins(true, "always");
  const status = plugins.isFetchedAfterMount
    ? plugins.data?.plugins.find(({ id }) => id === plugin)
    : undefined;
  const leave = useMutation({
    mutationFn: (oauth: Parameters<typeof authorizeGitLab>[0]) =>
      authorizeGitLab(oauth, user.id, taskId),
    onError: notice.failure,
  });
  const connected = !!status?.connected;
  // Back from GitLab, where this card sent them.
  useEffect(() => {
    if (connected && !busy && takeResumed(taskId)) onSend(message);
  }, [connected, busy, taskId, message, onSend]);
  if (!status) return null;
  const { oauth } = status;
  // GitLab's own page is about to open.
  const leaving = leave.isPending || leave.isSuccess;
  const connect = (
    <Button
      type="button"
      size="sm"
      disabled={busy || leaving}
      onClick={oauth && (() => leave.mutate(oauth))}
    >
      {leaving ? <LoaderIcon className="animate-spin" /> : <GitlabIcon />}
      Connect GitLab
    </Button>
  );
  return (
    <div role="group" aria-label="Connect GitLab" className="mt-3 min-w-0 animate-reveal text-sm">
      <NextStep
        onDecline={connected || required ? undefined : () => onDecline(NO)}
        declineTitle={`Says “${NO}”`}
        declining={sending === NO}
        onDismiss={onDismiss}
        dismissLabel="Dismiss suggestion"
        busy={busy || leaving}
      >
        {connected ? (
          <Button type="button" size="sm" disabled={busy} onClick={() => onSend(message)}>
            {sending === message && <LoaderIcon className="animate-spin" />}
            Continue with GitLab
          </Button>
        ) : oauth ? (
          connect
        ) : (
          <GitLabConnection status={status} onConnected={() => onSend(message)}>
            {connect}
          </GitLabConnection>
        )}
      </NextStep>
    </div>
  );
}
