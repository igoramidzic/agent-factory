// @vitest-environment jsdom
import { type Draft, type Publication, type PublicationAction } from "@af/core/api-contract";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { PublicationButton, publishing } from "../src/components/publication";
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
    policy: "policy",
    identity: "Author",
    account: "account",
    repository: "demo/app",
    tree: sha,
    commit: sha,
    diff: "full patch",
    checks: [{ command: "test", base: "passed", outcome: "passed" }],
    reviewer: "Reviewer",
    review: "passed",
    findings: [],
    timing: { prepare: 1, verify: 2, review: 3 },
  },
};
const user = () => userEvent.setup();
const button = (name: string) => screen.getByRole("button", { name });
function show(action?: Publication, overrides: Partial<Draft> = {}) {
  const publication = vi.fn(async (_id: string, _body: PublicationAction) => ({
    baseBranch: "main",
    baseSha: sha,
    branch: null,
    files: [],
  }));
  const page = renderPage(
    <PublicationButton
      draft={{ ...draft, publication: action, ...overrides }}
      hasChanges
      busy={false}
    />,
    { client: { publication } },
  );
  return { publication, ...page };
}
it("prepares the exact public text privately and surfaces failures", async () => {
  const u = user();
  const { publication } = show();
  await u.click(button("Publish"));
  const branch = screen.getByLabelText<HTMLInputElement>("Source branch").value;
  expect(branch).toMatch(/^agent-factory\/[a-f0-9-]{12}$/);
  expect(branch).not.toContain(id.slice(0, 12));
  await u.type(screen.getByLabelText("Commit message"), "Commit");
  await u.type(screen.getByLabelText("Draft pull request title"), "Title");
  await u.type(screen.getByLabelText("Public description"), "Body");
  publication.mockRejectedValueOnce(new Error("Review the destination"));
  await u.click(button("Run checks and review"));
  await screen.findByText(/Review the destination/);
  expect(publication).toHaveBeenCalledWith(id, {
    action: "prepare",
    requestId: expect.any(String) as string,
    revision,
    branch,
    message: "Commit",
    request: { title: "Title", body: "Body" },
  });
});
it("requires explicit confirmation on each opening and cancels without submitting a write", async () => {
  const u = user();
  const { publication } = show(ready);
  await u.click(button("Publish"));
  screen.getByText("full patch");
  screen.getByText("Public description");
  expect(button("Confirm publication").hasAttribute("disabled")).toBe(true);
  await u.click(screen.getByRole("checkbox"));
  await u.keyboard("{Escape}");
  expect(publication).not.toHaveBeenCalled();
  await u.click(button("Publish"));
  expect(button("Confirm publication").hasAttribute("disabled")).toBe(true);
  await u.click(button("Cancel preview"));
  await waitFor(() =>
    expect(publication).toHaveBeenCalledWith(
      id,
      expect.objectContaining({ action: "stop", id: ready.id }),
    ),
  );
  await u.click(button("Edit public text and recheck"));
  expect(screen.getByLabelText<HTMLInputElement>("Commit message").value).toBe("Public commit");
  expect(screen.queryByText("Confirm publication")).toBeNull();
});
it.each(["ready", "missing", "uncertain", "pushing"] as const)(
  "offers only the corresponding %s action",
  async (phase) => {
    const u = user();
    const a = { ...ready, phase, pushed: phase === "missing", issue: "Check activity" };
    const { publication } = show(a);
    const active = publishing(a);
    await u.click(button(active ? "Publishing" : phase === "ready" ? "Publish" : "Recovery"));
    screen.getByText("Check activity");
    const action =
      phase === "ready"
        ? "confirm"
        : phase === "missing"
          ? "finish"
          : phase === "uncertain"
            ? "reconcile"
            : "stop";
    if (action === "confirm" || action === "finish") {
      await u.click(screen.getByRole("checkbox"));
      await u.click(button(action === "confirm" ? "Confirm publication" : "Finish draft request"));
    } else {
      expect(screen.queryByRole("checkbox")).toBeNull();
      await u.click(button(action === "reconcile" ? "Check remote again" : "Stop publication"));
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
  await user().click(button("Publish"));
  expect(screen.queryByRole("checkbox")).toBeNull();
});
