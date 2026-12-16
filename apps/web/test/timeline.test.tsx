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

it("groups guidance and answers on the requester's side, including shared tasks", () => {
  const at = "2026-12-01";
  const items = [
    { kind: "user", text: "Use **CSV**", automatic: false, steer: true, seq: 1, at },
    { kind: "message", text: "Done", role: "author", seq: 2, at },
    { kind: "answer", text: "Yes", seq: 3, at },
  ] as const;
  const shared = renderToStaticMarkup(<Timeline items={[...items]} requester="Sam" />);
  expect(shared).toMatch(/Sam.*Use <strong>CSV<\/strong>.*Coding agent.*Sam answered.*Yes/);
  expect(shared).not.toContain("You");
  expect(shared.match(/ml-auto grid/g)).toHaveLength(2);
  expect(renderToStaticMarkup(<Timeline items={[...items]} />)).toContain("You answered");
});

it("shows the time above each new minute, sharing the heading for consecutive replies", () => {
  const html = renderToStaticMarkup(
    <Timeline
      items={[
        { kind: "message", role: "author", seq: 1, at: "2026-12-01T12:10:01Z", text: "First" },
        { kind: "message", role: "author", seq: 2, at: "2026-12-01T12:10:58Z", text: "Second" },
        { kind: "message", role: "reviewer", seq: 3, at: "2026-12-01T12:10:59Z", text: "Third" },
        { kind: "message", role: "reviewer", seq: 4, at: "2026-12-01T12:11:00Z", text: "Fourth" },
        { kind: "log", seq: 5, at: "2026-12-01T12:11:03Z", text: "Checks passed" },
      ]}
    />,
  );
  expect(html.match(/<time /g)).toHaveLength(2);
  expect(html.match(/Coding agent/g)).toHaveLength(1);
  expect(html).toMatch(
    /Coding agent.*<time .*First.*Second.*Review agent.*Third.*Review agent.*<time .*Fourth.*Checks passed/,
  );
});

it("starts a fresh agent heading after a requester reply, even in the same minute", () => {
  const at = "2026-12-01T12:10:01Z";
  const html = renderToStaticMarkup(
    <Timeline
      items={[
        { kind: "message", role: "author", seq: 1, at, text: "First" },
        { kind: "user", seq: 2, at, text: "Proceed", automatic: false, steer: true },
        { kind: "message", role: "author", seq: 3, at, text: "Second" },
      ]}
    />,
  );
  expect(html).toMatch(/Coding agent.*First.*You.*Proceed.*Coding agent.*Second/);
  expect(html.match(/<time /g)).toHaveLength(2);
});

it("shows each question and the selected option together in the answer card", () => {
  const html = renderToStaticMarkup(
    <Timeline
      items={[
        {
          kind: "answer",
          seq: 1,
          at: "2026-12-01",
          text: undefined,
          responses: [
            { question: "Include $50 orders?", answer: "Keep as is" },
            { question: "Apply coupons?", answer: "Fix it", note: "Subtract discounts first." },
          ],
        },
      ]}
    />,
  );
  expect(html).toMatch(
    /You answered.*Include \$50 orders\?.*Keep as is.*Apply coupons\?.*Fix it.*Subtract discounts first/,
  );
  expect(html).not.toContain("Answer submitted");
});

it("keeps a live tool in the collapsed header until it finishes", () => {
  const result = { status: "ok", failed: false, durationMs: 10, output: "done" };
  const tool = {
    kind: "tool",
    role: "author",
    at: "2026-12-01",
    name: "shell",
    summary: "pnpm test",
    result,
  } as const;
  const previous = [
    { ...tool, seq: 1 },
    { ...tool, seq: 2 },
  ];
  const render = (live: boolean, running: boolean) =>
    renderToStaticMarkup(
      <Timeline
        live={live}
        items={[...previous, { ...tool, seq: 3, result: running ? undefined : result }]}
      />,
    );

  const html = render(true, true);
  expect(html).toMatch(
    /<button[^>]*aria-expanded="false"[^>]*>.*Ran 3 tools.*Running shell.*<\/button>/,
  );
  expect(html).not.toContain("pnpm test");
  expect(render(true, false)).not.toContain("Running shell");
  expect(render(false, true)).not.toContain("Running shell");
});

it("attributes generated follow-ups to MR automation", () => {
  const html = renderToStaticMarkup(
    <Timeline
      requester="Sam"
      items={[
        {
          kind: "user",
          seq: 1,
          at: "2026-12-01",
          automatic: true,
          steer: false,
          text: "Resolve conflicts",
        },
      ]}
    />,
  );
  expect(html).toContain("MR automation");
  expect(html).not.toContain("Sam");
});
