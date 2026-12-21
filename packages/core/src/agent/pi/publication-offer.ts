import { z } from "zod";
import { publicationOfferSchema, type PublicationOffer } from "../../api-contract";
import type { DraftContent } from "../../pipeline/drafts";
import { sensitive } from "../repository";

export const offerName = "offer_publication";

/** What the model sends. The revision and digest come from the draft itself. */
export const offerArguments = z.strictObject({
  message: z.string(),
  title: z.string(),
  body: z.string(),
});

export const offerDescription =
  "Offer the requester a button to publish the current private draft, opening a draft pull or merge request or pushing a commit to the one already open. Call once, alone, after your final edits and checks, only when the requested change is complete and its relevant checks passed, or when the requester asks to publish. Nothing is published by this call: the requester reviews the preview and confirms separately. message: an imperative commit subject under 72 characters. title: a short request title. body: a concise public description of what changed and how it was verified. Public text describes only the change: no private conversation, credentials, internal links, @mentions or slash commands.";

export const offerPolicy =
  "You cannot publish. When the requested change is complete in the draft and its relevant checks pass, or the requester asks to publish, call " +
  offerName +
  " so the requester can publish from a button in the chat. Never offer partial, failing or unverified work. Never claim that anything was published or pushed.";

/** Mirrors the publication checks, so the model can correct the text before
 * the requester ever sees it. The server checks again when preparing. */
export function draftOffer(
  draft: DraftContent,
  args: unknown,
): { offer: PublicationOffer } | { error: string } {
  const input = offerArguments.safeParse(args);
  if (!input.success) return { error: "Send message, title and body as plain text." };
  const { message, title, body } = input.data;
  const parsed = publicationOfferSchema.safeParse({
    revision: draft.id,
    digest: draft.digest,
    message: message.split("\n")[0],
    request: { title, body },
  });
  if (!parsed.success)
    return {
      error:
        "Use a single-line message and title under 180 characters and a description under 4000 characters, without control characters.",
    };
  const offer = parsed.data;
  const text = [offer.message, offer.request.title, offer.request.body];
  if (
    text.some((s) => sensitive.test(s) || /\p{Cf}|\p{Cs}/u.test(s)) ||
    text.some((s) => /(^|[^\w])@[\w-]/m.test(s)) ||
    /^\s*\/\w+/m.test(offer.request.body)
  )
    return {
      error:
        "Remove credentials, hidden characters, @mentions and slash commands from the public text.",
    };
  return { offer };
}
