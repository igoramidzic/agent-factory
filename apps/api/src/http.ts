/** What every route needs: who is asking, what they sent, and how often they may ask. */

import type { Principal } from "@af/core";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { HttpError } from "./errors";

const principals = new WeakMap<FastifyRequest, Principal>();

/** Called once per request, before its route runs. */
export function setPrincipal(request: FastifyRequest, principal: Principal): void {
  principals.set(request, principal);
}

export function principalOf(request: FastifyRequest): Principal {
  const principal = principals.get(request);
  if (!principal) throw new HttpError(401, "unauthorized", "Missing or invalid API token.");
  return principal;
}

export const userOf = (request: FastifyRequest): string => principalOf(request).userId;

export const idParams = z.object({ id: z.uuid() });

/** Answers 400 with everything that is wrong with the value. */
export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const message = result.error.issues
    .map((issue) => (issue.path.length ? `${issue.path.join(".")}: ` : "") + issue.message)
    .join("; ");
  throw new HttpError(400, "invalid_request", message);
}

/** At most `limit` takes per key in each window. In memory: one API process, coarse on purpose. */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly refusal: string,
  ) {}

  /** Answers 429 once the key has used up its window. */
  take(key: string): void {
    const now = Date.now();
    if (this.hits.size > 10_000) {
      for (const [entry, hit] of this.hits) if (hit.resetAt <= now) this.hits.delete(entry);
    }
    const hit = this.hits.get(key);
    if (!hit || hit.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return;
    }
    hit.count += 1;
    if (hit.count > this.limit) throw new HttpError(429, "rate_limited", this.refusal);
  }
}
