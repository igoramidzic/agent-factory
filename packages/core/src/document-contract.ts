/** Documents a chat's agent writes for its requester, shared by the service and its clients. */

import { z } from "zod";

/** `characters` bounds one version. A longer document would not fit a model's reply either. */
export const documentLimits = {
  name: 100,
  title: 120,
  characters: 200_000,
  perChat: 50,
  versions: 200,
};

/** A plain file name with an extension, never a path. It is the document's handle in its chat. */
export const documentNameSchema = z
  .string()
  .trim()
  .max(documentLimits.name)
  .regex(/^[\p{L}\p{N}_][\p{L}\p{N}\p{M} ._()-]*\.[a-zA-Z0-9]{1,10}$/u);
export const documentTitleSchema = z
  .string()
  .trim()
  .min(1)
  .max(documentLimits.title)
  .regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+$/u);

export type DocumentKind = "markdown" | "html" | "svg" | "csv" | "diagram" | "text";
/** How a document is shown, by its extension. Anything unknown is plain text. */
export function documentKind(name: string): DocumentKind {
  switch (name.slice(name.lastIndexOf(".") + 1).toLowerCase()) {
    case "md":
    case "markdown":
      return "markdown";
    case "html":
    case "htm":
      return "html";
    case "svg":
      return "svg";
    case "csv":
      return "csv";
    case "diagram":
      return "diagram";
    default:
      return "text";
  }
}

/** Stands where a section is still to be written, on a line of its own, and says what will go there. */
const PENDING = /^[ \t]*<!--\s*pending:\s*(.*?)\s*-->[ \t]*$/gim;
/** What a comment in a Markdown document says is still to be written there. */
export const pendingSection = (comment: string): string | undefined =>
  [...comment.matchAll(PENDING)][0]?.[1];
/**
 * The sections of a document that are still to be written, in order. Only Markdown has them.
 * A version with any is a draft: it is filled in place, and becomes final with its last one.
 */
export const pendingSections = (name: string, content: string): string[] =>
  documentKind(name) === "markdown" ? [...content.matchAll(PENDING)].map((match) => match[1]!) : [];

/** One version of a document, as activity events name it. */
export const documentRefSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  title: z.string(),
  version: z.int().positive(),
  /** How many of its sections are still to be written. */
  pending: z.int().positive().optional(),
});
export type DocumentRef = z.infer<typeof documentRefSchema>;

/** A document at its latest version. */
export const documentSchema = documentRefSchema.extend({
  characters: z.int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type DocumentDto = z.infer<typeof documentSchema>;
export const documentsSchema = z.array(documentSchema);

/** `version` is the one whose `content` this is. */
export const documentContentSchema = documentRefSchema.extend({
  content: z.string(),
  /** Every version there is, oldest first. */
  versions: z.array(z.object({ version: z.int().positive(), createdAt: z.string() })).min(1),
});
export type DocumentContent = z.infer<typeof documentContentSchema>;
export const documentQuerySchema = z.object({
  version: z.coerce.number().int().positive().max(1_000_000).optional(),
});
