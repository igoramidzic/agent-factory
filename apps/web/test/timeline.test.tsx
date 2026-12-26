import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { buildTimeline } from "../src/lib/activity";
import { practiceTask } from "../src/lib/practice-task";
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
  expect(shared).toMatch(/Sam.*Use <strong>CSV<\/strong>.*Done.*Sam answered.*Yes/);
  expect(shared).not.toContain("You");
  expect(shared.match(/ml-auto grid/g)).toHaveLength(2);
  expect(renderToStaticMarkup(<Timeline items={[...items]} />)).toContain("You answered");
});

it("shows progress as plain text across minute and role changes", () => {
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
  expect(html).toMatch(/First.*Second.*Third.*Fourth.*Checks passed/);
  expect(html).not.toMatch(/Coding agent|Review agent|<time /);
});

it("keeps the requester identified between plain updates", () => {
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
  expect(html).toMatch(/First.*You.*Proceed.*Second/);
  expect(html.match(/<time /g)).toHaveLength(1);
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
    /<button[^>]*aria-expanded="false"[^>]*>.*shimmer.*Running tests.*<\/button>/,
  );
  expect(html).not.toContain("pnpm test");
  expect(render(true, false)).toMatch(/Ran tests.*Thinking/);
  expect(render(false, true)).not.toContain("shimmer");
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

it("keeps the conversation readable as setup, author and review progress arrive", () => {
  function render(seconds: number) {
    const { events, task } = practiceTask(0, seconds);
    return renderToStaticMarkup(
      <Timeline live={task.status !== "completed"} items={buildTimeline(events)} />,
    );
  }
  expect(render(12)).toMatch(/aria-expanded="false".*shimmer.*Installing dependencies/);
  expect(render(12)).not.toMatch(/Sandbox ready|Running setup|Thinking/);
  expect(render(19)).toMatch(/Workspace setup.*shimmer.*Thinking/);
  expect(render(135)).not.toMatch(/Coding agent|Review agent/);
  expect(render(24)).toMatch(/shimmer.*Searching code/);
  expect(render(24)).not.toContain("Thinking");
  expect(render(53)).toMatch(/Searched code.*Every page shares.*shimmer.*Editing search-field.tsx/);
  expect(render(90)).toMatch(/Edited 2 files.*Escape now clears.*Thinking/);
  expect(render(95)).toMatch(/shimmer.*Running checks/);
  expect(render(120)).toMatch(/2 checks passed.*shimmer.*Thinking/);
  expect(render(123)).toMatch(/shimmer.*Checking changes/);
  expect(render(135)).toMatch(/Checked changes.*The change is small.*Thinking/);
  expect(render(147)).not.toMatch(/Thinking|shimmer/);
  expect(render(152)).not.toMatch(/shimmer|Thinking|Installing dependencies|git diff|pnpm lint/);
});

it("flags failed checks but not failed tools, without expanding or reviving interrupted calls", () => {
  const at = "2026-12-01";
  const html = renderToStaticMarkup(
    <Timeline
      live
      items={[
        {
          kind: "tool",
          at,
          seq: 1,
          role: "author",
          name: "read_file",
          summary: "a",
          result: undefined,
        },
        { kind: "step", at, seq: 2, step: "verify", detail: undefined },
        {
          kind: "checks",
          at,
          seq: 3,
          checks: [
            {
              command: "pnpm lint",
              failedOnBase: false,
              passed: false,
              durationMs: 12,
              output: "failed",
            },
          ],
        },
        { kind: "step", at, seq: 4, step: "review", detail: undefined },
        {
          kind: "tool",
          at,
          seq: 5,
          role: "reviewer",
          name: "bash",
          summary: "pnpm test",
          result: { failed: true, durationMs: 20, output: "failed", status: "error" },
        },
      ]}
    />,
  );
  expect(html).toMatch(/1 check.*1 failed.*Ran tests.*Thinking/);
  // Agents recover from failed tool calls all the time, and how long each took is noise.
  expect(html.match(/failed</g)).toHaveLength(1);
  expect(html).not.toMatch(/>error<|>20ms<|0\.02s/);
  expect(html.match(/shimmer/g)).toHaveLength(1);
});

it("shows the public host and outcome of a web fetch without exposing page content or URL details", () => {
  const display = (summary: string, failed: boolean) =>
    renderToStaticMarkup(
      <Timeline
        items={[
          {
            kind: "tool",
            role: "author",
            seq: 1,
            at: "2026-12-21",
            name: "web_fetch",
            summary,
            result: {
              status: failed ? "failed" : "ok",
              failed,
              durationMs: 50,
              output: "untrusted page text",
            },
          },
        ]}
      />,
    );
  const success = display("Fetch docs.example.com", false);
  expect(success).toContain("Read a web page · docs.example.com");
  expect(success).not.toMatch(/web_fetch|untrusted page text/);
  const failed = display("Fetch https://docs.example.com/private?query=search", true);
  expect(failed).toContain("Couldn’t read the page");
  expect(failed).not.toContain("query=search");
});

it("says that a chat checks its request, and how that went", () => {
  const event = (seq: number, phase: string, extra = {}) => ({
    ...{ seq, taskId: "chat", type: "agent.tool" as const, createdAt: "2026-12-25T12:00:00Z" },
    payload: {
      ...{ role: "author", messageId: "author-1", tool: "open_request" },
      ...{ toolCallId: "open-request", summary: "pull request #42", phase, ...extra },
    },
  });
  const started = event(1, "started");
  const shown = (...events: (typeof started)[]) =>
    renderToStaticMarkup(<Timeline items={buildTimeline(events)} live />);
  expect(shown(started)).toContain("Checking pull request #42");
  const done = shown(started, event(2, "finished", { durationMs: 9, isError: false }));
  expect(done).toContain("Checked pull request #42");
  const failed = shown(started, event(2, "finished", { durationMs: 9, isError: true }));
  expect(failed).toContain("Couldn’t check pull request #42");
  expect(done + failed).not.toContain("open_request");
});
