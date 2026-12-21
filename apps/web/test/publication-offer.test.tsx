// @vitest-environment jsdom
import type { AgentFactoryClient } from "@af/client/browser";
import type { Draft, EventDto, PublicationOffer, TaskChanges } from "@af/core/api-contract";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const sha = "a".repeat(40);
const revision = crypto.randomUUID();
const task = taskDetail({
  status: "completed",
  workflow: "conversation",
  turns: 2,
  repo: "app",
  tla: "DEV",
});
const draft: Draft = {
  id: task.id,
  publishable: true,
  base: { provider: "github", ref: "main", sha },
  headSha: sha,
  history: [],
  checks: [],
  partial: null,
  latest: [],
  current: {
    id: revision,
    digest: "digest",
    turn: 2,
    action: "edit",
    createdAt: "today",
    completedAt: "today",
    parent: null,
  },
};
const offer: PublicationOffer = {
  revision,
  digest: "digest",
  message: "Rename the auth flag",
  request: { title: "Rename the auth flag in sign-in", body: "Renames the flag. Tests pass." },
};
const changes: TaskChanges = {
  baseBranch: "main",
  baseSha: sha,
  branch: null,
  draft,
  files: [
    {
      path: "auth.ts",
      oldPath: null,
      status: "modified",
      binary: false,
      additions: 1,
      deletions: 1,
      diff: "@@ -1 +1 @@\n-old\n+new",
    },
  ],
};
const event = (
  seq: number,
  type: EventDto["type"],
  payload: Record<string, unknown>,
): EventDto => ({
  taskId: task.id,
  seq,
  type,
  createdAt: task.createdAt,
  payload,
});
const finished = (turn: number, extra: Record<string, unknown> = {}) =>
  event(turn * 10, "task.completed", {
    turn,
    messageId: "m" + turn,
    summary: "Renamed the flag.",
    usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
    ...extra,
  });

afterEach(() => vi.unstubAllGlobals());
function open(events: EventDto[], client: Partial<AgentFactoryClient> = {}) {
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media.includes("min-width"),
    addEventListener() {},
    removeEventListener() {},
  }));
  return renderPage(<TaskPage />, {
    path: "/c/:id",
    route: `/c/${task.id}`,
    client: {
      getTask: async () => task,
      listEvents: async () => ({ events }),
      async *streamEvents() {
        yield* [];
      },
      taskChanges: async () => changes,
      ...client,
    },
  });
}
const saved = event(5, "draft", { phase: "saved", turn: 2, messageId: "m2", revision });

it("offers the agent's pull request under its answer and in the details, never in the header", async () => {
  const user = userEvent.setup();
  const publication = vi.fn<AgentFactoryClient["publication"]>().mockResolvedValue(changes);
  open([saved, finished(1), finished(2, { publicationOffer: offer })], { publication });
  const inline = within(await screen.findByRole("group", { name: "Publish" }));
  inline.getByText(/Rename the auth flag in sign-in · Open a draft pull request/);
  const details = within(screen.getByRole("region", { name: "Changes" }));
  details.getByRole("button", { name: "Create PR" });
  expect(
    within(screen.getByRole("banner")).queryByRole("button", { name: /Publish|Create PR/ }),
  ).toBeNull();

  await user.click(inline.getByRole("button", { name: "Create PR" }));
  await waitFor(() =>
    expect(publication).toHaveBeenCalledWith(
      task.id,
      expect.objectContaining({
        action: "prepare",
        revision,
        message: offer.message,
        request: offer.request,
      }),
    ),
  );
});

it("keeps the offer to the turn and draft it describes", async () => {
  // An earlier turn's offer stays out of the conversation. The details still publish.
  const earlier = open([saved, finished(1, { publicationOffer: offer }), finished(2)]);
  await screen.findByRole("region", { name: "Changes" });
  expect(screen.queryByRole("group", { name: "Publish" })).toBeNull();
  earlier.unmount();

  // So does an offer for content the draft no longer holds.
  open([saved, finished(1), finished(2, { publicationOffer: { ...offer, digest: "older" } })]);
  await screen.findByRole("region", { name: "Changes" });
  expect(screen.queryByRole("group", { name: "Publish" })).toBeNull();
});
