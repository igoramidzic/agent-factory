// @vitest-environment jsdom
import type { ChatSuggestion } from "@af/core/api-contract";
import { screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { TaskView } from "../src/components/task-view";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const prompt = "Address the review comment on pull request #4.";
const show = (suggestion: ChatSuggestion) =>
  renderPage(
    <TaskView
      task={taskDetail({ workflow: "conversation", status: "completed", prompt, suggestion })}
      items={[]}
      step={undefined}
      loading={false}
      cancelling={false}
      error={null}
    >
      {null}
    </TaskView>,
  );

it("shows why the chat was suggested and what it is about, as others wrote it", () => {
  show({
    reason: "Sizes just under 1 MB show as KB.",
    sources: [
      {
        kind: "comment",
        author: "sam",
        body: "Use **MB** <img src=x>",
        file: "src/format.ts",
        line: 52,
        url: "https://example.com/pull/4#1",
      },
      { kind: "check", name: "test" },
    ],
  });
  screen.getByText(prompt);
  screen.getByText("Sizes just under 1 MB show as KB.");
  const about = screen.getByRole("list", { name: "What this is about" });
  expect(within(about).getByRole("link", { name: "sam on format.ts:52" })).toMatchObject({
    href: "https://example.com/pull/4#1",
  });
  within(about).getByText("Use **MB** <img src=x>");
  expect(about.querySelector("img")).toBeNull();
  within(about).getByText("Failed check: test");
});

it("shows the reason alone for a chat from before its sources were kept", () => {
  show({ reason: "The test job fails.", sources: [] });
  screen.getByText("The test job fails.");
  expect(screen.queryByRole("list", { name: "What this is about" })).toBeNull();
});
