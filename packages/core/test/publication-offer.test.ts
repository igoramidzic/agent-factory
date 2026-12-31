import { describe, expect, it } from "vitest";
import { draftOffer, publicationTarget } from "../src/agent/publication-offer";
import type { OpenPlace } from "../src/agent/repository";
import type { DraftContent } from "../src/pipeline/drafts";
import { mentionsInMarkdown } from "../src/public-text";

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
    ["a package in the title", { title: "Update @acme/money" }],
    ["a package in the commit message", { message: "Update @acme/money" }],
    ["a package that stands free", { body: "Updates @acme/money." }],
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

describe("mentionsInMarkdown", () => {
  it.each([
    ["a package as code", "Updates `@acme/money` to 2."],
    ["several on a line", "Updates `@acme/money` and ``@types/node``."],
    ["code of several lines", 'It does this:\n\n```js\nimport "@acme/money";\n```\n\nDone.'],
    ["the mark of a publication", "Uses `@acme/money`.\n\n<!-- publication 1a2b-3c -->"],
    ["an address", "Mail me at sam@example.com"],
  ])("lets %s be", (_, text) => expect(mentionsInMarkdown(text)).toBe(false));

  it.each([
    ["a name", "Thanks @sam"],
    ["a name beside code", "Thanks @sam for `@acme/money`"],
    ["a name after code of several lines", "```\ncode\n```\n@sam"],
    ["code that never ends", "Uses `@sam and more"],
    ["code of several lines that never ends", "```\n@sam"],
    ["marks that pair across lines", "One ` here\nand ` @sam ` there"],
    ["marks that are escaped", "Uses \\`@sam\\`"],
    ["marks inside HTML", "<div>`@sam`</div>"],
    ["marks beside another comment", "<!-- hidden --> `@sam`"],
    ["a shorter end of longer code", "````\n```\n````\n@sam"],
  ])("finds %s", (_, text) => expect(mentionsInMarkdown(text)).toBe(true));
});

describe("publicationTarget", () => {
  const at = (
    provider: "github" | "gitlab" | "git",
    ref: string,
    published?: NonNullable<OpenPlace["drafts"]>["published"],
  ) =>
    publicationTarget({
      revision: { provider, ref, sha: "a".repeat(40) },
      drafts: { published },
    } as OpenPlace);

  it("is a request of its own into the branch that the chat works on", () => {
    expect(at("gitlab", "discount-codes")).toMatch(
      /^a new merge request of its own, from a new branch into "discount-codes"/,
    );
    expect(at("github", "main")).toMatch(/^a new pull request of its own/);
    expect(at("git", "main")).toContain("opens no request");
    expect(at("gitlab", "a".repeat(40))).toContain("nowhere");
  });

  it("is the chat's own branch once there is one", () => {
    const published = { branch: "work/1", target: "main" };
    const link = { number: 5, url: "https://host.test/5" };
    expect(at("gitlab", "work/1", { ...published, link })).toBe(
      'another commit on the merge request #5, https://host.test/5, from the branch "work/1" into "main"',
    );
    expect(at("git", "work/1", published)).toBe('another commit on the branch "work/1"');
  });
});
