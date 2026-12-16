import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Timeline } from "../src/components/timeline";

it("only makes checks with output collapsible", () => {
  const check = { passed: true, failedOnBase: false, durationMs: 10 };
  const html = renderToStaticMarkup(
    <Timeline
      items={[
        {
          kind: "checks",
          at: "2026-12-01",
          seq: 1,
          checks: [
            { ...check, command: "lint", output: "No warnings" },
            { ...check, command: "build", output: undefined },
          ],
        },
      ]}
    />,
  );
  expect(html.match(/<button/g)).toHaveLength(1);
  expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>.*lint.*<\/button>.*build/);
  expect(html).not.toContain("No warnings");
});
