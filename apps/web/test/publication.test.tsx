// @vitest-environment jsdom
import type { AgentFactoryClient } from "@af/client/browser";
import {
  type Draft,
  type Publication,
  type PublicationAction,
  type PublicationOffer,
  type ShownPublication,
  type TaskChanges,
} from "@af/core/api-contract";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { PublishButton } from "../src/components/publication";
import { publishing } from "../src/lib/changes";
import { renderPage } from "./render";

const id = crypto.randomUUID();
const revision = crypto.randomUUID();
const sha = "a".repeat(40);
const base = { provider: "github" as const, ref: "main", sha };
const draft: Draft = {
  id,
  publishable: true,
  base,
  headSha: sha,
  history: [],
  checks: [],
  partial: null,
  latest: [],
  current: {
    id: revision,
    digest: "hash",
    turn: 1,
    action: "edit",
    createdAt: "today",
    completedAt: "today",
    parent: null,
  },
};
const ready: Publication = {
  id: crypto.randomUUID(),
  taskId: id,
  actor: "alex",
  phase: "ready",
  revision,
  digest: "hash",
  target: "main",
  branch: "change",
  commit: sha,
  pushed: false,
  attempted: false,
  repository: "demo/app",
  base,
  sourceHead: null,
  targetHead: sha,
  approval: crypto.randomUUID(),
  createdAt: "2026-12-19T12:00:00Z",
  updatedAt: "2026-12-19T12:00:00Z",
  message: "Public commit",
  request: { title: "Public title", body: "Public description" },
  evidence: {
    policy: "host-ci-v1",
    identity: "Author",
    account: "account",
    repository: "demo/app",
    tree: sha,
    commit: sha,
    diff: "full patch",
    chatChecks: [],
    checks: [],
    reviewer: "",
    review: "skipped",
    findings: [],
    timing: { prepare: 1, verify: 0, review: 0 },
  },
};
const user = () => userEvent.setup();
const button = (name: string) => screen.getByRole("button", { name });
function show(
  action?: ShownPublication,
  overrides: Partial<Draft> = {},
  offer?: PublicationOffer,
  taskChanges?: AgentFactoryClient["taskChanges"],
) {
  const publication = vi.fn(async (_id: string, _body: PublicationAction) => ({
    baseBranch: "main",
    baseSha: sha,
    branch: null,
    files: [],
  }));
  const onPrompt = vi.fn();
  const page = renderPage(
    <PublishButton
      draft={{ ...draft, publication: action, ...overrides }}
      hasChanges
      onPrompt={onPrompt}
      busy={false}
      offer={offer}
    />,
    { client: { publication, ...(taskChanges && { taskChanges }) } },
  );
  return { publication, onPrompt, ...page };
}
it("submits the exact public text for creation and surfaces failures", async () => {
  const u = user();
  const { publication } = show();
  await u.click(button("More publishing options"));
  await u.click(await screen.findByRole("menuitem", { name: "Edit details first" }));
  const branch = screen.getByLabelText<HTMLInputElement>("Source branch").value;
  expect(branch).toMatch(/^agent-factory\/[a-f0-9-]{12}$/);
  expect(branch).not.toContain(id.slice(0, 12));
  await u.type(screen.getByLabelText("Commit message"), "Commit");
  await u.type(screen.getByLabelText("Pull request title"), "Title");
  await u.type(screen.getByLabelText("Public description"), "Body");
  publication.mockRejectedValueOnce(new Error("Review the destination"));
  await u.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Create PR" }));
  await screen.findByText(/Review the destination/);
  expect(publication).toHaveBeenCalledWith(id, {
    action: "prepare",
    createRequest: true,
    requestId: expect.any(String) as string,
    revision,
    branch,
    message: "Commit",
    request: { title: "Title", body: "Body" },
  });
});
it("distinguishes chat command results from checks left to host CI", async () => {
  const u = user();
  const evidence = {
    ...ready.evidence!,
    chatChecks: [
      { command: "test focused", cwd: ".", exitCode: 0 },
      { command: "lint", cwd: "app", exitCode: 1 },
      { command: "build", cwd: ".", exitCode: null, failure: "cancelled" as const },
    ],
  };
  const page = show({ ...ready, evidence });
  await u.click(button("Confirm"));
  screen.getByText("test focused");
  screen.getByText("Exit 0");
  screen.getByText("Exit 1");
  screen.getByText("cancelled");
  screen.getByText(/CI.*after you push/);
  expect(button("Confirm publication").hasAttribute("disabled")).toBe(true);
  page.unmount();
  const none = show({ ...ready, evidence: { ...evidence, chatChecks: [] } });
  await u.click(button("Confirm"));
  screen.getByText("No chat checks for this revision.");
  none.unmount();
  // A publication from before chats ran the checks says nothing about them.
  show({ ...ready, evidence: { ...evidence, chatChecks: undefined } });
  await u.click(button("Confirm"));
  screen.getByText("full patch");
  expect(screen.queryByText("Checks from this chat")).toBeNull();
});
it("requires explicit confirmation on each opening and cancels without submitting a write", async () => {
  const u = user();
  const { publication } = show(ready);
  await u.click(button("Confirm"));
  screen.getByText("full patch");
  screen.getByText("Public description");
  expect(button("Confirm publication").hasAttribute("disabled")).toBe(true);
  await u.click(screen.getByRole("checkbox"));
  await u.keyboard("{Escape}");
  expect(publication).not.toHaveBeenCalled();
  await u.click(button("Confirm"));
  expect(button("Confirm publication").hasAttribute("disabled")).toBe(true);
  await u.click(button("Cancel preview"));
  await waitFor(() =>
    expect(publication).toHaveBeenCalledWith(
      id,
      expect.objectContaining({ action: "stop", id: ready.id }),
    ),
  );
  await u.click(button("Edit public text"));
  expect(screen.getByLabelText<HTMLInputElement>("Commit message").value).toBe("Public commit");
  expect(screen.queryByText("Confirm publication")).toBeNull();
});
it("reads the exact diff before it can be confirmed", async () => {
  const u = user();
  let arrive!: (changes: TaskChanges) => void;
  const read = new Promise<TaskChanges>((resolve) => (arrive = resolve));
  const taskChanges = vi.fn(() => read);
  const bare = { ...ready, evidence: { ...ready.evidence!, diff: null } };
  const { publication } = show(bare, {}, undefined, taskChanges);
  expect(taskChanges).not.toHaveBeenCalled();
  await u.click(button("Confirm"));
  screen.getByText("Loading the diff…");
  await u.click(screen.getByRole("checkbox"));
  expect(button("Confirm publication").hasAttribute("disabled")).toBe(true);
  arrive({
    baseBranch: "main",
    baseSha: sha,
    branch: null,
    files: [],
    draft: { ...draft, publication: ready },
  });
  await screen.findByText("full patch");
  await u.click(button("Confirm publication"));
  await waitFor(() => expect(publication).toHaveBeenCalledOnce());
});
it.each(["ready", "missing", "uncertain", "pushing"] as const)(
  "offers only the corresponding %s action",
  async (phase) => {
    const u = user();
    const a = { ...ready, phase, pushed: phase === "missing", issue: "Check activity" };
    const { publication } = show(a);
    const active = publishing(a);
    await u.click(button(active ? "Publishing" : phase === "ready" ? "Confirm" : "Recovery"));
    screen.getByText("Check activity");
    if (active) {
      expect(screen.queryByRole("button", { name: "Stop publication" })).toBeNull();
      expect(screen.queryByRole("checkbox")).toBeNull();
      return;
    }
    const action = phase === "ready" ? "confirm" : phase === "missing" ? "finish" : "reconcile";
    if (action === "confirm" || action === "finish") {
      await u.click(screen.getByRole("checkbox"));
      await u.click(button(action === "confirm" ? "Confirm publication" : "Finish request"));
    } else {
      expect(screen.queryByRole("checkbox")).toBeNull();
      await u.click(button("Check remote again"));
    }
    await waitFor(() =>
      expect(publication).toHaveBeenCalledWith(id, {
        requestId: expect.any(String) as string,
        id: a.id,
        action,
        ...(action === "confirm" || action === "finish" ? { approval: a.approval } : {}),
      }),
    );
  },
);
it("hides the entry on disabled deployments and never confirms an older revision", async () => {
  const disabled = show(undefined, { publishable: false });
  expect(screen.queryByRole("button")).toBeNull();
  disabled.unmount();
  show({ ...ready, revision: crypto.randomUUID() });
  await user().click(button("Create PR"));
  expect(screen.queryByRole("checkbox")).toBeNull();
});

