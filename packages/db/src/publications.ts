import { randomUUID } from "node:crypto";
import {
  type AdoptedRequest,
  commitShaSchema,
  content,
  type ExecutionCheckpoint,
  parseState,
  type Publication,
  type PublicationAction,
  type PublicationClaim,
  publicationEventSchema,
  publicationSchema,
  type PublicationUpdate,
  publicationUpdateSchema,
  type Repo,
  StoreError,
  validateContent,
  validatePublicText,
} from "@af/core";
import { type Db, pgCode } from "./db";
import { conflict, draftChecks, type DraftScope, ensureScope, versions } from "./drafts";
import { insertEvent, notifyQueued } from "./events";
import { taskRepo } from "./repositories";
import type { TaskRow } from "./rows";
import { unlocked } from "./tasks";

interface Row {
  receipt: Publication;
  worker_id: string | null;
  read_only_claim: boolean;
  /** Named for the checks that ran before a push in older versions. */
  policy: { repo: Repo };
  reservation: string | null;
}
/** A turn that pushed what it has so far, and goes on once that push has ended. */
export interface PausedTurn {
  turn: number;
  toolCallId: string;
  checkpoint: ExecutionCheckpoint;
}
/** The chat's latest publication of a repository. */
export async function latest(db: Db, { id, repo_id }: DraftScope, published = false) {
  return (
    await db.query<Row>(
      `SELECT * FROM private_publications WHERE task_id=$1 AND policy#>>'{repo,id}'=$2 ${published ? "AND receipt->>'phase'='published'" : ""} ORDER BY seq DESC LIMIT 1`,
      [id, repo_id],
    )
  ).rows[0];
}
/** The last push of this turn that has ended, and where the turn stopped for it. */
export async function pushOf(db: Db, taskId: string, turn: number) {
  const { rows } = await db.query<{ receipt: Publication; resumes: PausedTurn }>(
    `SELECT receipt,resumes FROM private_publications
     WHERE task_id=$1 AND resumes->>'turn'=$2 AND receipt->>'phase'=ANY($3) ORDER BY seq DESC LIMIT 1`,
    [taskId, String(turn), terminal],
  );
  return rows[0];
}
/**
 * Whether the requester has to see what a first push would open. Not when they said to open the
 * request, and never for one more commit or a plain branch.
 */
export async function needsPreview(db: Db, task: TaskRow) {
  const { createRequest, pinnedProvider } = parseState(task.state);
  return !createRequest && pinnedProvider !== "git" && !(await latest(db, task, true));
}
/** Whether the chat itself pushed to this repository. A request it was started on is not that. */
export async function pushedTo(db: Db, taskId: string, repoId: string) {
  const last = await latest(db, { id: taskId, repo_id: repoId }, true);
  return !!last && !last.receipt.adopted;
}
/**
 * The branch a chat last published in a repository, or null while that is private. Without one:
 * in the repository it is recorded in.
 */
export async function publishedBranch(
  db: Db,
  taskId: string,
  repoId?: string,
): Promise<string | null> {
  const { rows } = await db.query<DraftScope>(
    "SELECT id,coalesce($2,repo_id) AS repo_id FROM tasks WHERE id=$1",
    [taskId, repoId ?? null],
  );
  return (rows[0] && (await latest(db, rows[0], true))?.receipt.branch) ?? null;
}

/**
 * Makes an open request the chat's own before it publishes anything. From here on a
 * publication is another commit on that request, as after one the chat opened itself.
 */
