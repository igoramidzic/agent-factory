import { describe, expect, it } from "vitest";
import { commentLine, commentText, findingNote, reviewMark, summaryNote } from "../src/notes";

describe("what a review posts", () => {
  it.each([
    ["mentions nobody", "Ask @sam or @acme/leads", "Ask `@sam` or `@acme/leads`"],
    ["links nowhere", "[here](https://evil.test/?q=1)", "[here] (`https://evil.test/?q=1`)"],
    ["loads nothing", "![x[y]z](//evil.test/a.png)", "![x[y]z] (//evil.test/a.png)"],
    ["defines no link", "> [a]: //evil.test", "> [a] : //evil.test"],
    ["holds no HTML", "a <img src=x> b", "a &lt;img src=x> b"],
    ["touches no other issue", "See #12 and acme/app!3", "See `#12` and `acme/app!3`"],
    ["runs no command", "Fine.\n/merge\n  /approve", "Fine.\n\\/merge\n  \\/approve"],
    ["keeps code", "`a<b>` and ``x`<i>`y``", "`a<b>` and ``x`<i>`y``"],
    ["pairs backticks per line", "a ` b\n`<img src=x>` c", "a ' b\n`<img src=x>` c"],
    ["takes no uneven code", "``<img src=x>`", "''&lt;img src=x>'"],
    ["takes no escaped code", "\\`<img src=x>`", "\\'&lt;img src=x>'"],
    ["reads code as a host does", "`<a>``<b>`", "`<a>``<b>`"],
    ["keeps pieces of code apart", "@sam`x`", "`@sam` `x`"],
    ["drops hidden characters", "a\u200bb\u202ec", "abc"],
    ["names no language", "```suggestion\nx < 1\n```", "```\nx < 1\n```"],
    ["ends a block", "```js\na()", "```\na()\n```"],
    ["opens no block in a list", "- ```\n<img src=x>", "&lt;img src=x>"],
    ["runs no command in a block", "~~~\n/close\n~~~", "~~~\n…\n~~~"],
    ["leaves out credentials", "It logs password = 'hunter22'", "It logs [left out]'"],
  ])("%s", (_, text, posted) => {
    expect(commentText(text, 500)).toBe(posted);
  });

  it("is cut between words", () => {
    expect(commentText("one two three", 9)).toBe("one two …");
    expect(commentText("one\ntwo\nthree", 7)).toBe("one\ntwo");
    expect(commentText("one\ntwo\nthree", 9)).toBe("one\ntwo\n…");
    expect(commentLine("## Fails\n for `<T>` and @sam", 100)).toBe("Fails for `<T>` and `@sam`");
    expect(commentLine("abcdef", 4)).toBe("abc…");
  });

  const posted = {
    id: "0b2ff6a2-7b34-4f1c-9d53-8c0d5a3b8f11",
    severity: "high" as const,
    title: "A payment of zero is charged",
    problem: "It passes the guard.",
    fix: "Keep `<=`.",
    path: "src/pay.ts",
    line: 3,
    replacement: { from: 2, to: 5, text: "a ``` b" },
  };

  it("offers a change the way each host takes it, and marks the comment as its own", () => {
    const gitlab = findingNote("gitlab", posted);
    expect(gitlab).toContain("**A payment of zero is charged** · high\n\nIt passes the guard.");
    expect(gitlab).toContain("````suggestion:-1+2\na ``` b\n````");
    expect(findingNote("github", posted)).toContain("````suggestion\na ``` b\n````");
    expect(reviewMark(gitlab)).toBe(posted.id);
    const unplaced = findingNote("gitlab", posted, { unplaced: true });
    expect(unplaced).toContain("In `src/pay.ts:3`");
    expect(unplaced).not.toContain("suggestion");
    const removal = { ...posted, replacement: { from: 3, to: 3, text: "" } };
    expect(findingNote("github", removal)).toContain("```suggestion\n```");
  });

  it("shows a path as it is named, and never lets it act", () => {
    const path = "x`\n/approve\ny` @all [a](//evil.test) .lock";
    const shown = "`x /approve y @all [a](//evil.test) .lock`";
    const note = summaryNote({
      sha: "a".repeat(40),
      overview: "Fine.",
      open: [{ ...posted, path, url: "https://gitlab.test/x#note_1" }],
      fixed: 0,
      omitted: [
        { path, why: "protected" },
        { path: "keys/glpat-abcdefghij.txt", why: "protected" },
      ],
      partial: false,
    });
    expect(note).toContain(`Not reviewed: ${shown}, \`keys/[left out].txt\``);
    expect(note).toContain("in [`x /approve y @all [a](//evil.test) .lock:3`](https://gitlab.test");
    expect(findingNote("gitlab", { ...posted, path }, { unplaced: true })).toContain(
      "In `x /approve y @all [a](//evil.test) .lock:3`",
    );
    expect(note).not.toMatch(/^\s*\/approve/m);
  });

  it("sums up where the review stands", () => {
    const note = summaryNote({
      sha: "a".repeat(40),
      overview: "Retries failed charges.",
      open: [
        { ...posted, url: "https://gitlab.test/x#note_1" },
        { ...posted, title: "Another" },
      ],
      fixed: 1,
      omitted: [
        ...Array.from({ length: 14 }, (_, i) => ({ path: `f${i}.lock`, why: "kind" as const })),
        { path: "src/data.ts", why: "size" },
      ],
      partial: true,
    });
    expect(note).toContain("2 open findings:");
    expect(note).toContain(
      "- **high** · A payment of zero is charged in [`src/pay.ts:3`](https://gitlab.test/x#note_1)",
    );
    expect(note).toContain("1 finding fixed so far.");
    expect(note).toContain("and 2 more files (generated or binary), `src/data.ts` (too large).");
    expect(note).toContain("more files than could be listed");
    expect(note).toContain("Reviewed at aaaaaaaa.");
    expect(reviewMark(note)).toBe("summary");
    const clean = {
      sha: "a".repeat(40),
      overview: "Fine.",
      open: [],
      fixed: 0,
      omitted: [],
      partial: false,
    };
    expect(summaryNote(clean)).toContain("No open findings.");
  });
});
