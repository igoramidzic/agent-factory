import type { ChatRequest, RequestReplies, RequestWork } from "@af/core";
import type { Opening } from "./chat-opening";
import type { RequestHosts } from "./request-hosts";

/** How long a turn waits for the comments and checks it is about. It can go on without them. */
const REQUEST_MS = 15_000;

/**
 * The request a chat was started for, read again so the agent sees it as it is now. Access
 * can be gone and the host can be down: the chat goes on, and the agent says what is missing.
 */
export async function chatRequest(
  hosts: Pick<RequestHosts, "open"> | undefined,
  {
    user,
    work,
    drafted,
    seen,
    pushed,
  }: {
    user: string;
    work: RequestWork;
    /** The replies this turn proposed before it ran a command. */
    drafted: RequestReplies | undefined;
    /** What this turn has read of the request already. */
    seen: Opening["seen"];
    /** Whether what the chat changed is on the request, all of it. */
    pushed: () => Promise<boolean>;
  },
  signal: AbortSignal,
): Promise<{ request: ChatRequest; replies?: RequestReplies }> {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]);
  const host = seen?.host ?? (await hosts?.open(user, work.repoId).catch(() => null));
  const activity =
    seen?.activity ?? (await host?.read(work.number, limit).catch(() => null)) ?? null;
  signal.throwIfAborted();
  if (!host || !activity)
    return { request: { work, activity: null }, ...(drafted && { replies: drafted }) };
  const logs = work.signals.some((entry) => entry.startsWith("checks:"))
    ? await host.logs(activity, limit).catch(() => [])
    : [];
  signal.throwIfAborted();
  const { provider, site } = host;
  const replies: RequestReplies = drafted ?? { provider, site, writes: [] };
  return {
    replies,
    request: {
      work,
      activity,
      logs,
      pushed: await pushed(),
      async propose({ thread, to, body }) {
        const { repoId, number } = work;
        replies.writes = [
          ...replies.writes.filter((entry) => entry.thread !== thread || entry.to.url !== to.url),
          { action: "reply", repoId, number, thread, to, body },
        ];
      },
    },
  };
}
