import { randomUUID } from "node:crypto";
import { listAllEvents } from "@af/client/browser";
import { initialState, type ReviewFix } from "@af/core";
import { ScriptedModel } from "@af/core/testing";
import { hasTestDatabase } from "@af/db/testing";
import { it, expect, vi } from "vitest";
import { sameReviewProject } from "../src/discussion-actions";
import { startConversations } from "../src/conversations";
import { reviewFixture, head, key, link, slug } from "./review-fixture";

it("matches catalog clone addresses only on the authorized GitLab installation", () => {
  const project = "dev/invoices";
  const matches = (slug: string) => sameReviewProject(slug, "https://example.test/gitlab", project);
  for (const name of [
    project,
    "git@example.test:dev/invoices.git",
    "ssh://git@example.test/dev/invoices.git",
    "https://example.test/gitlab/dev/invoices.git",
  ])
    expect(matches(name)).toBe(true);
  for (const name of [
    "git@other.test:dev/invoices.git",
    "https://other.test/gitlab/dev/invoices.git",
    "ssh://git@other.test/dev/invoices.git",
    "https://example.test:8888/gitlab/dev/invoices.git",
    "/tmp/dev/invoices",
    "file:///dev/invoices",
    "dev/other",
  ])
    expect(matches(name)).toBe(false);
});

