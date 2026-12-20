import type pg from "pg";
import {
  sameReviewPin,
  StoreError,
  type DiscussionReceipt,
  type DiscussionWrite,
  type ReviewPin,
} from "@af/core";
import type { ReviewScope } from "./reviews";

type Row = DiscussionReceipt & {
  pin: ReviewPin;
  version: string;
  existing_notes: number[];
  reply_digest: string | null;
};

const fields = 'request_id AS "requestId",thread,action,status';

export class DiscussionActions {
  constructor(private readonly db: Pick<pg.Pool, "query">) {}

  async pending(user: string, scope: ReviewScope) {
    return (
      await this.db.query<DiscussionReceipt>(
        `SELECT ${fields} FROM discussion_actions WHERE requester_id=$1 AND scope=$2 AND status='uncertain'`,
        [user, scope],
      )
    ).rows;
  }

  async read(user: string, scope: ReviewScope, request: string) {
    return (
      await this.db.query<Row>(
        `SELECT ${fields},pin,version,reply_digest,existing_notes FROM discussion_actions
        WHERE requester_id=$1 AND scope=$2 AND request_id=$3`,
        [user, scope, request],
      )
    ).rows[0];
  }

  async reserve(
    user: string,
    scope: ReviewScope,
    input: DiscussionWrite,
    reply: string | null,
    existing: number[],
  ) {
    const inserted = await this.db.query(
      `INSERT INTO discussion_actions(requester_id,request_id,scope,pin,thread,version,action,reply_digest,existing_notes)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
      [
        user,
        input.requestId,
        scope,
        input.pin,
        input.thread.id,
        input.thread.version,
        input.action,
        reply,
        JSON.stringify(existing),
      ],
    );
    if (inserted.rowCount) return;
    const prior = await this.read(user, scope, input.requestId);
    if (
      !prior ||
      prior.version !== input.thread.version ||
      prior.thread !== input.thread.id ||
      prior.action !== input.action ||
      !sameReviewPin(prior.pin, input.pin) ||
      prior.reply_digest !== reply
    )
      throw new StoreError(
        "conflict",
        "This discussion has another action or has changed. Refresh and check GitLab.",
      );
    return prior;
  }

  async finish(
    user: string,
    scope: ReviewScope,
    request: string,
    status: DiscussionReceipt["status"],
  ) {
    // Never overwrite an outcome a concurrent read has already established.
    return (
      (
        await this.db.query<DiscussionReceipt>(
          `UPDATE discussion_actions SET status=$4,updated_at=clock_timestamp()
        WHERE requester_id=$1 AND scope=$2 AND request_id=$3 AND status='uncertain'
        RETURNING ${fields}`,
          [user, scope, request, status],
        )
      ).rows[0] ?? (await this.read(user, scope, request))!
    );
  }
}
