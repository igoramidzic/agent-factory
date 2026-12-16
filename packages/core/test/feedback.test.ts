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