const offer: PublicationOffer = {
  revision,
  digest: "hash",
  message: "Rename the auth flag",
  request: { title: "Rename the auth flag", body: "Renames the flag. Tests pass." },
};
it("asks in chat before preparing a pull request", async () => {
  const { publication, onPrompt } = show(undefined, {}, offer);
  await user().click(button("Create PR"));
  expect(onPrompt).toHaveBeenCalledWith("Open a pull request with these changes.", revision);
  expect(publication).not.toHaveBeenCalled();
});
it("opens the agent's text for editing first from the menu, and ignores a stale offer", async () => {
  const u = user();
  const { publication, unmount } = show(undefined, {}, offer);
  await u.click(button("More publishing options"));
  await u.click(await screen.findByRole("menuitem", { name: "Edit details first" }));
  expect(screen.getByLabelText<HTMLInputElement>("Commit message").value).toBe(offer.message);
  expect(screen.getByLabelText<HTMLInputElement>("Pull request title").value).toBe(
    offer.request.title,
  );
  expect(screen.getByLabelText<HTMLTextAreaElement>("Public description").value).toBe(
    offer.request.body,
  );
  expect(publication).not.toHaveBeenCalled();
  unmount();

  // An offer for other content opens an empty form instead of preparing it.
  const stale = show(undefined, {}, { ...offer, digest: "other" });
  await u.click(button("More publishing options"));
  await u.click(await screen.findByRole("menuitem", { name: "Edit details first" }));
  expect(screen.getByLabelText<HTMLInputElement>("Commit message").value).toBe("");
  expect(stale.publication).not.toHaveBeenCalled();
});
it("commits to the open request after the first publication, and names each host's step", async () => {
  const u = user();
  const published = {
    ...ready,
    phase: "published" as const,
    link: { number: 7, url: "https://example.org/pr/7" },
  };
  const { publication, onPrompt, unmount } = show(undefined, { published }, offer);
  expect(button("Commit").title).toBe("Push a commit to #7");
  await u.click(button("Commit"));
  expect(onPrompt).toHaveBeenCalledWith(
    "Commit these changes with a clear message and push them.",
    revision,
  );
  expect(publication).not.toHaveBeenCalled();
  unmount();
  const gitlab = show(undefined, { base: { ...base, provider: "gitlab" } });
  await u.click(button("Create MR"));
  expect(gitlab.onPrompt).toHaveBeenCalledWith(
    "Open a merge request with these changes.",
    revision,
  );
  gitlab.unmount();
  const git = show(undefined, { base: { ...base, provider: "git" } });
  await u.click(button("Push branch"));
  expect(git.onPrompt).toHaveBeenCalledWith(
    "Push these changes to a new branch with a clear commit message.",
    revision,
  );
});

it("previews a plain Git push without offering another run of checks or independent review", async () => {
  const u = user();
  const { publication } = show(undefined, { base: { ...base, provider: "git" } });
  await u.click(button("More publishing options"));
  await u.click(await screen.findByRole("menuitem", { name: "Edit details first" }));
  const form = within(screen.getByRole("dialog"));
  expect(form.getByText(/Nothing is sent until you confirm/)).toBeTruthy();
  expect(form.queryByText(/independent review|run checks/i)).toBeNull();
  await u.type(form.getByLabelText("Commit message"), "Update");
  await u.click(form.getByRole("button", { name: "Preview push" }));
  await waitFor(() => expect(publication).toHaveBeenCalledOnce());
  expect(publication.mock.calls[0]?.[1]).toMatchObject({
    action: "prepare",
    message: "Update",
    revision,
  });
  expect(publication.mock.calls[0]?.[1]).not.toHaveProperty("createRequest");
});