it.skipIf(!hasTestDatabase).each(["discussions", "job"] as const)(
  "binds selected %s evidence to one authorized edit, outside replay",
  async (kind) => {
    const f = await reviewFixture(undefined, {
      fixes: true,
      discussionActions: true,
      ci: true,
      traces: true,
    });
    const {
      db: { pool, store },
      author: { id: user, client },
      state,
      reader,
    } = f;
    let stop: (() => Promise<void>) | undefined;
    try {
      const { id } = await client.createConversation({
        repo: "ledger",
        prompt: "Earlier work",
        requestId: randomUUID(),
      });
      const pin = (await client.reviewDetail(key)).pin!;
      const base = { provider: "gitlab" as const, sha: head, ref: pin.source };
      const receipt = {
        phase: "published",
        id: randomUUID(),
        taskId: id,
        revision: randomUUID(),
        repository: slug,
        digest: "fixture",
        sourceHead: null,
        targetHead: pin.base,
        message: "Earlier work",
        pushed: true,
        attempted: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        actor: user,
        link: { number: 7, url: link },
        base,
        commit: head,
        branch: pin.source,
        target: pin.target,
      };
      await pool.query("UPDATE tasks SET status='completed',state=$2 WHERE id=$1", [
        id,
        {
          ...initialState(),
          pinnedConversation: true,
          pinnedSlug: slug,
          pinnedProvider: "gitlab",
          baseBranch: pin.source,
          baseSha: head,
        },
      ]);
      await pool.query(
        "INSERT INTO private_publications(id,task_id,receipt,policy,previous_status) VALUES($1,$2,$3,jsonb_build_object('repo',jsonb_build_object('id',(SELECT repo_id FROM tasks WHERE id=$2))),'completed')",
        [receipt.id, id, receipt],
      );
      const detail = await client.reviewDetail(key);
      expect(detail.chat).toMatchObject({ taskId: id, published: true, fixes: true });
      const threads = detail.discussions.threads
        .slice(0, 2)
        .map(({ id, version }) => ({ id, version: version! }));
      expect(threads).toHaveLength(2);
      const input: ReviewFix = {
        taskId: id,
        pin,
        requestId: randomUUID(),
        selection:
          kind === "job"
            ? { kind, pipeline: state.ci.pipelineId, job: state.ci.jobId }
            : { kind, threads },
      };
      await expect(reader.client.fixReview(input)).rejects.toMatchObject({ status: 403 });
      await expect(client.fixReview({ ...input, taskId: randomUUID() })).rejects.toMatchObject({
        status: 403,
      });
      await expect(
        client.fixReview({ ...input, pin: { ...pin, head: "d".repeat(40) } }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        client.fixReview({
          ...input,
          selection: { kind: "discussions", threads: [threads[0]!, threads[0]!] },
        }),
      ).rejects.toMatchObject({ status: 400 });
      state.discussion.changed = true;
      if (kind === "discussions")
        await expect(client.fixReview(input)).rejects.toMatchObject({ status: 409 });
      state.discussion.changed = false;
      // A currently readable MR can still point past our last publication.
      await pool.query(
        "UPDATE private_publications SET receipt = jsonb_set(receipt,'{commit}',to_jsonb($1::text)) WHERE id = $2",
        ["e".repeat(40), receipt.id],
      );
      await expect(client.fixReview(input)).rejects.toMatchObject({ status: 409 });
      expect((await client.getTask(id)).status).toBe("completed");
      await pool.query("UPDATE private_publications SET receipt = $1 WHERE id = $2", [
        receipt,
        receipt.id,
      ]);
      const send = () => client.fixReview(input);
      expect(await Promise.all([send(), send()])).toEqual([{ taskId: id }, { taskId: id }]);
      await expect(client.fixReview({ ...input, requestId: randomUUID() })).rejects.toMatchObject({
        status: 409,
      });
      await expect(
        client.fixReview({ ...input, selection: { kind: "discussions", threads: [threads[1]!] } }),
      ).rejects.toMatchObject({ status: 409 });
      const models = new ScriptedModel((_, req) => {
        if (req.system.startsWith("Classify user intent"))
          return [[{ text: "EDIT" }], [{ text: "Saved changes." }]];
        return [
          [
            {
              tool: "edit_files",
              input: {
                edits: [
                  {
                    action: "create",
                    path: "fix.ts",
                    old_text: null,
                    new_text: "export const amount = 99;",
                  },
                ],
              },
            },
          ],
        ];
      });
      const warn = vi.fn();
      const start = (model = models) =>
        startConversations(store, model, f.env, warn, {
          repositories: f.repositories,
          reviews: f.reviews,
        });
      stop = await start();
      const work = await vi.waitFor(
        async () => {
          const claim = await store.claimWork("runner", 30000, { max: 1, perUser: 1 });
          if (!claim?.execution) throw Error("Waiting for selected edit");
          return claim.execution;
        },
        { timeout: 5000 },
      );
      expect(work.proposal?.files[0]?.path).toBe("fix.ts");
      const prompts = JSON.stringify(models.requests[0]?.messages);
      if (kind === "discussions") {
        expect(prompts).toContain("Check discounts too");
        expect(prompts).toContain("Review discount");
        expect(prompts).not.toMatch(/Review shipping|Review tax/);
      } else expect(prompts).toContain("expected 100 to equal 99");
      expect(prompts).not.toMatch(/private sentinel|DO_NOT_SHARE|sentinel-value|glpat-/);
      expect(JSON.stringify(models.requests[1]?.messages)).not.toMatch(
        /Check discounts|expected 100/,
      );
      await stop();
      stop = undefined;
      await store.executionUpdate(id, "runner", work.lease, { phase: "checkout" });
      await store.executionUpdate(id, "runner", work.lease, { phase: "running", actualSha: head });
      await store.executionUpdate(id, "runner", work.lease, {
        phase: "finish",
        captured: work.proposal?.digest,
        result: {
          actualSha: head,
          exitCode: 0,
          durationMs: 12,
          stdout: "",
          stderr: "",
          truncated: false,
          warm: false,
          timing: {},
        },
      });
      stop = await start();
      await vi.waitFor(async () => expect((await client.getTask(id)).status).toBe("completed"), {
        timeout: 5000,
      });
      expect((await client.taskChanges(id)).files[0]?.path).toBe("fix.ts");
      expect(warn).not.toHaveBeenCalled();
      const events = await listAllEvents(client, id);
      expect(events.filter((e) => e.type === "user.message")).toHaveLength(1);
      expect(JSON.stringify([events, await store.loadTranscript(id)])).not.toMatch(
        /Check discounts|expected 100|DO_NOT_SHARE/,
      );
      expect(f.calls.every((c) => c.method === "GET")).toBe(true);
      await stop();
      stop = undefined;
      await client.fixReview({ ...input, requestId: randomUUID() });
      const selectionPending = async () =>
        (
          await pool.query<{ pending: boolean }>(
            "SELECT state ? 'reviewFix' AS pending FROM tasks WHERE id=$1",
            [id],
          )
        ).rows[0]!.pending;
      expect(await selectionPending()).toBe(true);
      expect((await client.cancel(id)).status).toBe("cancelled");
      expect(await selectionPending()).toBe(false);
      await client.fixReview({ ...input, requestId: randomUUID() });
      // Access can change while the provider is generating a response.
      const interrupted = new ScriptedModel(() => {
        state.access = false;
        return [[{ text: "Stale diagnosis must stay hidden." }]];
      });
      stop = await start(interrupted);
      await vi.waitFor(async () => expect((await client.getTask(id)).status).toBe("failed"), {
        timeout: 5000,
      });
      expect(interrupted.requests.length).toBeGreaterThan(0);
      expect(JSON.stringify(await listAllEvents(client, id))).not.toContain("Stale diagnosis");
      await stop();
      stop = undefined;
      state.access = true;
      await client.fixReview({ ...input, requestId: randomUUID() });
      if (kind === "job") state.ci.log = "Error: changes after submission";
      else state.access = false;
      const requests = models.requests.length;
      stop = await start();
      await vi.waitFor(async () => expect((await client.getTask(id)).status).toBe("failed"), {
        timeout: 5000,
      });
      expect(models.requests).toHaveLength(requests);
      expect((await store.taskDraft(id, user, head)).files[0]?.path).toBe("fix.ts");
    } finally {
      await stop?.();
      await f.close();
    }
  },
  20000,
);
