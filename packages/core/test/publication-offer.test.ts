import { describe, expect, it } from "vitest";
import { draftOffer } from "../src/agent/pi/publication-offer";
import type { DraftContent } from "../src/pipeline/drafts";

const draft = { id: crypto.randomUUID(), digest: "digest" } as DraftContent;
const text = {
  message: "Rename the auth flag",
  title: "Rename the auth flag",
  body: "Renames the flag.\n\nTests pass.",
};

describe("draftOffer", () => {
  it("binds the public text to the draft's revision and content", () => {
    expect(draftOffer(draft, { ...text, message: "Rename the auth flag\n\nDetails" })).toEqual({
      offer: {
        revision: draft.id,
        digest: draft.digest,
        message: "Rename the auth flag",
        request: { title: text.title, body: text.body },
      },
    });
  });

  it.each([
    ["a mention", { body: "Thanks @maintainers" }],
    ["a mention in the title", { title: "Ask @team" }],
    ["a slash command", { body: "/approve" }],
    ["a credential", { body: "token = ghp_abcdefghijklmnopqrstuvwxyz" }],
  ])("refuses %s so the model can correct it", (_, change) => {
    expect(draftOffer(draft, { ...text, ...change })).toEqual({
      error: expect.stringContaining("@mentions") as string,
    });
  });

  it.each([
    ["missing fields", { message: "Only a message" }],
    ["an empty title", { ...text, title: " " }],
    ["a long description", { ...text, body: "x".repeat(4001) }],
    ["extra fields", { ...text, revision: crypto.randomUUID() }],
    ["hidden characters", { ...text, message: "Rename\u200b flag" }],
    ["a hidden character in the description", { ...text, body: "Rename\u200b flag" }],
  ])("refuses %s", (_, args) => {
    expect(draftOffer(draft, args)).toHaveProperty("error");
  });
});