export async function adoptRequest(
  db: Db,
  task: Pick<TaskRow, "id" | "requester_id" | "state">,
  repo: Repo,
  { repository, target, targetHead, link }: AdoptedRequest,
) {
  const { baseBranch, baseSha } = parseState(task.state);
  const now = new Date().toISOString();
  const receipt = publicationSchema.parse({
    id: randomUUID(),
    taskId: task.id,
    actor: task.requester_id,
    base: { provider: repo.scmProvider, ref: baseBranch, sha: baseSha },
    // No draft has this ID: the chat changed nothing yet.
    revision: randomUUID(),
    digest: "",
    branch: baseBranch,
    target,
    targetHead,
    sourceHead: baseSha,
    commit: baseSha,
    repository,
    link,
    message: "",
    phase: "published",
    adopted: true,
    createdAt: now,
    updatedAt: now,
    pushed: true,
    attempted: false,
  });
  await db.query(
    "INSERT INTO private_publications(id,task_id,receipt,policy,previous_status) VALUES($1,$2,$3,$4,'completed')",
    [receipt.id, task.id, receipt, { repo }],
  );
}
function fail(issue: string): never {
  throw new StoreError("conflict", issue);
}
/** A draft can be made wherever the requester can read. Only here does it matter that they can push. */
const NO_PUSH = "You don’t have push access to this repository, so its changes can’t be published.";
const terminal = ["ready", "published", "blocked", "stopped", "uncertain", "missing"];
const issues = {
  conflict: "The branch or linked request changed, closed or is unsupported. Check both heads.",
  access: "Repository access or write permission is unavailable.",
  policy: "The publishing account changed. Prepare again.",
  incomplete: "The complete change could not be verified. Check the draft size, contents and base.",
  interrupted: "Publication stopped before writing.",
  unknown: "Could not establish the remote outcome. Check again before proceeding.",
};
export class Publications {
  constructor(
    private db: Db,
    private task: TaskRow,
  ) {}
  private async current() {
    const { task, db } = this;
    const { current, partial } = await versions(db, task);
    const repo = await taskRepo(db, task);
    if (partial || !current?.files.length || !repo)
      fail("Resolve any partial edit and save a nonempty draft first.");
    ensureScope(task, repo, current);
    return { draft: validateContent(current.base, current), base: current.base, repo };
  }
  private operation(a: Publication) {
    return a.sourceHead
      ? "commit"
      : a.base.provider === "git"
        ? "push"
        : a.base.provider === "github"
          ? "pull-request"
          : "merge-request";
  }
  /** The push as one step of the work of the turn that asked for it. */
  private step(a: Publication, { toolCallId }: PausedTurn) {
    const finished = terminal.includes(a.phase);
    return insertEvent(this.db, this.task.id, "agent.tool", {
      role: "author",
      messageId: a.answer,
      tool: "offer_publication",
      toolCallId,
      summary: this.operation(a),
      phase: finished ? "finished" : "started",
      ...(finished && {
        durationMs: Math.max(0, Date.now() - Date.parse(a.createdAt)),
        isError: a.phase !== "published",
        ...(a.phase !== "published" && { error: a.issue ?? issues.unknown }),
      }),
    });
  }
  private activity(a: Publication) {
    const operation = this.operation(a);
    return insertEvent(
      this.db,
      this.task.id,
      "publication",
      publicationEventSchema.parse({ ...a, messageId: "publication-" + a.id, operation }),
    );
  }
  private async record(a: Publication) {
    const { db, task } = this;
    a.updatedAt = new Date().toISOString();
    const done = terminal.includes(a.phase);
    const release = done && !["uncertain", "missing"].includes(a.phase);
    await db.query(
      "UPDATE private_publications SET receipt=$2,reservation=CASE WHEN $3 THEN NULL ELSE reservation END,worker_id=CASE WHEN $4 THEN NULL ELSE worker_id END WHERE id=$1",
      [a.id, publicationSchema.parse(a), release, done],
    );
    let paused: PausedTurn | undefined;
    if (done) {
      const { rows } = await db.query<{ previous_status: string; resumes: PausedTurn | null }>(
        `UPDATE tasks t SET publication_id=NULL,status=p.previous_status,locked_by=NULL,lease_expires_at=NULL,cancel_requested=false,finished_at=CASE WHEN p.previous_status='queued' THEN NULL ELSE now() END,queued_at=CASE WHEN p.previous_status='queued' THEN now() ELSE t.queued_at END,updated_at=now()
         FROM private_publications p WHERE t.id=$1 AND t.publication_id=$2 AND p.id=$2 RETURNING p.previous_status,p.resumes`,
        [task.id, a.id],
      );
      if (rows[0]?.previous_status === "queued") paused = rows[0].resumes ?? undefined;
    }
    await this.activity(a);
    if (!paused) return;
    // The turn goes on once. Checking on this push later is about nothing but the push.
    await db.query("UPDATE private_publications SET previous_status='completed' WHERE id=$1", [
      a.id,
    ]);
    await this.step(a, paused);
    await notifyQueued(db);
  }
  private async queue(a: Publication) {
    await this.db.query(
      `UPDATE tasks SET publication_id=$2,status='queued',locked_by=NULL,lease_expires_at=NULL,queued_at=now(),finished_at=NULL,updated_at=now(),cancel_requested=false,attempts=0 WHERE id=$1`,
      [this.task.id, a.id],
    );
    await this.record(a);
    await notifyQueued(this.db);
  }
  /**
   * `confirmed`: the requester asked for the push itself, so it needs no preview.
   * `paused`: the turn that pushes in the middle of its work.
   */
  async submit(input: PublicationAction, confirmed = false, paused?: PausedTurn) {
    const { task, db } = this;
    const seen = await db.query<{ same: boolean }>(
      "SELECT input=$3::jsonb AS same FROM publication_actions WHERE task_id=$1 AND request_id=$2",
      [task.id, input.requestId, input],
    );
    if (seen.rows[0]) {
      if (!seen.rows[0].same) conflict();
      return;
    }
    await db.query("INSERT INTO publication_actions VALUES($1,$2,$3)", [
      task.id,
      input.requestId,
      input,
    ]);
    const last = await latest(db, task);
    if (input.action === "prepare") {
      await unlocked(db, task);
      if (!paused && ["queued", "running"].includes(task.status))
        fail("Wait for the current turn to finish.");
      const { draft, base, repo } = await this.current();
      if (repo.readOnly) fail(NO_PUSH);
      if (input.revision !== draft.id) conflict();
      const previous = (await latest(db, task, true))?.receipt;
      const target = previous?.target ?? base.ref;
      if (commitShaSchema.safeParse(target).success)
        fail("A detached commit has no publication target.");
      if (
        input.branch === target ||
        commitShaSchema.safeParse(input.branch).success ||
        (previous &&
          (previous.branch !== input.branch ||
            previous.commit !== base.sha ||
            base.ref !== previous.branch))
      )
        conflict();
      if (Boolean(input.request) !== (base.provider !== "git" && !previous))
        fail("Supply public text only for a new request.");
      if (input.createRequest && !input.request) conflict();
      const id = randomUUID(),
        now = new Date().toISOString();
      const action: Publication = {
        id,
        taskId: task.id,
        actor: task.requester_id,
        base,
        revision: draft.id,
        digest: draft.digest,
        branch: input.branch,
        target,
        targetHead: previous?.targetHead ?? base.sha,
        sourceHead: previous ? base.sha : null,
        repository: previous?.repository ?? repo.slug,
        link: previous?.link,
        ...(confirmed && { confirmed: true }),
        ...(paused && { answer: "answer-" + paused.turn }),
        message: input.message + "\n\nPublication: " + id,
        ...(input.request && {
          createRequest: input.createRequest,
          request: {
            title: input.request.title.replace(/^(?:(?:draft:|\[draft\]|\(draft\))\s*)+/i, ""),
            body: input.request.body + "\n\n<!-- publication " + id + " -->",
          },
        }),
        phase: "preparing",
        createdAt: now,
        updatedAt: now,
        pushed: false,
        attempted: false,
      };
      if (action.request && !action.request.title) fail("Supply a request title.");
      validatePublicText(action, draft);
      await db.query(
        "INSERT INTO private_publications(id,task_id,receipt,policy,previous_status,resumes) VALUES($1,$2,$3,$4,$5,$6)",
        [id, task.id, action, { repo }, paused ? "queued" : task.status, paused],
      );
      if (paused) await this.step(action, paused);
      return this.queue(action);
    }
    if (!last || last.receipt.id !== input.id) conflict();
    const a = last.receipt;
    if (input.action === "stop") {
      if (task.publication_id || a.phase === "ready") await this.halt(a, "interrupted");
      return;
    }
    if (input.action === "reconcile") {
      if (a.phase === "reconciling") return;
      if (!["missing", "uncertain"].includes(a.phase)) conflict();
      a.phase = "reconciling";
    } else {
      if (!("approval" in input) || input.approval !== a.approval || !a.evidence) conflict();
      // A second tab can send an entirely different HTTP request UUID.
      if (
        (input.action === "confirm" && a.phase !== "ready") ||
        (input.action === "finish" && a.phase !== "missing")
      ) {
        if (!["stopped", "blocked"].includes(a.phase)) return;
        conflict();
      }
      if (["queued", "running"].includes(task.status)) conflict();
      await this.check(last);
      if (input.action === "confirm") {
        await this.reserve(a);
      } else a.phase = "finishing";
    }
    delete a.issue;
    await this.queue(a);
  }
  private async reserve(a: Publication) {
    const db = this.db;
    const key = JSON.stringify([a.base.provider, a.repository, a.branch]);
    const acquired = await db
      .query(
        "UPDATE private_publications SET reservation=$2 WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM private_publications WHERE reservation=$2)",
        [a.id, key],
      )
      .catch((e: unknown) => {
        if (pgCode(e) === "23505") conflict();
        throw e;
      });
    if (!acquired.rowCount) fail("Another publication owns this branch.");
    a.phase = "queued";
  }
  private async check({ receipt }: Row) {
    const { draft, repo } = await this.current();
    if (repo.readOnly) fail(NO_PUSH);
    if (draft.id !== receipt.revision || draft.digest !== receipt.digest) conflict();
    return { repo, draft };
  }
  async claim(worker: string, lease: string): Promise<PublicationClaim | null> {
    const row = (await latest(this.db, this.task))!;
    if (row.receipt.id !== this.task.publication_id) conflict();
    try {
      const { repo, draft } = await this.check(row);
      await this.db.query(
        "UPDATE private_publications SET worker_id=$2,read_only_claim=receipt->>'phase' NOT IN ('queued','finishing') WHERE id=$1",
        [row.receipt.id, worker],
      );
      return {
        repo,
        draft,
        action: row.receipt,
        lease,
        ...(this.task.environment && { environment: this.task.environment }),
      };
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      await this.halt(row.receipt, "access");
      return null;
    }
  }
  async interrupted() {
    const row = (await latest(this.db, this.task))!;
    await this.halt(row.receipt, "interrupted");
  }
  private async halt(a: Publication, issue: keyof typeof issues) {
    a.issue = issues[issue];
    if (a.pushed && a.request && !a.attempted) {
      a.phase = "missing";
      a.issue =
        "Branch pushed. The request is still missing. Check the destination before finishing.";
    } else if (a.pushed || a.phase === "pushing" || a.phase === "reconciling") {
      a.phase = "uncertain";
      a.issue = issues.unknown;
    } else a.phase = issue === "interrupted" ? "stopped" : "blocked";
    await this.record(a);
  }
  async update(worker: string, lease: string, change: PublicationUpdate) {
    const u = publicationUpdateSchema.parse(change);
    const { task, db } = this;
    const row = await latest(db, task);
    if (
      !row ||
      row.worker_id !== worker ||
      row.receipt.id !== task.publication_id ||
      !(
        await db.query(
          `UPDATE tasks SET lease_expires_at=clock_timestamp()+interval '30 seconds' WHERE id=$1 AND status='running' AND locked_by='conversation:box:'||$2 AND lease_expires_at>clock_timestamp() RETURNING id`,
          [task.id, lease],
        )
      ).rowCount
    )
      return false;
    const a = row.receipt;
    if (u.phase === "halt") {
      await this.halt(a, u.issue);
      return true;
    }
    let current;
    try {
      current = await this.check(row);
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      await this.halt(a, "access");
      return false;
    }
    if (u.phase === "heartbeat") return true;
    if (row.read_only_claim && (u.phase === "creating" || u.phase === "pushing")) return false;
    if (u.phase === "verified" && a.phase === "preparing") {
      const e = u.evidence;
      if (a.sourceHead && a.repository !== e.repository) conflict();
      // Only the store can attest to commands run on this exact saved revision.
      // Keep the command output private and separate from the public payload.
      const checks = await draftChecks(this.db, task, a.base.sha, current.draft);
      e.chatChecks = checks
        .filter((check) => check.current)
        .map(({ operation, result }) => ({
          command: operation.command,
          cwd: operation.cwd,
          exitCode: result.exitCode,
          failure: result.failure,
        }));
      a.evidence = e;
      a.repository = e.repository;
      a.commit = e.commit;
      a.phase = "ready";
      a.approval = randomUUID();
      if ((a.createRequest && a.request) || a.confirmed) {
        // Release the preview lease. Only a fresh write claim can push.
        await this.reserve(a);
        await this.queue(a);
        return true;
      }
    } else if (u.phase === "pushing" && a.phase === "queued" && row.reservation)
      a.phase = "pushing";
    else if (u.phase === "pushed" && ["pushing", "reconciling"].includes(a.phase)) {
      a.pushed = true;
      a.phase = "pushed";
    } else if (
      u.phase === "creating" &&
      a.request &&
      a.pushed &&
      !a.attempted &&
      ["pushed", "finishing"].includes(a.phase)
    ) {
      a.attempted = true;
      a.phase = "creating";
    } else if (
      (u.phase === "rejected" && a.phase === "creating") ||
      (u.phase === "absent" && a.phase === "reconciling" && a.attempted)
    ) {
      a.attempted = false;
      await this.halt(a, "unknown");
      return true;
    } else if (
      u.phase === "published" &&
      a.pushed &&
      a.commit &&
      row.reservation &&
      Boolean(u.link) === (a.base.provider !== "git")
    ) {
      if (a.link && (a.link.number !== u.link?.number || a.link.url !== u.link.url)) conflict();
      a.phase = "published";
      a.link = u.link;
      delete a.issue;
      const state = parseState(task.state);
      state.baseSha = a.commit;
      state.baseBranch = a.branch;
      const base = { ...a.base, ref: a.branch, sha: a.commit };
      const next = content(base, randomUUID(), []);
      await db.query(
        `INSERT INTO private_drafts(id,task_id,requester_id,repo_id,slug,base,turn,action,digest,files,completed_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,'published',$8,'[]',clock_timestamp())`,
        [
          next.id,
          task.id,
          task.requester_id,
          task.repo_id,
          row.policy.repo.slug,
          base,
          state.turn,
          next.digest,
        ],
      );
      await db.query("UPDATE tasks SET state=$2 WHERE id=$1", [task.id, state]);
    } else return false;
    await this.record(a);
    return true;
  }
}
