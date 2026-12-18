// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { Timeline } from "../src/components/timeline";
import { buildTimeline } from "../src/lib/activity";
import { practiceTask } from "../src/lib/practice-task";
import { renderPage } from "./render";

it("folds progress at completion and keeps the final reply and merge request visible", async () => {
  const user = userEvent.setup();
  const items = buildTimeline(practiceTask(0, 152).events);
  const { unmount } = renderPage(<Timeline items={items} />);
  const toggle = screen.getByRole("button", { name: "Worked for 2m 32s", expanded: false });
  expect(screen.queryByText(/Every page shares/)).toBeNull();
  expect(screen.getByText(/Pressing Escape clears/)).toBeDefined();
  expect(screen.getByText(/Merge request opened/)).toBeDefined();
  await user.tab();
  expect(document.activeElement).toBe(toggle);
  await user.keyboard("{Enter}");
  expect(screen.getByRole("button", { name: "Workspace setup" })).toBeDefined();
  expect(screen.queryByText(/Coding agent|Review agent/)).toBeNull();
  expect(screen.getByText(/Every page shares/)).toBeDefined();
  await user.click(screen.getByRole("button", { name: /Searched code/ }));
  expect(screen.getByText(/rg -l SearchField/)).toBeDefined();
  await user.click(toggle);
  expect(screen.queryByText(/Every page shares/)).toBeNull();
  expect(screen.getByText(/Pressing Escape clears/)).toBeDefined();
  unmount();
  renderPage(<Timeline items={items} logs />);
  expect(screen.queryByText(/Worked for/)).toBeNull();
  expect(screen.getByText(/Every page shares/)).toBeDefined();
});

it("shows the final answer directly below the elapsed time", () => {
  renderPage(
    <Timeline
      items={[
        {
          kind: "message",
          role: "author",
          text: "Checking the code.",
          seq: 1,
          at: "2026-12-18T09:00:00Z",
        },
        {
          kind: "outcome",
          outcome: "completed",
          text: "Fixed.",
          seq: 2,
          at: "2026-12-18T09:10:51Z",
        },
      ]}
    />,
  );
  expect(screen.getByRole("button", { name: "Worked for 10m 51s" })).toBeDefined();
  expect(screen.queryByText("Checking the code.")).toBeNull();
  expect(screen.queryByText("completed")).toBeNull();
  expect(screen.getByText("Fixed.")).toBeDefined();
});
