// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { Timeline } from "../src/components/timeline";
import type { TimelineItem } from "../src/lib/timeline";
import { renderPage } from "./render";

const at = "2026-12-01T12:10:01Z";
const question: TimelineItem = {
  kind: "user",
  seq: 1,
  at,
  text: "Use **CSV**",
  automatic: false,
  steer: false,
};
const partial: TimelineItem = {
  kind: "message",
  role: "author",
  conversation: true,
  seq: 2,
  at,
  text: "It exports `rows`",
};
const reply: TimelineItem = {
  ...partial,
  completion: { id: "m1", seq: 3, at: "2026-12-01T12:12:00Z", citations: [] },
};
const copyIn = (row: HTMLElement) => within(row).getByRole("button", { name: "Copy message" });
const rows = () => within(screen.getByRole("list", { name: "Activity" })).getAllByRole("listitem");

/** Clicks a copy button and returns what it put on the clipboard. */
async function copy(button: () => HTMLElement) {
  const user = userEvent.setup();
  let copied: Record<string, Blob> = {};
  vi.stubGlobal(
    "ClipboardItem",
    class {
      constructor(data: Record<string, Blob>) {
        copied = data;
      }
    },
  );
  const write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
  await user.click(button());
  expect(write).toHaveBeenCalledOnce();
  const read = (type: string) =>
    new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsText(copied[type]!);
    });
  return { html: await read("text/html"), text: await read("text/plain") };
}

it("copies formatting, and clean text where only text can go", async () => {
  const text = [
    "## Result",
    "It **works** with `rows`,\nsee [docs](/jira?issue=4).",
    "- one\n  - nested\n- two",
    "3. three\n4. four",
    "```ts\nconst a = 1;\n  b();\n```",
    "| a | b |\n| - | - |\n| 1 | 2 |",
    "<script>x</script>",
  ].join("\n\n");
  renderPage(<Timeline items={[question, { ...reply, text }]} />);
  const copied = await copy(() => copyIn(rows()[1]!));
  expect(copied.html).toContain("<h2>Result</h2>");
  expect(copied.html).toContain(
    `<p>It <strong>works</strong> with <code>rows</code>,<br>see <a href="${location.origin}/jira?issue=4">docs</a>.</p>`,
  );
  expect(copied.html).toContain("const a = 1;\n  b();");
  expect(copied.html).not.toMatch(/class="(?!language)|<script/);
  expect(copied.text).toBe(
    [
      "Result",
      "It works with rows,\nsee docs.",
      "• one\n  • nested\n• two",
      "3. three\n4. four",
      "const a = 1;\n  b();",
      "a\tb\n1\t2",
      "<script>x</script>",
    ].join("\n\n"),
  );
});

it("copies the reader's message, as text alone in a browser without rich copying", async () => {
  const user = userEvent.setup();
  vi.stubGlobal("ClipboardItem", undefined);
  renderPage(<Timeline items={[question]} />);
  await user.click(copyIn(rows()[0]!));
  expect(await navigator.clipboard.readText()).toBe("Use CSV");
});

it("keeps the agent's copy button in view and shows the rest on hover", () => {
  renderPage(<Timeline items={[question, reply]} />);
  const [mine, agents] = rows();
  const hidden = (element: Element) => element.closest(".opacity-0") !== null;
  const time = (row: HTMLElement) => row.querySelector("time")!;
  expect(hidden(copyIn(agents!))).toBe(false);
  expect(hidden(time(agents!))).toBe(true);
  expect(time(agents!).dateTime).toBe("2026-12-01T12:12:00Z");
  expect(hidden(copyIn(mine!))).toBe(true);
  expect(hidden(time(mine!))).toBe(true);
  expect(copyIn(mine!).closest(".opacity-0")).toBe(time(mine!).closest(".opacity-0"));
});

it("names who wrote a message only when it was not the reader", () => {
  const { unmount } = renderPage(<Timeline items={[question]} />);
  expect(screen.getByText("You").className).toBe("sr-only");
  unmount();
  renderPage(<Timeline items={[{ ...question, automatic: true }]} />);
  expect(screen.getByText("MR automation").className).not.toContain("sr-only");
});

it("copies the questions with an answer", async () => {
  renderPage(
    <Timeline
      items={[
        {
          kind: "answer",
          seq: 1,
          at,
          text: undefined,
          responses: [
            { question: "Include $50 orders?", answer: "Keep as is" },
            { question: "Apply coupons?", answer: "Fix it", note: "Subtract discounts first." },
          ],
        },
      ]}
    />,
  );
  const { html, text } = await copy(() => screen.getByRole("button", { name: "Copy message" }));
  expect(html).toContain("<strong>Fix it</strong>");
  expect(text).toBe(
    [
      "Include $50 orders?",
      "Keep as is",
      "Apply coupons?",
      "Fix it",
      "Subtract discounts first.",
    ].join("\n\n"),
  );
});

it("offers to copy a reply once it is finished or was stopped", () => {
  const { unmount } = renderPage(<Timeline live items={[question, partial]} />);
  expect(screen.getAllByRole("button", { name: "Copy message" })).toHaveLength(1);
  unmount();
  renderPage(<Timeline items={[question, partial]} />);
  expect(screen.getAllByRole("button", { name: "Copy message" })).toHaveLength(2);
});
