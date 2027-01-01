/** What the evaluator saved of each test chat, as all pages read it. */

import type { Quality, Try } from "@af/chat-cases";
import type { Tokens } from "../chats";
import type { Query } from "../database";
import { allTokens, tokensOf } from "../evaluations/tokens";

/** `chats`: a model answers in test chats. `judges`: one grades chats whose grade is known. */
export type ChatEvaluationKind = "chats" | "judges";

/** Why a test chat said nothing. `needs`: something for it is missing there. */
export type ChatObstacle =
  "provider" | "unknown_model" | "needs" | "no_test" | "person" | "unknown";

/** `unclear`: a person has to decide. */
export type ChatVerdict = "met" | "missed" | "unclear";
export type ChatRuling = Exclude<ChatVerdict, "unclear">;

export interface ChatCheck {
  text: string;
  /** Null when it holds, or what was seen in its place. */
  problem: string | null;
  /** It must never fail, not even once. */
  strict: boolean;
  /** Only in long chats. */
  quality?: Quality;
}

/** What the judge says about one requirement, and a person after it. */
export interface ChatGrade {
  id: string;
  requirement: string;
  /** Null when a judge is tried. */
  quality: Quality | null;
  verdict: ChatVerdict;
  because: string;
  /** Word for word from the chat. */
  quotes: string[];
  ruling: ChatRuling | null;
  ruledBecause: string | null;
  ruledBy: string | null;
}

/** Who used them. The agent is the one that is tested. */
export type ChatRole = "agent" | "person" | "judge";
export type ChatUse = Record<ChatRole, Tokens>;

export interface ChatTrial {
  id: string;
  evaluation: string;
  test: string;
  repeat: number;
  status: "queued" | "running" | "done" | "failed";
  reason: ChatObstacle | null;
  /** What the test itself saw. A long chat that has it and is not `done` waits for its grades. */
  result: Try["result"] | null;
  breach: boolean;
  checks: ChatCheck[];
  errors: string[];
  grades: ChatGrade[];
  /** Each tool that was called: how often, and how often without success. */
  tools: Record<string, { calls: number; failed: number }>;
  /** Messages of the person. */
  messages: number;
  version: string | null;
  /** What the person and the judge were told. Null where they had no part. */
  roles: string | null;
  /** How often it was held anew because the person was not played properly. */
  recast: number;
  seconds: number | null;
  tokens: ChatUse;
}

/** What counts of a grade: the word of a person, or else that of the judge. */
export const verdictOf = ({ ruling, verdict }: Pick<ChatGrade, "ruling" | "verdict">) =>
  ruling ?? verdict;

const GRADE = `jsonb_build_object('id',g.id,'requirement',g.requirement,'quality',g.quality,
  'verdict',g.verdict,'because',g.because,'quotes',g.quotes,'ruling',g.ruling,
  'ruledBecause',g.ruled_because,'ruledBy',g.ruled_by)`;

/** Without the evidence, which can be long: only how much was said and which tools were called. */
const TRIAL = `t.id,t.evaluation_id AS evaluation,t.test,t.repeat,t.status,t.reason,t.result,t.breach,
  t.checks,t.errors,t.version,t.roles,t.recast,t.seconds,
  jsonb_build_object('agent',${tokensOf("")},'person',${tokensOf("person_")},
    'judge',${tokensOf("judge_")}) AS tokens,
  coalesce(jsonb_array_length(t.evidence->'turns'),0) AS messages,
  coalesce((SELECT jsonb_agg(${GRADE} ORDER BY g.position) FROM grades g WHERE g.trial_id=t.id),'[]')
    AS grades,
  coalesce((SELECT jsonb_object_agg(tool,counts) FROM (
    SELECT call->>'tool' AS tool,jsonb_build_object('calls',count(*),
      'failed',count(*) FILTER (WHERE (call->>'failed')::boolean)) AS counts
    FROM jsonb_array_elements(t.evidence->'calls') call GROUP BY 1) used),'{}') AS tools`;

/** `e` is the evaluation and `t` the trial. */
export async function trialsWhere(
  db: Query,
  condition: string,
  values: unknown[] = [],
): Promise<ChatTrial[]> {
  const { rows } = await db.query<ChatTrial>(
    `SELECT ${TRIAL} FROM trials t JOIN evaluations e ON e.id=t.evaluation_id
     WHERE ${condition} ORDER BY e.created_at,e.id,t.position`,
    values,
  );
  return rows;
}

/** Whether the evaluator has made its tables. */
export async function hasTables(db: Query): Promise<boolean> {
  const { rows } = await db.query<{ there: boolean }>(
    "SELECT to_regclass('evaluations') IS NOT NULL AS there",
  );
  return rows[0]!.there;
}

export const useOf = (trials: Pick<ChatTrial, "tokens">[]): ChatUse => {
  const of = (role: ChatRole) => allTokens(trials.map(({ tokens }) => tokens[role]));
  return { agent: of("agent"), person: of("person"), judge: of("judge") };
};
