import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { TaskTitle, titleTransition } from "../src/components/task-title";

it("shows the full title on mount without a cursor or a replay", () => {
  const html = renderToStaticMarkup(<TaskTitle title="Fix retries" className="truncate" />);
  expect(html).toContain("Fix retries");
  expect(html).not.toContain("aria-hidden");
});

it("erases, pauses, then types whole graphemes and finishes even for long names", () => {
  const frame = titleTransition("👩‍💻abc", "é👍🏽xy");
  expect(frame(0)).toBe("👩‍💻abc");
  expect(frame(36)).toBe("👩‍💻");
  expect(frame(75)).toBe("");
  expect(frame(190)).toBe("é👍🏽");
  expect(frame(240)).toBeNull();
  expect(titleTransition("a".repeat(120), "b".repeat(120))(1210)).toBeNull();
});
