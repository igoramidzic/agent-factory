import { expect, it } from "vitest";
import { markNote } from "../src/pipeline/pr-body";
import type { ReviewThread, ThreadNote } from "../src/ports/scm";
import { pendingFeedback } from "../src/review/feedback";

const note = (id: number, author = "pat", body = "Fix this", system = false): ThreadNote => ({
  id,
  author,
  body,
  system,
});
const thread = (...notes: ThreadNote[]): ReviewThread => ({
  id: String(notes[0]?.id),
  resolved: false,
  resolvable: true,
  notes,
  position: null,
});

it("keeps only unanswered feedback, including standalone notes and replies to factory questions", () => {
  const threads = [
    thread(note(2)),
    thread(note(4), note(5, "ADA")),
    thread(note(6, "bot", markNote("Updated"))),
    thread(note(7, "", "unknown")),
    thread(note(8, "pat", "   ")),
    { ...thread(note(9)), resolved: true },
    thread(
      note(10, "bot", markNote("Which one?")),
      note(11, "kai"),
      note(12, "gitlab", "pushed", true),
    ),
    { ...thread(note(13)), resolvable: false },
    thread(note(14, "Factory")),
  ];
  expect(pendingFeedback(threads, ["ada", "factory"], 2).map((n) => n.id)).toEqual([11, 13]);
});

it("batches threads without losing the older requests behind a high note id", () => {
  const threads = Array.from({ length: 31 }, (_, i) => thread(note(31 - i)));
  const batch = pendingFeedback(threads, [], 0);
  expect(batch).toHaveLength(30);
  expect(pendingFeedback(threads, [], batch.at(-1)!.id)).toEqual([note(31)]);
});

const clean = `### 🔄 Re-Review Summary
All previous findings are **resolved** (or rendered obsolete by feature removal),
and no new correctness or security regressions were introduced.

### 🛠 Code Review & Finding Resolutions
All previous correctness findings resolved. Code is logically sound.
- **Robust caching:** Storage access is safely wrapped in try-catch blocks.`;
const mixed = `### 🔄 Re-Review Summary
- [RESOLVED] Issue: The size limit issue is resolved.
- [NEW] Issue: The error message is unreachable.
  Actionable Fix: Remove the redundant condition.`;
const report = (id: number, body: string, author = "reviewer") => ({
  ...thread(note(id, author, body)),
  resolvable: false,
});

it("ignores repeated clean re-reviews and superseded standalone reports regardless of order", () => {
  expect(pendingFeedback([report(4, clean), report(1, mixed), report(3, clean)], [], 0)).toEqual(
    [],
  );
});

it("keeps other reviewers, ordinary comments, open discussions and later findings", () => {
  const threads = [
    report(1, mixed, "other"),
    report(2, "Add a retry test"),
    thread(note(3, "reviewer", mixed)),
    report(4, clean),
    report(5, mixed),
  ];
  expect(pendingFeedback(threads, [], 0).map((n) => n.id)).toEqual([1, 2, 3, 5]);
});

it.each(["[NEW] Issue: Missing test", "Actionable Fix: Add coverage", "Please add coverage."])(
  "keeps requests even after a positive summary: %s",
  (request) => {
    expect(pendingFeedback([report(1, clean + "\n" + request)], [], 0)).toHaveLength(1);
  },
);

const initial = `### 🛠 Code Review
No critical correctness issues found. Code is logically sound.

### 🔒 Security Review
No security vulnerabilities or secret leaks detected.

### 🧪 Conformance to Tests
Test coverage and standards are fully compliant.`;
const footer = `
---
*ID: \`123abc\`*
*Need help or have feedback? Contact support@example.com*`;

it.each([
  initial + footer,
  clean + footer,
  "### Re-Review Summary\n- **[RESOLVED]** Issue: Missing test." + footer,
  "[RESOLVED] Issue: Missing test.",
])("skips standalone clean and resolved notifications: %s", (body) => {
  expect(pendingFeedback([report(1, body)], [], 0)).toEqual([]);
});

it("clears earlier code reviews only on an explicit all-clear from that reviewer", () => {
  const earlier = report(1, "### 🛠 Code Review\n[NEW] Issue: Missing test.");
  const resolved = report(2, "### Re-Review Summary\n[RESOLVED] Issue: Size limit.");
  expect(pendingFeedback([resolved, earlier], [], 0)).toEqual(earlier.notes);
  expect(pendingFeedback([report(3, clean + footer), earlier], [], 0)).toEqual([]);
});

it.each([
  initial.replace("fully compliant", "missing regression tests"),
  initial + "\nAdd coverage." + footer,
  initial + footer + "\nPlease check this.",
  "### Re-Review Summary\n[RESOLVED] Issue: Size limit.\nAdd coverage.",
  "[RESOLVED] Issue: Size limit.\n[OPEN] Issue: Missing test.",
  "No issues here. Can you check the other file?",
])("preserves actionable or ambiguous feedback: %s", (body) => {
  expect(pendingFeedback([report(1, body)], [], 0)).toHaveLength(1);
});

it("ignores a clean report with a linked support address alongside a real request", () => {
  const linked = footer.replace(
    "support@example.com",
    "[support@example.com](mailto:support@example.com)",
  );
  const request = report(2, "Please check the deployment.");
  expect(pendingFeedback([report(1, initial + linked), request], [], 0)).toEqual(request.notes);
});
