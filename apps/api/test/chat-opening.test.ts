import { initialState, RepositoryError, type Repo, type RequestWork, type Task } from "@af/core";
import { ScmError } from "@af/scm-gitlab";
import { expect, it, vi } from "vitest";
import type { ChatLease } from "../src/chat-lease";
import { openChat } from "../src/chat-opening";
import type { ConversationRepositories } from "../src/repositories";
import type { RequestHost } from "../src/request-hosts";

const signal = new AbortController().signal;
const repo = { id: "ledger", tlaId: "pay", slug: "pay/ledger", scmProvider: "gitlab" } as Repo;

/** Opens a chat for a merge request, as someone whose repository opens like this. */
function opening(host: Pick<RequestHost, "read"> | null, code: RepositoryError["code"]) {
  const request = { provider: "gitlab", number: 7, signals: [] } as unknown as RequestWork;
  const task = { id: "t", requesterId: "ada", repoId: repo.id, options: {} } as unknown as Task;
  const repositories = (() => ({
    open: () => Promise.reject(new RepositoryError(code)),
  })) as unknown as ConversationRepositories;
  const store = { getAccessibleRepo: async () => repo, openConversation: vi.fn() };
  const lease = { worker: "w", record: vi.fn(async () => {}) } as unknown as ChatLease;
  return openChat(
    { store, repositories, hosts: { open: async () => host as RequestHost | null } },
    task,
    { ...initialState(), request },
    lease,
    signal,
  );
}
const reading = (error: Error) => ({ read: () => Promise.reject(error) });

it("says that the account is missing when a merge request cannot be read without it", async () => {
  const refused = reading(new ScmError("401 Unauthorized", 401));
  for (const host of [null, refused])
    await expect(opening(host, "disconnected")).rejects.toMatchObject({ code: "disconnected" });
});

it("says no such thing for any other reason", async () => {
  await expect(opening(null, "unavailable")).rejects.toMatchObject({ code: "unavailable" });
  const down = reading(new ScmError("Bad gateway", 502));
  await expect(opening(down, "disconnected")).rejects.toMatchObject({ code: "unreachable" });
});
