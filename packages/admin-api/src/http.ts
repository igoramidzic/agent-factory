/** What the routes have in common. */

import type { FastifyRequest } from "fastify";
import { z } from "zod";

/** Who asks, where people sign in. On one machine nobody does. */
export type Who = (request: FastifyRequest) => { id: string; name: string };

/** The caller asked for something that is not there. */
export class NotFound extends Error {}
/** The caller asked for something that cannot be done now, and is told why. */
export class Refused extends Error {}
/** Something else did not do what was asked of it. */
export class Failed extends Error {
  constructor(
    message: string,
    /** What it said, for the log. */
    readonly said: string,
  ) {
    super(message);
  }
}

/** Rows on one page of a list. */
export const PAGE = 50;

const empty = (value: unknown) => (value === "" ? undefined : value);
export const text = z.preprocess(empty, z.string().trim().max(200).optional());
export const oneOf = <const T extends readonly [string, ...string[]]>(values: T) =>
  z.preprocess(empty, z.enum(values).optional());
export const skip = z.preprocess(empty, z.coerce.number().int().min(0).max(1e6).default(0));

/** One page of a list, and how long the whole list is. */
export interface Listed<T> {
  total: number;
  rows: T[];
}

/** The same from rows that each say how long the whole list is. */
export const listOf = <T extends { total: number }>(rows: T[]): Listed<Omit<T, "total">> => ({
  total: rows[0]?.total ?? 0,
  rows: rows.map(({ total: _, ...row }) => row),
});

/** A pattern for each word of a text, all of which have to be in a column. */
export const patterns = (value: string | undefined) =>
  (value ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => `%${word.replace(/[\\%_]/g, "\\$&")}%`);
