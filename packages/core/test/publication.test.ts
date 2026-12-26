import { expect, it, vi } from "vitest";
import {
  content,
  publishDraft,
  type Publication,
  type PublicationClaim,
  type PublicationUpdate,
} from "../src";

const sha = "a".repeat(40);
const base = { provider: "github" as const, ref: "main", sha };
const draft = content(base, crypto.randomUUID(), [
  { path: "a.ts", before: "one\n", after: "two\n", mode: "100644" },
]);
const action: Publication = {
  id: crypto.randomUUID(),
  taskId: crypto.randomUUID(),
  actor: "dev",
  phase: "queued",
  base,
  revision: draft.id,
  digest: draft.digest,
  branch: "topic",
  target: "main",
  targetHead: sha,
  sourceHead: null,
  commit: "b".repeat(40),
  approval: crypto.randomUUID(),
  repository: "org/repo",
  message: "Update",
  request: { title: "Update", body: "Body" },
  pushed: false,
  attempted: false,
  createdAt: "2026-12-26T00:00:00Z",
  updatedAt: "2026-12-26T00:00:00Z",
};

it("tells the operator what stopped it, without credentials, and the person only the step", async () => {
  const authorize = vi.fn(async () =>
    Promise.reject(new Error("Cannot inspect remote: fatal: not found\ntoken=abc123")),
  );
  const update = vi.fn(async (_change: PublicationUpdate) => true);
  const warn = vi.fn();
  const claim = {
    lease: "lease",
    action: { ...action, phase: "preparing", commit: null, approval: null },
    repo: { slug: "org/repo", readOnly: false },
    draft,
  } as unknown as PublicationClaim;
  await publishDraft({ authorize, update, warn }, claim, new AbortController().signal);
  expect(update).toHaveBeenLastCalledWith({ phase: "halt", issue: "access" });
  expect(warn).toHaveBeenCalledExactlyOnceWith(
    `Publishing for chat ${action.taskId} stopped (access): Cannot inspect remote: fatal: not found\n[redacted]`,
  );
});
